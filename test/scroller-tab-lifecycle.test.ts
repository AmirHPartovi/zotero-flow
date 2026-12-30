import "./globals";
import { assert } from "chai";
import { ScrollController } from "../src/scroller/controller";
import {
  ScrollerService,
  type ReaderScrollContext,
} from "../src/scroller/scroller-service";
import {
  createWindowScrollUI,
  type ReaderRect,
} from "../src/scroller/pill-manager";
import {
  getPref,
  getScrollSpeedFor,
  setPref,
  setScrollSpeedFor,
} from "../src/store/prefs";
import { htmlEl } from "../src/ui/dom";
import {
  buildPdf,
  LIVE_TEST_DIR,
  liveScroller,
  liveZotero,
  sleep,
  waitFor,
} from "./live-reader-helpers";

/**
 * The scroll engine's speed memory and tab lifecycle (#47, #46 item 1):
 * the restart after the document edge keeps the reader type's
 * remembered speed, and Zotero's own `Zotero.Notifier` "tab" events
 * reach the pill manager the moment a tab is selected or closed — the
 * 250 ms sync stays as the fallback. A small local harness (the
 * scroller-guards pattern) keeps the large existing suites untouched;
 * the last case runs the real notifier against a real reader.
 */

const RECT: ReaderRect = {
  left: 100,
  top: 50,
  width: 400,
  height: 300,
  bottom: 350,
};

/** A scripted frame queue — the controller's rAF seam under test. */
function manualFrames() {
  const queue: Array<{ handle: number; callback: () => void }> = [];
  const cancelled = new Set<number>();
  let nextHandle = 0;
  return {
    schedule: (callback: () => void): number => {
      nextHandle += 1;
      queue.push({ handle: nextHandle, callback });
      return nextHandle;
    },
    cancel: (handle: number): void => {
      cancelled.add(handle);
    },
    flush: (): void => {
      while (queue.length > 0) {
        const entry = queue.shift()!;
        if (cancelled.has(entry.handle)) {
          continue;
        }
        entry.callback();
        return;
      }
    },
  };
}

function manualClock(): { now: () => number; advance(ms: number): void } {
  const state = { at: 0 };
  return {
    now: (): number => state.at,
    advance: (ms: number): void => {
      state.at += ms;
    },
  };
}

describe("scroll speed memory & tab lifecycle (#47, #46)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    win = Zotero.getMainWindows()[0];
    doc = win.document;
  });

  /** A manager whose every seam is scripted, with manual-frame controllers. */
  function manager(readerType = "pdf"): {
    ui: ReturnType<typeof createWindowScrollUI>;
    service: ScrollerService;
    contexts: Map<string, ReaderScrollContext>;
    created: Array<{
      controller: ScrollController;
      frames: ReturnType<typeof manualFrames>;
      clock: ReturnType<typeof manualClock>;
    }>;
    rects: Map<string, ReaderRect>;
    cleanup(): void;
  } {
    const created: Array<{
      controller: ScrollController;
      frames: ReturnType<typeof manualFrames>;
      clock: ReturnType<typeof manualClock>;
    }> = [];
    const contexts = new Map<string, ReaderScrollContext>();
    const rects = new Map<string, ReaderRect>();
    const service = new ScrollerService({
      resolveContext: (tabID) => contexts.get(tabID) ?? null,
      onEnded: () => {},
      createController: (init) => {
        const frames = manualFrames();
        const clock = manualClock();
        const controller = new ScrollController({
          ...init,
          schedule: frames.schedule,
          cancel: frames.cancel,
          now: clock.now,
        });
        created.push({ controller, frames, clock });
        return controller;
      },
    });
    const ui = createWindowScrollUI({
      win,
      service,
      resolveActiveTabID: () => [...rects.keys()][0] ?? null,
      resolveReaderRect: (_w, tabID) => rects.get(tabID) ?? null,
      resolveReaderType: () => readerType,
      syncMs: 20,
    });
    return {
      ui,
      service,
      contexts,
      created,
      rects,
      cleanup: () => {
        ui.destroy();
        service.disposeAll();
        for (const pill of doc.querySelectorAll(".flow-pill")) {
          (pill as HTMLElement).remove();
        }
      },
    };
  }

  /** A scratch scrolling container mounted in the main window. */
  function scrollContainer(): { container: Element; remove(): void } {
    const host = htmlEl(doc, "div", { class: "flow-test-scroll-host" });
    const container = htmlEl(doc, "div");
    const child = htmlEl(doc, "div");
    container.setAttribute(
      "style",
      "width: 120px; height: 60px; overflow: auto;",
    );
    child.setAttribute("style", "width: 100px; height: 600px;");
    container.append(child);
    host.append(container);
    doc.documentElement!.appendChild(host);
    return { container, remove: () => host.remove() };
  }

  describe("the per-type speed memory (#47)", function () {
    it("restarting after the document edge keeps the remembered per-type speed", async function () {
      const savedSpeeds = getPref("scrollSpeeds");
      try {
        setScrollSpeedFor("pdf", 60);
        const h = manager();
        const scroller = scrollContainer();
        h.contexts.set("tab-a", { container: scroller.container, frame: win });
        h.rects.set("tab-a", RECT);
        try {
          h.ui.toggleActive();
          assert.equal(h.created[0]!.controller.getSpeed(), 60);
          const slider = doc.querySelector(
            ".flow-pill .flow-pill-speed",
          ) as HTMLInputElement;
          slider.value = "90";
          slider.dispatchEvent(new win.Event("input", { bubbles: true }));
          assert.equal(getScrollSpeedFor("pdf"), 90);
          // Run to the document edge on scripted frames: the service
          // drops the controller, the pill stays mounted as "ended".
          const first = h.created[0]!;
          for (
            let i = 0;
            i < 200 && h.service.getStatus("tab-a") !== null;
            i++
          ) {
            first.clock.advance(100);
            first.frames.flush();
          }
          assert.isNull(h.service.getStatus("tab-a"), "the run completed");
          await sleep(60); // the honesty sync renders the ended state
          assert.equal(
            doc
              .querySelector(".flow-pill")
              ?.getAttribute("data-flow-pill-state"),
            "ended",
          );
          // Play again — a fresh controller, seeded with 90, not 45.
          assert.isTrue(h.ui.toggleActive());
          assert.lengthOf(h.created, 2, "a fresh controller");
          assert.equal(h.created[1]!.controller.getSpeed(), 90);
          assert.equal(
            (
              doc.querySelector(
                ".flow-pill .flow-pill-speed",
              ) as HTMLInputElement
            ).value,
            "90",
            "the readout does not jump to the default",
          );
          h.ui.toggleActive(); // pause
          h.ui.toggleActive(); // resume
          assert.equal(h.service.getStatus("tab-a"), "running");
          assert.equal(h.created[1]!.controller.getSpeed(), 90);
        } finally {
          h.cleanup();
          scroller.remove();
        }
      } finally {
        setPref("scrollSpeeds", savedSpeeds);
      }
    });

    it("the service seeds a fresh controller from the speed it is handed", function () {
      const contexts = new Map<string, ReaderScrollContext>();
      const service = new ScrollerService({
        resolveContext: (tabID) => contexts.get(tabID) ?? null,
        defaultSpeed: () => 45,
      });
      const scroller = scrollContainer();
      contexts.set("tab-s", { container: scroller.container, frame: win });
      try {
        assert.isTrue(service.start("tab-s", 120));
        assert.equal(service.getController("tab-s")!.getSpeed(), 120);
        service.stop("tab-s");
        assert.isTrue(service.start("tab-s"));
        assert.equal(
          service.getController("tab-s")!.getSpeed(),
          45,
          "omitted → the default",
        );
      } finally {
        service.disposeAll();
        scroller.remove();
      }
    });
  });

  describe("the tab notifier path (#46 item 1)", function () {
    it("a tab select event pauses the run at once and unmounts the pill", function () {
      let active: string | null = "tab-a";
      const h = manager();
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      const ui = createWindowScrollUI({
        win,
        service: h.service,
        resolveActiveTabID: () => active,
        resolveReaderRect: (_w, tabID) => h.rects.get(tabID) ?? null,
        resolveReaderType: () => "pdf",
        syncMs: 60_000, // the fallback poll must not be what pauses it
      });
      try {
        assert.isTrue(ui.toggleActive());
        assert.equal(h.service.getStatus("tab-a"), "running");
        active = "library";
        // What Zotero.Notifier delivers for a tab select: the newly
        // selected tab's id.
        ui.handleTabEvent("select", ["library"]);
        assert.equal(
          h.service.getStatus("tab-a"),
          "paused",
          "the run pauses on the event, not on the next poll",
        );
        assert.isNull(ui.activePillTab(), "the pill unmounts with it");
        assert.isNull(doc.querySelector(".flow-pill"));
        // Selecting our own tab is a no-op for the run.
        active = "tab-a";
        ui.handleTabEvent("select", ["tab-a"]);
        assert.equal(h.service.getStatus("tab-a"), "paused");
      } finally {
        ui.destroy();
        h.cleanup();
        scroller.remove();
      }
    });

    it("a tab close event drops the closed reader's controller eagerly", function () {
      const h = manager();
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        assert.isTrue(h.ui.toggleActive());
        assert.deepEqual(h.service.liveTabs(), ["tab-a"]);
        h.ui.handleTabEvent("close", ["tab-a"]);
        assert.isNull(
          h.service.getStatus("tab-a"),
          "no controller survives its tab",
        );
        assert.isEmpty(h.service.liveTabs());
        assert.isNull(h.ui.activePillTab(), "the pill unmounts");
        assert.isNull(doc.querySelector(".flow-pill"));
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("Zotero's own tab notifier pauses a live reader's run on select, live", async function () {
      const live = liveZotero();
      if (typeof live.Reader?.open !== "function") {
        this.skip();
      }
      const scroller = liveScroller();
      await IOUtils.makeDirectory(LIVE_TEST_DIR, { ignoreExisting: true });
      const pdfPath = PathUtils.join(LIVE_TEST_DIR, "flow-live-tab-event.pdf");
      await IOUtils.write(pdfPath, buildPdf(3));
      const item = await live.Attachments.importFromFile({
        file: pdfPath,
        title: "Flow live tab-event test",
        contentType: "application/pdf",
      });
      const reader = await live.Reader.open(item.id);
      const tabID = reader.tabID;
      const readerWin = reader._window;
      try {
        // start() is false until the reader's view iframe and its
        // container exist — poll it rather than the DOM.
        await waitFor(
          () => scroller.start(tabID),
          "the reader to expose a scroll container",
          10_000,
        );
        assert.equal(scroller.getStatus(tabID), "running");
        const tabs = (
          readerWin as Window & {
            Zotero_Tabs?: {
              select(id: string): void;
              _tabs?: Array<{ id: string; type: string }>;
            };
          }
        ).Zotero_Tabs;
        const libraryID =
          tabs?._tabs?.find((tab) => tab.type === "library")?.id ?? "library";
        tabs?.select(libraryID);
        await waitFor(
          () => scroller.getStatus(tabID) === "paused",
          "the tab notifier to pause the hidden reader's run",
          2_000,
        );
        tabs?.select(tabID);
        await sleep(100);
        assert.equal(
          scroller.getStatus(tabID),
          "paused",
          "the run stays paused on return — the shortcut resumes it",
        );
        assert.isTrue(scroller.resume(tabID));
        assert.equal(scroller.getStatus(tabID), "running");
      } finally {
        scroller.stop(tabID);
        (
          readerWin as Window & { Zotero_Tabs?: { close(ids: string[]): void } }
        ).Zotero_Tabs?.close([tabID]);
        await waitFor(
          () => live.Reader.getByTabID(tabID) === undefined,
          "the reader tab to close",
          5_000,
        ).catch(() => {});
      }
    });
  });
});

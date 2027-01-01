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

  describe("the auto-scroll tab in every open reader (#67)", function () {
    /** A manager over a counting window: what timers does the idle tab run? */
    function countedManager(
      active: () => string | null,
      seams: { retryMs?: number } = {},
    ): {
      ui: ReturnType<typeof createWindowScrollUI>;
      service: ScrollerService;
      contexts: Map<string, ReaderScrollContext>;
      created: Array<{ controller: ScrollController }>;
      rects: Map<string, ReaderRect>;
      intervals: { set: number; cleared: number };
      pill(): HTMLElement | null;
      cleanup(): void;
    } {
      const created: Array<{ controller: ScrollController }> = [];
      const contexts = new Map<string, ReaderScrollContext>();
      const rects = new Map<string, ReaderRect>();
      const pillDoc = doc.implementation.createHTMLDocument(
        "scroll pill lifecycle test",
      );
      const service = new ScrollerService({
        resolveContext: (tabID) => contexts.get(tabID) ?? null,
        onEnded: () => {},
        createController: (init) => {
          const controller = new ScrollController({
            ...init,
            schedule: () => 0,
            cancel: () => {},
          });
          created.push({ controller });
          return controller;
        },
      });
      const intervals = { set: 0, cleared: 0 };
      const counted = new Proxy(win, {
        get(target, property) {
          if (property === "document") {
            return pillDoc;
          }
          if (property === "setInterval") {
            return (...args: Parameters<typeof setInterval>) => {
              intervals.set += 1;
              return target.setInterval(...args);
            };
          }
          if (property === "clearInterval") {
            return (handle: number) => {
              intervals.cleared += 1;
              target.clearInterval(handle);
            };
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function"
            ? (value as (...a: unknown[]) => unknown).bind(target)
            : value;
        },
      });
      const ui = createWindowScrollUI({
        win: counted,
        service,
        resolveActiveTabID: active,
        resolveReaderRect: (_w, tabID) => rects.get(tabID) ?? null,
        resolveReaderType: () => "pdf",
        syncMs: 20,
        retryMs: seams.retryMs,
      });
      return {
        ui,
        service,
        contexts,
        created,
        rects,
        intervals,
        pill: () => pillDoc.querySelector(".flow-pill") as HTMLElement | null,
        cleanup: () => {
          ui.destroy();
          service.disposeAll();
          for (const pill of pillDoc.querySelectorAll(".flow-pill")) {
            (pill as HTMLElement).remove();
          }
        },
      };
    }

    beforeEach(function () {
      setPref("scrollPillAutoShow", true);
      setPref("scrollPillCollapsed", false);
    });

    afterEach(function () {
      setPref("scrollPillAutoShow", true);
      setPref("scrollPillCollapsed", false);
    });

    it("a reader tab event mounts the collapsed idle tab — no run, nothing scrolled, no timer", function () {
      const h = countedManager(() => "tab-a");
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        // What Zotero.Notifier delivers when the reader opens and is
        // selected.
        h.ui.handleTabEvent("add", ["tab-a"]);
        h.ui.handleTabEvent("select", ["tab-a"]);
        assert.equal(h.ui.activePillTab(), "tab-a", "the tab is there");
        assert.equal(
          h.pill()?.getAttribute("data-flow-pill-state"),
          "idle",
          "idle: nothing runs",
        );
        assert.equal(
          h.pill()?.getAttribute("data-flow-pill-collapsed"),
          "true",
          "the edge tab, sunk to the reader's bottom edge",
        );
        assert.isNotNull(h.pill()?.querySelector(".flow-pill-edge"));
        assert.isNull(h.service.getStatus("tab-a"), "no controller");
        assert.isEmpty(h.created, "no run started");
        assert.equal(
          (scroller.container as HTMLElement).scrollTop,
          0,
          "nothing scrolled",
        );
        assert.equal(h.intervals.set, 0, "the idle tab runs no timer (§8)");
        // Play — from the edge tab — raises the island and scrolls.
        (h.pill()?.querySelector(".flow-pill-edge") as HTMLElement).click();
        assert.equal(
          h.pill()?.getAttribute("data-flow-pill-collapsed"),
          "false",
          "pressing the tab raises the island",
        );
        assert.isFalse(getPref("scrollPillCollapsed"));
        (h.pill()?.querySelector(".flow-pill-toggle") as HTMLElement).click();
        assert.equal(h.service.getStatus("tab-a"), "running", "play scrolls");
        assert.lengthOf(h.created, 1);
        assert.equal(
          h.intervals.set,
          1,
          "the run's honesty tick, and only now",
        );
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("activating the collapsed tab expands it before the run starts", function () {
      const h = countedManager(() => "tab-a");
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        h.ui.handleTabEvent("select", ["tab-a"]);
        assert.equal(
          h.pill()?.getAttribute("data-flow-pill-collapsed"),
          "true",
          "the auto-mounted tab starts collapsed",
        );
        assert.isTrue(h.ui.toggleActive(), "toolbar or shortcut activates it");
        assert.equal(
          h.pill()?.getAttribute("data-flow-pill-collapsed"),
          "false",
          "activation reveals the run controls",
        );
        assert.equal(h.service.getStatus("tab-a"), "running");
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("selecting another reader moves the tab; a library tab or closing the reader removes it", function () {
      let active: string | null = "tab-a";
      const h = countedManager(() => active);
      const a = scrollContainer();
      const b = scrollContainer();
      h.contexts.set("tab-a", { container: a.container, frame: win });
      h.contexts.set("tab-b", { container: b.container, frame: win });
      h.rects.set("tab-a", RECT);
      h.rects.set("tab-b", RECT);
      try {
        h.ui.handleTabEvent("select", ["tab-a"]);
        assert.equal(h.ui.activePillTab(), "tab-a");
        active = "tab-b";
        h.ui.handleTabEvent("select", ["tab-b"]);
        assert.equal(h.ui.activePillTab(), "tab-b", "the tab moved");
        assert.isNotNull(h.pill());
        active = null; // the library tab
        h.ui.handleTabEvent("select", ["library"]);
        assert.isNull(h.ui.activePillTab(), "a non-reader tab shows no tab");
        assert.isNull(h.pill());
        active = "tab-b";
        h.ui.handleTabEvent("select", ["tab-b"]);
        assert.equal(h.ui.activePillTab(), "tab-b");
        h.ui.handleTabEvent("close", ["tab-b"]);
        assert.isNull(h.pill(), "closing the reader removes it");
      } finally {
        h.cleanup();
        a.remove();
        b.remove();
      }
    });

    it("with scrollPillAutoShow off, nothing appears until activated", function () {
      setPref("scrollPillAutoShow", false);
      const h = countedManager(() => "tab-a");
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        h.ui.handleTabEvent("select", ["tab-a"]);
        assert.isNull(h.pill(), "today's behaviour stands");
        assert.equal(h.intervals.set, 0, "not even a wait");
        h.ui.autoMountActive();
        assert.isNull(h.pill());
        assert.isTrue(h.ui.toggleActive(), "the shortcut still opens it");
        assert.isNotNull(h.pill());
        assert.equal(h.service.getStatus("tab-a"), "running");
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("a reader with nothing to scroll shows no tab; a loading document is waited for, boundedly", async function () {
      const h = countedManager(() => "tab-a", { retryMs: 150 });
      const scroller = scrollContainer();
      h.rects.set("tab-a", RECT);
      try {
        h.ui.handleTabEvent("select", ["tab-a"]);
        assert.isNull(h.pill(), "no container yet — nothing shown");
        assert.equal(h.intervals.set, 1, "one bounded wait");
        // The document finishes loading inside the budget.
        await sleep(40);
        h.contexts.set("tab-a", { container: scroller.container, frame: win });
        await waitFor(
          () => h.pill() !== null,
          "the tab to appear once the container exists",
          1_000,
        );
        assert.equal(
          h.pill()?.getAttribute("data-flow-pill-state"),
          "idle",
          "present, and still nothing runs",
        );
        assert.equal(h.intervals.set, 1, "no further timer");
        assert.equal(h.intervals.cleared, 1, "the wait stopped");
        assert.isEmpty(h.created);
      } finally {
        h.cleanup();
        scroller.remove();
      }
      // Past the budget: a reader that never gets a container shows no
      // tab and stops waiting.
      const late = countedManager(() => "tab-b", { retryMs: 60 });
      late.rects.set("tab-b", RECT);
      try {
        late.ui.handleTabEvent("select", ["tab-b"]);
        await sleep(300);
        assert.isNull(
          late.pill(),
          "no tab for a reader with nothing to scroll",
        );
        assert.equal(late.intervals.cleared, 1, "the wait ended by itself");
      } finally {
        late.cleanup();
      }
    });

    it("the window's resize repositions the idle tab", function () {
      const h = countedManager(() => "tab-a");
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        h.ui.handleTabEvent("select", ["tab-a"]);
        assert.equal(h.pill()?.style.left, `${RECT.left}px`);
        h.rects.set("tab-a", { ...RECT, left: 250, width: 500 });
        win.dispatchEvent(new win.Event("resize"));
        assert.equal(h.pill()?.style.left, "250px", "docked to the new rect");
        assert.equal(h.pill()?.style.width, "500px");
        assert.equal(h.intervals.set, 0, "still no timer");
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("a run left paused by an earlier switch shows on the re-mounted tab, and play resumes it", function () {
      let active: string | null = "tab-a";
      const h = countedManager(() => active);
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        assert.isTrue(h.ui.toggleActive());
        assert.equal(h.service.getStatus("tab-a"), "running");
        active = null;
        h.ui.handleTabEvent("select", ["library"]);
        assert.equal(h.service.getStatus("tab-a"), "paused");
        active = "tab-a";
        h.ui.handleTabEvent("select", ["tab-a"]);
        assert.equal(
          h.pill()?.getAttribute("data-flow-pill-state"),
          "paused",
          "the tab shows the run the reader still has",
        );
        (h.pill()?.querySelector(".flow-pill-toggle") as HTMLElement).click();
        assert.equal(h.service.getStatus("tab-a"), "running");
      } finally {
        h.cleanup();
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

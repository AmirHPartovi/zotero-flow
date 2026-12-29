import "./globals";
import { assert } from "chai";
import {
  detectScrollContainer,
  isScrollable,
  resolveViewDocument,
} from "../src/scroller/containers";
import { ScrollController } from "../src/scroller/controller";
import { ScrollerService } from "../src/scroller/scroller-service";
import {
  createWindowScrollUI,
  type ReaderRect,
} from "../src/scroller/pill-manager";
import { htmlEl } from "../src/ui/dom";

/**
 * The guards the live pass (test/scroller-live*.test.ts) forced on the
 * engine, pinned on scratch DOM: the adapter's descent into the view
 * iframe the reader nests under `#primary-view`, the snapshot root
 * scroller, the dead content wrappers a closed tab leaves behind, and
 * the pill manager's tab-switch lifecycle (§3.1/§3.4).
 */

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
    flush: (count = 1): void => {
      let run = 0;
      while (run < count && queue.length > 0) {
        const entry = queue.shift()!;
        if (cancelled.has(entry.handle)) {
          continue;
        }
        entry.callback();
        run += 1;
      }
    },
    pending: (): number =>
      queue.filter((entry) => !cancelled.has(entry.handle)).length,
  };
}

function manualClock(): { now: () => number } {
  return { now: () => 0 };
}

/** A scratch iframe document (the shape the reader's documents have). */
function scratchIframeDoc(win: _ZoteroTypes.MainWindow): {
  iframe: Element;
  doc: Document;
} {
  const iframe = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "iframe",
  );
  iframe.setAttribute("style", "width: 200px; height: 100px; border: 0;");
  win.document.documentElement!.appendChild(iframe);
  const doc = (iframe as HTMLIFrameElement).contentDocument;
  assert.isDefined(doc, "scratch iframe has no contentDocument");
  return { iframe, doc: doc! };
}

function styledDiv(
  doc: Document,
  style: string,
  attrs: Record<string, string> = {},
): Element {
  const el = doc.createElement("div");
  for (const [name, value] of Object.entries(attrs)) {
    el.setAttribute(name, value);
  }
  el.setAttribute("style", style);
  return el;
}

/** A scroll box mounted in the main window (600 px in a 60 px viewport). */
function scrollBox(doc: Document): { container: Element; remove(): void } {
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

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("scroller guards — the live-pass findings (FR-10 / #15–#18)", function () {
  let win: _ZoteroTypes.MainWindow;

  before(function () {
    win = Zotero.getMainWindows()[0];
  });

  describe("detection (§3.2)", function () {
    it("descends into the view iframe the reader nests under #primary-view (the live-pass shape)", function () {
      // Zotero's reader document: #split-view > #primary-view > iframe,
      // and pdf.js's viewer.html (with #viewerContainer) lives in that
      // nested document — detection on the reader document alone finds
      // nothing, which is exactly what the live pass caught.
      const { iframe, doc } = scratchIframeDoc(win);
      try {
        const split = doc.createElement("div");
        split.id = "split-view";
        const primary = doc.createElement("div");
        primary.id = "primary-view";
        const view = doc.createElement("iframe");
        primary.append(view);
        split.append(primary);
        doc.body.append(split);
        // The real reader document has no scroll range of its own: the
        // nested view fits the viewport (the scratch frame is 100px tall).
        doc.body.style.margin = "0";
        view.style.cssText = "width: 100%; height: 50px; border: 0;";
        const viewDoc = view.contentDocument!;
        const viewer = styledDiv(viewDoc, "overflow-y: auto; height: 80px;", {
          id: "viewerContainer",
        });
        viewer.append(styledDiv(viewDoc, "height: 600px;"));
        viewDoc.body.append(viewer);

        const resolved = resolveViewDocument(doc);
        assert.equal(
          resolved.doc,
          viewDoc,
          "detection runs inside the view iframe's document",
        );
        assert.equal(resolved.frame, view.contentWindow);
        assert.equal(
          detectScrollContainer(resolved.doc),
          viewer,
          "the real #viewerContainer is found one level down",
        );
        assert.isNull(
          detectScrollContainer(doc),
          "the reader document itself has no scroll container",
        );
      } finally {
        iframe.remove();
      }
    });

    it("a snapshot-style document (the viewport scrolls) yields its root scroller", function () {
      const { iframe, doc } = scratchIframeDoc(win);
      try {
        assert.isNull(
          detectScrollContainer(doc),
          "a short document has no scroll range",
        );
        doc.body.append(styledDiv(doc, "height: 600px;"));
        const root = detectScrollContainer(doc);
        assert.equal(root, doc.scrollingElement, "the viewport scroller");
        assert.isFalse(
          isScrollable(root!),
          "the predicate alone never names the root scroller (overflow-y: visible)",
        );
        assert.isAbove(root!.scrollHeight, root!.clientHeight);
      } finally {
        iframe.remove();
      }
    });

    it("a reader that inlines its view yields its own document", function () {
      const { iframe, doc } = scratchIframeDoc(win);
      try {
        const resolved = resolveViewDocument(doc);
        assert.equal(resolved.doc, doc);
        assert.equal(resolved.frame, doc.defaultView);
      } finally {
        iframe.remove();
      }
    });
  });

  describe("the controller against dead wrappers", function () {
    it("a dead container (tab closed mid-scroll) reads as detached, never throws", function () {
      // The live pass: closing the reader tab leaves a content wrapper
      // whose `isConnected` throws "can't access dead object" — the sweep
      // and the frame guard must treat it as detached.
      let scrollTop = 0;
      const dead = {
        get isConnected(): boolean {
          throw new Error("can't access dead object");
        },
        get scrollTop(): number {
          return scrollTop;
        },
        set scrollTop(value: number) {
          scrollTop = value;
        },
        scrollHeight: 600,
        clientHeight: 60,
      } as unknown as Element;
      const frames = manualFrames();
      const controller = new ScrollController({
        container: dead,
        frame: win,
        speed: 100,
        schedule: frames.schedule,
        cancel: frames.cancel,
        now: manualClock().now,
      });
      assert.isFalse(controller.isAttached(), "the dead wrapper is detached");
      controller.start();
      assert.equal(controller.getStatus(), "running");
      frames.flush(1);
      assert.equal(
        controller.getStatus(),
        "idle",
        "the frame guard stopped it",
      );
      assert.equal(frames.pending(), 0);
      assert.isFalse(controller.isAttached());
    });

    it("a dead frame window (cancel throws) never breaks stop or dispose", function () {
      const frames = manualFrames();
      const controller = new ScrollController({
        container: {
          scrollTop: 0,
          scrollHeight: 600,
          clientHeight: 60,
          isConnected: true,
        } as unknown as Element,
        frame: win,
        speed: 100,
        schedule: frames.schedule,
        cancel: () => {
          throw new Error("can't access dead object");
        },
        now: manualClock().now,
      });
      controller.start();
      assert.equal(controller.getStatus(), "running");
      assert.doesNotThrow(() => controller.stop());
      assert.equal(controller.getStatus(), "idle");
      controller.start();
      assert.doesNotThrow(() => controller.dispose());
      assert.equal(controller.getStatus(), "idle");
    });
  });

  describe("the pill manager's tab-switch lifecycle (§3.1/§3.4)", function () {
    const RECT: ReaderRect = {
      left: 100,
      top: 50,
      width: 400,
      height: 300,
      bottom: 350,
    };

    /** A manager whose every seam is scripted; `active` is the selected tab. */
    function manager(active: () => string | null): {
      ui: ReturnType<typeof createWindowScrollUI>;
      service: ScrollerService;
      contexts: Map<string, { container: Element; frame: Window }>;
      rects: Map<string, ReaderRect>;
      boxes: Array<{ remove(): void }>;
      cleanup(): void;
    } {
      const doc = win.document;
      const contexts = new Map<string, { container: Element; frame: Window }>();
      const rects = new Map<string, ReaderRect>();
      const boxes: Array<{ remove(): void }> = [];
      const service = new ScrollerService({
        resolveContext: (tabID) => contexts.get(tabID) ?? null,
        onEnded: () => {},
      });
      const ui = createWindowScrollUI({
        win,
        service,
        resolveActiveTabID: active,
        resolveReaderRect: (_w, tabID) => rects.get(tabID) ?? null,
        resolveReaderType: () => "pdf",
        syncMs: 20,
      });
      return {
        ui,
        service,
        contexts,
        rects,
        boxes,
        cleanup: () => {
          ui.destroy();
          service.disposeAll();
          for (const box of boxes) {
            box.remove();
          }
          for (const pill of doc.querySelectorAll(".flow-pill")) {
            (pill as HTMLElement).remove();
          }
        },
      };
    }

    function reader(h: ReturnType<typeof manager>, tabID: string): void {
      const box = scrollBox(win.document);
      h.boxes.push(box);
      h.contexts.set(tabID, { container: box.container, frame: win });
      h.rects.set(tabID, RECT);
    }

    it("switching to another tab pauses the run and unmounts the pill; the shortcut re-attaches on return", async function () {
      let active: string | null = "tab-a";
      const h = manager(() => active);
      reader(h, "tab-a");
      try {
        assert.isTrue(h.ui.toggleActive());
        assert.equal(h.service.getStatus("tab-a"), "running");
        active = "library"; // the user switches to the library tab
        await sleep(80);
        assert.equal(
          h.service.getStatus("tab-a"),
          "paused",
          "no cross-tab scrolling while the reader is hidden",
        );
        assert.isNull(h.ui.activePillTab(), "the pill unmounts with it");
        assert.isNull(win.document.querySelector(".flow-pill"));
        active = "tab-a"; // back on the reader
        assert.isTrue(h.ui.toggleActive());
        assert.equal(h.ui.activePillTab(), "tab-a", "re-attached on return");
        assert.equal(h.service.getStatus("tab-a"), "running");
      } finally {
        h.cleanup();
      }
    });

    it("moving the pill to another reader pauses the previous run", function () {
      const h = manager(() => "tab-b");
      reader(h, "tab-a");
      reader(h, "tab-b");
      try {
        assert.isTrue(h.ui.toggleTab("tab-a"));
        assert.equal(h.service.getStatus("tab-a"), "running");
        assert.isTrue(h.ui.toggleTab("tab-b"));
        assert.equal(h.ui.activePillTab(), "tab-b");
        assert.equal(h.service.getStatus("tab-a"), "paused");
        assert.equal(h.service.getStatus("tab-b"), "running");
      } finally {
        h.cleanup();
      }
    });
  });
});

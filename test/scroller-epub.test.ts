import "./globals";
import { assert } from "chai";
import {
  detectScrollContainer,
  epubFlowModeOf,
} from "../src/scroller/containers";
import {
  createWindowScrollUI,
  type ReaderRect,
} from "../src/scroller/pill-manager";
import { createScrollPill, type ScrollPillHost } from "../src/scroller/pill";
import { ScrollerService } from "../src/scroller/scroller-service";
import { htmlEl } from "../src/ui/dom";

/**
 * EPUB flow modes (FR-10 / #18, AUTO-SCROLL §3.2's EPUB row): Zotero's
 * EPUB reader lays the text out in columns behind `overflow: hidden`
 * ("paginated", its default) — nothing scrolls there; the View ▸ Scrolled
 * mode makes the content document's viewport the scroller. This suite
 * pins the detection against scratch documents shaped like both flows,
 * the pill's paginated hint, and the manager's recovery once the reader
 * switches to Scrolled. The real reader is test/scroller-live-epub.
 */

const RECT: ReaderRect = {
  left: 100,
  top: 50,
  width: 400,
  height: 300,
  bottom: 350,
};

/** A scratch iframe document (the shape production detects inside). */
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

/**
 * The reader's own EPUB stylesheet, reduced to the rules that decide
 * what scrolls (resource/reader/reader.js, the injected `inject` CSS):
 * paginated hides every overflow and columns the sections; scrolled
 * leaves the body's overflow visible and lets the viewport scroll.
 */
function epubChapter(doc: Document, flow: "paginated" | "scrolled"): void {
  doc.body!.setAttribute("class", `flow-mode-${flow}`);
  const style = doc.createElement("style");
  style.textContent =
    "html,body{margin:0 !important;padding:0 !important}" +
    "body.flow-mode-paginated{margin:40px !important;overflow:hidden;overscroll-behavior:none}" +
    "body.flow-mode-paginated>.sections{max-width:calc(100vw - 80px);min-height:calc(100vh - 80px);max-height:calc(100vh - 80px);margin-inline:auto;column-fill:auto;column-gap:60px;column-width:800px;overflow:hidden;overscroll-behavior:none}" +
    "body.flow-mode-scrolled,body.flow-mode-scrolled>.sections{overflow-x:visible}" +
    "body.flow-mode-scrolled>.sections{margin-inline:40px}" +
    "body.flow-mode-scrolled>.sections>.section-container{margin-block-end:100px}";
  doc.head!.append(style);
  const sections = doc.createElement("div");
  sections.setAttribute("class", "sections");
  for (let i = 0; i < 12; i += 1) {
    const container = doc.createElement("div");
    container.setAttribute("class", "section-container");
    for (let p = 0; p < 6; p += 1) {
      const para = doc.createElement("p");
      para.textContent =
        "A long paragraph of the novel's chapter, long enough to fill " +
        "lines in the column and in the scrolled page alike, so that the " +
        "layout has a real range in one flow and none in the other. ";
      container.append(para);
    }
    sections.append(container);
  }
  doc.body!.append(sections);
}

describe("EPUB flow modes (FR-10 / #18, §3.2's EPUB row)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    win = Zotero.getMainWindows()[0];
    doc = win.document;
  });

  describe("container detection", function () {
    it("a paginated chapter has nothing to scroll — the graceful null", function () {
      const { iframe, doc: view } = scratchIframeDoc(win);
      try {
        epubChapter(view, "paginated");
        assert.isNull(
          detectScrollContainer(view),
          "columns behind overflow: hidden never scroll",
        );
        const sections = view.querySelector(".sections") as HTMLElement;
        assert.equal(
          view.defaultView!.getComputedStyle(sections!)!.overflowY,
          "hidden",
          "the fixture reproduces the reader's hidden overflow",
        );
      } finally {
        iframe.remove();
      }
    });

    it("a scrolled chapter resolves to the viewport — the same fallback the snapshot uses", function () {
      const { iframe, doc: view } = scratchIframeDoc(win);
      try {
        epubChapter(view, "scrolled");
        const root = view.scrollingElement as HTMLElement;
        assert.isAbove(
          root.scrollHeight,
          root.clientHeight,
          "the scrolled chapter overflows the viewport",
        );
        assert.strictEqual(
          detectScrollContainer(view),
          root,
          "the document's root scroller is the container",
        );
      } finally {
        iframe.remove();
      }
    });
  });

  describe("the synchronous flow signal", function () {
    it("reads the content body's flow class; undefined without one", function () {
      const { iframe, doc: view } = scratchIframeDoc(win);
      try {
        assert.isUndefined(epubFlowModeOf(view), "no flow class yet");
        view.body!.setAttribute("class", "flow-mode-paginated");
        assert.equal(epubFlowModeOf(view), "paginated");
        view.body!.setAttribute("class", "flow-mode-scrolled");
        assert.equal(epubFlowModeOf(view), "scrolled");
        assert.isUndefined(epubFlowModeOf(null));
      } finally {
        iframe.remove();
      }
    });
  });

  describe("the pill's paginated hint", function () {
    function host(): ScrollPillHost {
      return {
        status: () => null,
        getSpeed: () => 45,
        setSpeed: () => {},
        getDirection: () => "down",
        setDirection: () => {},
        toggle: () => false,
        close: () => {},
      };
    }

    function mount(
      reason: "paginated" | null,
    ): ReturnType<typeof createScrollPill> {
      const pill = createScrollPill({
        doc,
        host: host(),
        presets: [20, 45, 80],
        unavailable: true,
        unavailableReason: reason,
      });
      doc.documentElement!.appendChild(pill.root);
      return pill;
    }

    it("names the fix for a paginated EPUB, the generic note otherwise", function () {
      const paginated = mount("paginated");
      const generic = mount(null);
      try {
        assert.equal(
          paginated.root.querySelector(".flow-pill-hint")?.textContent,
          "Paginated view — View ▸ Scrolled to auto-scroll",
        );
        assert.equal(
          generic.root.querySelector(".flow-pill-hint")?.textContent,
          "Auto-scroll not available here",
        );
        assert.equal(
          paginated.root.getAttribute("data-flow-pill-state"),
          "unavailable",
          "the controls stay hidden either way",
        );
      } finally {
        paginated.destroy();
        generic.destroy();
      }
    });
  });

  describe("the manager's recovery once the reader switches to Scrolled", function () {
    function harness(
      flow: () => string | undefined,
      retryMs?: number,
    ): {
      ui: ReturnType<typeof createWindowScrollUI>;
      service: ScrollerService;
      contexts: Map<string, { container: Element; frame: Window }>;
      cleanup(): void;
    } {
      const contexts = new Map<string, { container: Element; frame: Window }>();
      const service = new ScrollerService({
        resolveContext: (tabID) => contexts.get(tabID) ?? null,
        onEnded: () => {},
      });
      const ui = createWindowScrollUI({
        win,
        service,
        resolveActiveTabID: () => "tab-a",
        resolveReaderRect: () => RECT,
        resolveReaderType: () => "epub",
        resolveFlowMode: flow,
        syncMs: 20,
        retryMs,
      });
      return {
        ui,
        service,
        contexts,
        cleanup: () => {
          ui.destroy();
          service.disposeAll();
          for (const pill of doc.querySelectorAll(".flow-pill")) {
            (pill as HTMLElement).remove();
          }
        },
      };
    }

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

    const sleep = (ms: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, ms));

    it("a paginated EPUB mounts the hint, and the switch to Scrolled completes the command", async function () {
      let flow: string | undefined = "paginated";
      const h = harness(() => flow);
      const scroller = scrollContainer();
      const pill = (): HTMLElement | null =>
        doc.querySelector(".flow-pill") as HTMLElement | null;
      try {
        assert.isTrue(h.ui.toggleTab("tab-a"));
        assert.equal(
          pill()?.getAttribute("data-flow-pill-state"),
          "unavailable",
          "nothing to scroll while paginated",
        );
        assert.equal(
          pill()?.querySelector(".flow-pill-hint")?.textContent,
          "Paginated view — View ▸ Scrolled to auto-scroll",
        );
        assert.isNull(h.service.getStatus("tab-a"), "no controller yet");

        // View ▸ Scrolled: the reader relayouts, the viewport becomes
        // the scroller — the sync notices and the run starts.
        h.contexts.set("tab-a", { container: scroller.container, frame: win });
        flow = "scrolled";
        const deadline = Date.now() + 2_000;
        while (
          pill()?.getAttribute("data-flow-pill-state") !== "running" &&
          Date.now() < deadline
        ) {
          await sleep(20);
        }
        assert.equal(
          pill()?.getAttribute("data-flow-pill-state"),
          "running",
          "the pill recovered on its own",
        );
        assert.equal(h.service.getStatus("tab-a"), "running");
        assert.equal(
          pill()?.querySelector(".flow-pill-hint")?.textContent,
          "",
          "the paginated hint is gone",
        );
        await sleep(200);
        assert.isAbove(
          (scroller.container as HTMLElement).scrollTop,
          0,
          "the recovered run scrolls the viewport",
        );
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("an unavailable reader without a known cause retries for a bounded time — a loading document picks the run up (#72)", async function () {
      const h = harness(() => undefined, 1_000);
      const scroller = scrollContainer();
      const pill = (): HTMLElement | null =>
        doc.querySelector(".flow-pill") as HTMLElement | null;
      try {
        h.ui.toggleTab("tab-a");
        assert.equal(
          pill()?.querySelector(".flow-pill-hint")?.textContent,
          "Auto-scroll not available here",
        );
        assert.isNull(h.service.getStatus("tab-a"), "no controller yet");
        // The document finishes loading inside the budget: the command
        // that opened the pill completes itself.
        h.contexts.set("tab-a", { container: scroller.container, frame: win });
        const deadline = Date.now() + 2_000;
        while (
          pill()?.getAttribute("data-flow-pill-state") !== "running" &&
          Date.now() < deadline
        ) {
          await sleep(20);
        }
        assert.equal(
          pill()?.getAttribute("data-flow-pill-state"),
          "running",
          "the run started by itself once the container existed",
        );
        assert.equal(h.service.getStatus("tab-a"), "running");
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("after the budget the generic case stays put — no endless probing, no surprise start", async function () {
      const h = harness(() => undefined, 60);
      const scroller = scrollContainer();
      const pill = (): HTMLElement | null =>
        doc.querySelector(".flow-pill") as HTMLElement | null;
      try {
        h.ui.toggleTab("tab-a");
        await sleep(300); // well past the 60 ms budget
        assert.equal(
          pill()?.getAttribute("data-flow-pill-state"),
          "unavailable",
          "the pill waits for the next command",
        );
        // A container appearing after the budget is not picked up on
        // its own — the next play does it.
        h.contexts.set("tab-a", { container: scroller.container, frame: win });
        await sleep(120);
        assert.isNull(h.service.getStatus("tab-a"), "no surprise start");
        assert.isTrue(h.ui.toggleTab("tab-a"));
        assert.equal(h.service.getStatus("tab-a"), "running");
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });
  });
});

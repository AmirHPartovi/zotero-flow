import "./globals";
import { assert } from "chai";
import {
  SMART_PAUSE_GRACE_MS,
  createSmartPause,
  type SmartPauseOptions,
} from "../src/scroller/smart-pause";
import { ScrollController } from "../src/scroller/controller";
import { ScrollerService } from "../src/scroller/scroller-service";

/**
 * FR-10 acceptance suite (#17): smart pause — any manual input inside the
 * reader's view pauses the run without touching the timer, the resuming
 * gesture is ignored for the grace window, and disposal removes every
 * listener. The component runs against scratch iframe documents (the
 * shape production binds to — pdf.js's view document); the service case
 * proves the wiring (one watcher per controller, the grace after every
 * start and resume, the watcher dying with the controller). The live-reader case
 * lives in test/scroller-live.test.ts.
 */

interface Scratch {
  iframe: Element;
  doc: Document;
  frame: Window;
}

function scratchIframe(win: _ZoteroTypes.MainWindow): Scratch {
  const iframe = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "iframe",
  );
  iframe.setAttribute("style", "width: 300px; height: 200px; border: 0;");
  win.document.documentElement!.appendChild(iframe);
  const doc = (iframe as HTMLIFrameElement).contentDocument!;
  assert.isDefined(doc, "scratch iframe has no contentDocument");
  return { iframe, doc, frame: (iframe as HTMLIFrameElement).contentWindow! };
}

/**
 * A scripted frame queue that never fires — the service cases below are
 * about the grace window's clock and the watcher's binding, not the
 * scroll loop, so no run can end at the edge of a scratch iframe.
 */
function silentFrames() {
  return {
    schedule: (): number => 1,
    cancel: (): void => {},
  };
}

/** A scripted resize/mutation observer pair the cases drive by hand. */
function fakeObservers() {
  const resize = {
    calls: [] as Array<() => void>,
    observed: [] as Element[],
    disconnected: 0,
  };
  const mutation = {
    calls: [] as Array<() => void>,
    observed: [] as Array<{ target: Element; options: MutationObserverInit }>,
    disconnected: 0,
  };
  const createResizeObserver = (callback: () => void) => {
    resize.calls.push(callback);
    return {
      observe: (target: Element) => {
        resize.observed.push(target);
      },
      disconnect: () => {
        resize.disconnected += 1;
      },
    };
  };
  const createMutationObserver = (callback: () => void) => {
    mutation.calls.push(callback);
    return {
      observe: (target: Element, options: MutationObserverInit) => {
        mutation.observed.push({ target, options });
      },
      disconnect: () => {
        mutation.disconnected += 1;
      },
    };
  };
  return { resize, mutation, createResizeObserver, createMutationObserver };
}

describe("smart pause (FR-10 / #17)", function () {
  let win: _ZoteroTypes.MainWindow;

  before(function () {
    win = Zotero.getMainWindows()[0];
  });

  describe("the component (§2.2)", function () {
    let scratch: Scratch;
    let pauses: number;
    let running: boolean;
    let observers: ReturnType<typeof fakeObservers>;
    let clock: number;

    beforeEach(function () {
      scratch = scratchIframe(win);
      pauses = 0;
      running = true;
      clock = 1_000;
      observers = fakeObservers();
    });

    afterEach(function () {
      scratch.iframe.remove();
    });

    function build(overrides: Partial<SmartPauseOptions> = {}) {
      return createSmartPause({
        doc: scratch.doc,
        frame: scratch.frame,
        container: scratch.doc.body,
        toolDoc: scratch.doc,
        pause: () => {
          pauses += 1;
        },
        isRunning: () => running,
        now: () => clock,
        createResizeObserver: observers.createResizeObserver,
        createMutationObserver: observers.createMutationObserver,
        ...overrides,
      });
    }

    /** Dispatch a typed event (keys and pointers need their real classes). */
    const fire = (
      type: string,
      init: EventInit = {},
      target: EventTarget = scratch.doc,
    ): void => {
      const frame = scratch.frame as Window & {
        PointerEvent?: new (type: string, init: EventInit) => Event;
      };
      const Ctor =
        type === "keydown"
          ? frame.KeyboardEvent
          : type === "wheel"
            ? frame.WheelEvent
            : type === "pointermove"
              ? (frame.PointerEvent ?? frame.MouseEvent)
              : type === "touchstart"
                ? (frame.TouchEvent ?? frame.Event)
                : frame.Event;
      target.dispatchEvent(new Ctor(type, { bubbles: true, ...init }));
    };

    it("a wheel inside the view pauses the live run — once per event", function () {
      const watcher = build();
      fire("wheel");
      fire("wheel");
      assert.equal(pauses, 2);
      watcher.dispose();
    });

    it("never pauses when no run is live (idle, paused, ended)", function () {
      const watcher = build();
      running = false;
      fire("wheel");
      fire("touchstart");
      fire("pointermove", { buttons: 1 });
      fire("keydown", { key: "PageDown" });
      assert.equal(pauses, 0);
      watcher.dispose();
    });

    it("the keyboard scroll keys pause — unmodified, and never inside a text field", function () {
      const watcher = build();
      for (const key of [
        " ",
        "PageDown",
        "PageUp",
        "ArrowDown",
        "ArrowUp",
        "Home",
        "End",
      ]) {
        fire("keydown", { key });
      }
      assert.equal(pauses, 7, "each scroll key is a manual scroll");
      fire("keydown", { key: "a" });
      fire("keydown", { key: "ArrowDown", altKey: true });
      fire("keydown", { key: "ArrowDown", ctrlKey: true });
      fire("keydown", { key: "ArrowDown", shiftKey: true });
      fire("keydown", { key: "ArrowDown", metaKey: true });
      assert.equal(
        pauses,
        7,
        "letters and modified keys (the plugin's own Alt+arrows) are not scrolling",
      );
      const input = scratch.doc.createElement("input");
      scratch.doc.body.append(input);
      fire("keydown", { key: " " }, input);
      assert.equal(pauses, 7, "typing a space into a field is not scrolling");
      watcher.dispose();
    });

    it("a text selection pauses; a collapsed caret does not", async function () {
      const watcher = build();
      const text = scratch.doc.createElement("p");
      text.textContent = "select some of this text to pause";
      scratch.doc.body.append(text);
      // A scratch iframe exposes no live selection object — script one.
      let selection: {
        rangeCount: number;
        isCollapsed: boolean;
        removeAllRanges(): void;
        addRange(range: Range): void;
      } | null = null;
      (scratch.doc as unknown as { getSelection: () => unknown }).getSelection =
        () => selection;
      (
        scratch.frame as unknown as { getSelection: () => unknown }
      ).getSelection = () => selection;
      const scripted = {
        rangeCount: 0,
        isCollapsed: true,
        removeAllRanges(): void {
          scripted.rangeCount = 0;
          scripted.isCollapsed = true;
        },
        addRange(range: Range): void {
          scripted.rangeCount = 1;
          scripted.isCollapsed = range.collapsed;
        },
      };
      selection = scripted;
      const range = scratch.doc.createRange();
      range.setStart(text.firstChild!, 0);
      range.setEnd(text.firstChild!, 5);
      selection.removeAllRanges();
      fire("selectionchange");
      assert.equal(pauses, 0, "nothing selected yet");
      selection.addRange(range);
      fire("selectionchange");
      assert.equal(pauses, 1, "a dragged selection is manual input");
      watcher.dispose();
    });

    it("a pressed-pointer move (a drag) pauses; a hover does not", function () {
      const watcher = build();
      fire("pointermove", { buttons: 0 });
      assert.equal(pauses, 0);
      fire("pointermove", { buttons: 1 });
      assert.equal(pauses, 1);
      watcher.dispose();
    });

    it("a touch starts a manual scroll", function () {
      const watcher = build();
      fire("touchstart");
      assert.equal(pauses, 1);
      watcher.dispose();
    });

    it("entering an annotation tool pauses — body[data-tool] on the reader document", function () {
      const watcher = build();
      assert.equal(
        observers.mutation.observed.length,
        1,
        "one tool observer on the reader body",
      );
      assert.deepEqual(
        observers.mutation.observed[0]!.options.attributeFilter,
        ["data-tool"],
      );
      scratch.doc.body.setAttribute("data-tool", "pointer");
      observers.mutation.calls[0]!();
      assert.equal(pauses, 0, "the pointer tool is not annotating");
      scratch.doc.body.setAttribute("data-tool", "highlight");
      observers.mutation.calls[0]!();
      assert.equal(pauses, 1, "a highlight tool is");
      scratch.doc.body.setAttribute("data-tool", "note");
      observers.mutation.calls[0]!();
      assert.equal(pauses, 2);
      watcher.dispose();
    });

    it("a container resize pauses — but not ResizeObserver's initial notification", function () {
      const watcher = build();
      assert.deepEqual(observers.resize.observed, [scratch.doc.body]);
      const notify = observers.resize.calls[0]!;
      notify();
      assert.equal(pauses, 0, "the initial observation is not a resize");
      notify();
      assert.equal(pauses, 1, "a sidebar drag / pane resize / zoom is");
      watcher.dispose();
    });

    it("the view frame's resize event pauses", function () {
      const watcher = build();
      fire("resize", {}, scratch.frame);
      assert.equal(pauses, 1);
      watcher.dispose();
    });

    it("the grace window: the resuming gesture is ignored for 400 ms, then input pauses again", function () {
      const watcher = build();
      watcher.armGrace();
      assert.isFalse(watcher.isArmed());
      fire("wheel");
      fire("keydown", { key: "PageDown" });
      assert.equal(pauses, 0, "inside the window nothing pauses");
      clock += SMART_PAUSE_GRACE_MS - 1;
      fire("wheel");
      assert.equal(pauses, 0);
      clock += 1;
      assert.isTrue(watcher.isArmed());
      fire("wheel");
      assert.equal(pauses, 1, "the window has closed");
      watcher.dispose();
    });

    it("without a container or a tool document no observer is created", function () {
      const watcher = build({ container: null, toolDoc: null });
      assert.lengthOf(observers.resize.calls, 0);
      assert.lengthOf(observers.mutation.calls, 0);
      watcher.dispose();
    });

    it("dispose removes every listener and disconnects both observers", function () {
      const watcher = build();
      observers.resize.calls[0]!();
      watcher.dispose();
      watcher.dispose();
      fire("wheel");
      fire("touchstart");
      fire("pointermove", { buttons: 1 });
      fire("keydown", { key: " " });
      fire("resize", {}, scratch.frame);
      observers.resize.calls[0]!();
      observers.mutation.calls[0]!();
      assert.equal(pauses, 0, "nothing reaches the run after disposal");
      assert.equal(observers.resize.disconnected, 1);
      assert.equal(observers.mutation.disconnected, 1);
      assert.isFalse(watcher.isArmed());
    });
  });

  describe("the service wiring", function () {
    let scratch: Scratch;

    beforeEach(function () {
      scratch = scratchIframe(win);
    });

    afterEach(function () {
      scratch.iframe.remove();
    });

    it("binds one watcher per controller over the context's view document", async function () {
      // A real scroll range — an unscrollable container ends the run at
      // once (the engine parks at its only position), and the controller
      // would be gone before the grace window passes.
      const scrollable = scratch.doc.createElement("div");
      scrollable.style.cssText = "height: 80px; overflow-y: auto;";
      const tall = scratch.doc.createElement("div");
      tall.style.cssText = "height: 800px;";
      scrollable.append(tall);
      scratch.doc.body.append(scrollable);
      const service = new ScrollerService({
        resolveContext: () => ({
          container: scrollable,
          frame: scratch.frame,
          doc: scratch.doc,
          readerDoc: scratch.doc,
        }),
        defaultSpeed: () => 60,
      });
      try {
        assert.isTrue(service.start("tab-1"));
        assert.equal(service.getStatus("tab-1"), "running");
        // §2.2: a fresh start arms the grace window too — the wheel has
        // to come after it for the binding to show.
        await new Promise((resolve) =>
          setTimeout(resolve, SMART_PAUSE_GRACE_MS + 80),
        );
        scratch.doc.dispatchEvent(
          new scratch.frame.Event("wheel", { bubbles: true }),
        );
        assert.equal(
          service.getStatus("tab-1"),
          "paused",
          "the wheel paused the run",
        );
      } finally {
        service.disposeAll();
      }
    });

    it("a fresh start and every resume arm the grace window; the watcher dies with the controller", async function () {
      // The controller's frames are scripted and never fire (the rAF
      // seam): the case is about the grace window's clock, not the
      // scroll loop, so the run never reaches any document edge and
      // the statuses flip only through the watcher's events.
      const service = new ScrollerService({
        resolveContext: () => ({
          container: scratch.doc.body,
          frame: scratch.frame,
          doc: scratch.doc,
        }),
        defaultSpeed: () => 60,
        createController: (init) =>
          new ScrollController({
            ...init,
            schedule: silentFrames().schedule,
            cancel: silentFrames().cancel,
          }),
      });
      const wheel = (): void =>
        scratch.doc.dispatchEvent(
          new scratch.frame.Event("wheel", { bubbles: true }),
        );
      try {
        service.start("tab-1");
        wheel();
        assert.equal(
          service.getStatus("tab-1"),
          "running",
          "a fresh start arms the grace window too",
        );
        await new Promise((resolve) =>
          setTimeout(resolve, SMART_PAUSE_GRACE_MS + 80),
        );
        wheel();
        assert.equal(service.getStatus("tab-1"), "paused", "after the window");
        assert.isTrue(service.resume("tab-1"));
        wheel();
        assert.equal(
          service.getStatus("tab-1"),
          "running",
          "inside the grace window",
        );
        await new Promise((resolve) =>
          setTimeout(resolve, SMART_PAUSE_GRACE_MS + 80),
        );
        wheel();
        assert.equal(service.getStatus("tab-1"), "paused", "after the window");
        assert.equal(service.toggle("tab-1"), "resumed");
        wheel();
        assert.equal(
          service.getStatus("tab-1"),
          "running",
          "toggle's resume arms it too",
        );
        assert.isTrue(service.stop("tab-1"));
        wheel();
        assert.isNull(service.getStatus("tab-1"), "no controller, no reaction");
      } finally {
        service.disposeAll();
      }
    });

    it("a scripted context without a document gets no watcher (no smart pause)", function () {
      const service = new ScrollerService({
        resolveContext: () => ({
          container: scratch.doc.body,
          frame: scratch.frame,
        }),
        defaultSpeed: () => 60,
      });
      try {
        service.start("tab-1");
        scratch.doc.dispatchEvent(
          new scratch.frame.Event("wheel", { bubbles: true }),
        );
        assert.equal(service.getStatus("tab-1"), "running");
      } finally {
        service.disposeAll();
      }
    });
  });
});

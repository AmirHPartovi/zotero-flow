import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import {
  detectScrollContainer,
  findScrollableAncestor,
  isScrollable,
} from "../src/scroller/containers";
import {
  DEFAULT_SCROLL_SPEED,
  MAX_FRAME_DT_MS,
  SCROLL_SPEED_LIMITS,
  ScrollController,
  clampScrollSpeed,
  type ScrollControllerOptions,
  type ScrollDirection,
} from "../src/scroller/controller";
import {
  ScrollerService,
  type ReaderScrollContext,
} from "../src/scroller/scroller-service";
import { getPref, setPref } from "../src/store/prefs";
import { htmlEl } from "../src/ui/dom";

/**
 * FR-10 acceptance suite (#15): the scroll engine. Container detection
 * runs against scratch iframe documents — the same shape production
 * reads (detection works inside the reader's iframe) — and the
 * controller/service drive on a scripted frame queue with an injectable
 * clock, the same determinism contract the timer suite gets from
 * ManualClock. No real PDF is required: the live adapter
 * (reader._iframe) stays feature-detected and is covered by the startup
 * smoke plus the manual §4 checklist; everything here proves the
 * engine's math, lifecycle and bookkeeping.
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
    /** Run `count` live (non-cancelled) frames, oldest first. */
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
    /** Live frames still queued (cancelled ones do not count). */
    pending: (): number =>
      queue.filter((entry) => !cancelled.has(entry.handle)).length,
  };
}

/** A scripted frame clock — the controller's `now` seam under test. */
function manualClock() {
  const state = { at: 0 };
  return {
    now: (): number => state.at,
    advance: (ms: number): void => {
      state.at += ms;
    },
  };
}

interface ScrollFixture {
  host: Element;
  container: Element;
  /** The container's furthest scrollTop (its live layout, not a guess). */
  maxScrollTop: () => number;
  remove: () => void;
}

/** A 600 px document in a 60 px scroll box, mounted in the main window. */
function scrollFixture(win: _ZoteroTypes.MainWindow): ScrollFixture {
  const doc = win.document;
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
  return {
    host,
    container,
    maxScrollTop: () =>
      Math.max(0, container.scrollHeight - container.clientHeight),
    remove: () => host.remove(),
  };
}

/**
 * A scratch iframe document for detection — production detects inside
 * the reader's iframe, so the candidates are matched against a real
 * iframe document's layout, isolated from the main window's chrome DOM.
 */
function scratchIframeDoc(win: _ZoteroTypes.MainWindow): {
  iframe: Element;
  doc: Document;
} {
  // htmlEl's tag table has no iframe — create it directly in the XHTML
  // namespace (the chrome document's own).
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

/** Build a styled div inside `doc` (scratch docs are plain HTML). */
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

describe("scroll engine (FR-10 / #15)", function () {
  let win: _ZoteroTypes.MainWindow;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
  });

  describe("container detection (§3.2)", function () {
    it("finds the pdf.js viewer container when it is the scroller", function () {
      const { iframe, doc } = scratchIframeDoc(win);
      try {
        const viewer = styledDiv(
          doc,
          "width: 100px; height: 40px; overflow: auto;",
          { id: "viewerContainer" },
        );
        viewer.append(styledDiv(doc, "width: 80px; height: 400px;"));
        doc.body.append(viewer);
        assert.strictEqual(
          detectScrollContainer(doc),
          viewer,
          "the #viewerContainer candidate must win when it scrolls",
        );
      } finally {
        iframe.remove();
      }
    });

    it("falls back to the closest scrollable ancestor of .pdfViewer", function () {
      const { iframe, doc } = scratchIframeDoc(win);
      try {
        const wrapper = styledDiv(
          doc,
          "width: 100px; height: 50px; overflow: auto;",
        );
        const pages = styledDiv(doc, "width: 90px; height: 400px;", {
          class: "pdfViewer",
        });
        wrapper.append(pages);
        doc.body.append(wrapper);
        assert.strictEqual(
          detectScrollContainer(doc),
          wrapper,
          "the scrollable ancestor of .pdfViewer must be detected",
        );
      } finally {
        iframe.remove();
      }
    });

    it("returns null when nothing scrolls — the graceful state", function () {
      const { iframe, doc } = scratchIframeDoc(win);
      try {
        const plain = styledDiv(doc, "width: 100px; height: 50px;");
        doc.body.append(plain);
        assert.isNull(
          detectScrollContainer(doc),
          "a document with no scroll range must resolve to null, never throw",
        );
      } finally {
        iframe.remove();
      }
    });

    it("isScrollable requires both an overflow keyword and a scroll range", function () {
      const { iframe, doc } = scratchIframeDoc(win);
      try {
        const scrolling = styledDiv(doc, "height: 40px; overflow: auto;");
        scrolling.append(styledDiv(doc, "height: 300px;"));
        const tallButVisible = styledDiv(doc, "height: 40px;");
        tallButVisible.append(styledDiv(doc, "height: 300px;"));
        doc.body.append(scrolling, tallButVisible);
        assert.isTrue(isScrollable(scrolling));
        assert.isFalse(
          isScrollable(tallButVisible),
          "overflow: visible with a scroll range is not a scroller",
        );
        assert.isFalse(isScrollable(null));
      } finally {
        iframe.remove();
      }
    });

    it("findScrollableAncestor walks up to the first scrolling wrapper", function () {
      const { iframe, doc } = scratchIframeDoc(win);
      try {
        const outer = styledDiv(doc, "height: 80px;");
        const scrolling = styledDiv(doc, "height: 60px; overflow: scroll;");
        const inner = styledDiv(doc, "width: 50px; height: 300px;");
        const start = doc.createElement("span");
        inner.append(start);
        scrolling.append(inner);
        outer.append(scrolling);
        doc.body.append(outer);
        assert.strictEqual(
          findScrollableAncestor(start),
          scrolling,
          "the walk must stop at the first scrollable ancestor",
        );
      } finally {
        iframe.remove();
      }
      // The empty case runs in its own short document: no element up
      // the chain has a scroll range, whatever the root's computed
      // overflow keyword is.
      const bare = scratchIframeDoc(win);
      try {
        const small = styledDiv(bare.doc, "height: 30px;");
        const smallStart = bare.doc.createElement("span");
        small.append(smallStart);
        bare.doc.body.append(small);
        assert.isNull(findScrollableAncestor(smallStart));
      } finally {
        bare.iframe.remove();
      }
    });
  });

  describe("the controller (§3.3)", function () {
    interface Harness {
      fixture: ScrollFixture;
      frames: ReturnType<typeof manualFrames>;
      clock: ReturnType<typeof manualClock>;
      ends: number;
      controller: ScrollController;
    }

    /** A controller on the fixture, driven by the scripted seams. */
    function harness(
      raw: { speed?: number; direction?: ScrollDirection } = {},
    ): Harness {
      const fixture = scrollFixture(win);
      const frames = manualFrames();
      const clock = manualClock();
      const state = { ends: 0 };
      const options: ScrollControllerOptions = {
        container: fixture.container,
        // The frame window is never touched — the seams are injected.
        frame: win,
        speed: raw.speed,
        direction: raw.direction,
        onEnd: () => {
          state.ends += 1;
        },
        schedule: frames.schedule,
        cancel: frames.cancel,
        now: clock.now,
      };
      const h: Harness = {
        fixture,
        frames,
        clock,
        get ends() {
          return state.ends;
        },
        controller: new ScrollController(options),
      };
      return h;
    }

    /** One live frame after `ms` of scripted time. */
    function step(h: Harness, ms = MAX_FRAME_DT_MS): void {
      h.clock.advance(ms);
      h.frames.flush(1);
    }

    /** Drive frames until the controller reports a terminal status. */
    function driveUntil(h: Harness, status: "ended", maxFrames = 100): void {
      for (let i = 0; i < maxFrames; i += 1) {
        if (h.controller.getStatus() === status) {
          return;
        }
        step(h);
      }
      assert.fail(
        `the controller never reached "${status}" within ${maxFrames} frames`,
      );
    }

    it("clamps speed into FR-10's 1–200 px/s range", function () {
      assert.equal(clampScrollSpeed(0), SCROLL_SPEED_LIMITS.min);
      assert.equal(clampScrollSpeed(-5), SCROLL_SPEED_LIMITS.min);
      assert.equal(clampScrollSpeed(9999), SCROLL_SPEED_LIMITS.max);
      assert.equal(clampScrollSpeed(Number.NaN), DEFAULT_SCROLL_SPEED);
      assert.equal(clampScrollSpeed(45.4), 45);
    });

    it("advances at the configured speed — 10 px per 100 ms frame at 100 px/s", function () {
      const h = harness({ speed: 100 });
      assert.isTrue(h.controller.start());
      step(h);
      assert.equal(h.fixture.container.scrollTop, 10);
      step(h);
      step(h);
      assert.equal(h.fixture.container.scrollTop, 30);
      assert.equal(h.controller.getStatus(), "running");
      h.controller.dispose();
      h.fixture.remove();
    });

    it("keeps sub-pixel remainders — a 1 px/s scroll still advances", function () {
      const h = harness({ speed: 1 });
      h.controller.start();
      // 0.1 px per frame rounds to zero on the first frames; the
      // accumulator must carry the remainder instead of losing it.
      step(h);
      assert.equal(h.fixture.container.scrollTop, 0);
      for (let i = 0; i < 4; i += 1) {
        step(h);
      }
      assert.isAtLeast(
        h.fixture.container.scrollTop,
        1,
        "five frames at 1 px/s must have advanced a visible pixel",
      );
      h.controller.dispose();
      h.fixture.remove();
    });

    it("clamps a stalled tab's dt — a hidden tab never jumps", function () {
      const h = harness({ speed: SCROLL_SPEED_LIMITS.max });
      h.controller.start();
      h.clock.advance(10_000);
      h.frames.flush(1);
      assert.equal(
        h.fixture.container.scrollTop,
        (SCROLL_SPEED_LIMITS.max * MAX_FRAME_DT_MS) / 1000,
        "10 s between frames must advance one clamped frame, not ten seconds",
      );
      h.controller.dispose();
      h.fixture.remove();
    });

    it("stops at the document edge and reports the end exactly once", function () {
      const h = harness({ speed: SCROLL_SPEED_LIMITS.max });
      h.controller.start();
      driveUntil(h, "ended");
      assert.equal(
        h.fixture.container.scrollTop,
        h.fixture.maxScrollTop(),
        "the run must end parked at the bottom",
      );
      assert.equal(h.ends, 1);
      assert.equal(
        h.frames.pending(),
        0,
        "no live frame may remain queued after the end",
      );
      h.fixture.remove();
    });

    it("scrolls upward when reversed and ends parked at the top", function () {
      const h = harness({ speed: SCROLL_SPEED_LIMITS.max, direction: "up" });
      h.fixture.container.scrollTop = h.fixture.maxScrollTop();
      h.controller.start();
      driveUntil(h, "ended");
      assert.equal(h.fixture.container.scrollTop, 0);
      assert.equal(h.ends, 1);
      h.fixture.remove();
    });

    it("pause freezes the loop; resume continues from the actual position", function () {
      const h = harness({ speed: 100 });
      h.controller.start();
      step(h);
      assert.isTrue(h.controller.pause());
      assert.equal(h.controller.getStatus(), "paused");
      h.frames.flush(5);
      assert.equal(h.fixture.container.scrollTop, 10);
      assert.isTrue(h.controller.resume());
      step(h);
      assert.equal(h.fixture.container.scrollTop, 20);
      h.controller.dispose();
      h.fixture.remove();
    });

    it("flips direction instantly without stopping the loop", function () {
      const h = harness({ speed: 100 });
      h.controller.start();
      step(h);
      assert.equal(h.fixture.container.scrollTop, 10);
      // Park the view mid-document; the flip must reverse from the
      // actual position without pausing the loop.
      h.fixture.container.scrollTop = 300;
      h.controller.setDirection("up");
      step(h);
      assert.equal(h.fixture.container.scrollTop, 290);
      assert.equal(h.controller.getStatus(), "running");
      h.controller.dispose();
      h.fixture.remove();
    });

    it("never fights a foreign scroll position — the accumulator rebases", function () {
      const h = harness({ speed: 100 });
      h.controller.start();
      step(h);
      // The user scrolls manually mid-run (§3.4's zoom/anchor case).
      h.fixture.container.scrollTop = 300;
      step(h);
      assert.equal(
        h.fixture.container.scrollTop,
        310,
        "the loop must continue from the foreign position, not jump back",
      );
      h.controller.dispose();
      h.fixture.remove();
    });

    it("stops quietly when the container leaves the document", function () {
      const h = harness({ speed: 100 });
      h.controller.start();
      step(h);
      h.fixture.remove();
      step(h);
      assert.equal(h.controller.getStatus(), "idle");
      assert.equal(h.ends, 0, "a closed document was not read to its end");
      assert.equal(h.frames.pending(), 0);
    });

    it("dispose ends the loop for good and is idempotent", function () {
      const h = harness({ speed: 100 });
      h.controller.start();
      step(h);
      h.controller.dispose();
      assert.equal(h.controller.getStatus(), "idle");
      h.frames.flush(3);
      assert.equal(h.fixture.container.scrollTop, 10);
      assert.isFalse(h.controller.start(), "a disposed controller stays dead");
      h.controller.dispose();
      h.fixture.remove();
    });
  });

  describe("the service (§3.1)", function () {
    /** A service whose seams are scripted: contexts, frames, ends. */
    function scriptedService() {
      const created: Array<{
        controller: ScrollController;
        frames: ReturnType<typeof manualFrames>;
        clock: ReturnType<typeof manualClock>;
      }> = [];
      const contexts = new Map<string, ReaderScrollContext>();
      const ends: string[] = [];
      const service = new ScrollerService({
        resolveContext: (tabID) => contexts.get(tabID) ?? null,
        onEnded: (tabID) => ends.push(tabID),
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
      return { service, contexts, created, ends };
    }

    /** Register a scratch reader tab under `tabID`. */
    function registerTab(
      s: ReturnType<typeof scriptedService>,
      tabID: string,
    ): ScrollFixture {
      const fixture = scrollFixture(win);
      s.contexts.set(tabID, { container: fixture.container, frame: win });
      return fixture;
    }

    it("creates one controller per tab and starts it", function () {
      const s = scriptedService();
      const a = registerTab(s, "tab-a");
      const b = registerTab(s, "tab-b");
      try {
        assert.isTrue(s.service.start("tab-a"));
        assert.isTrue(s.service.start("tab-b"));
        assert.equal(s.created.length, 2, "one controller per tab");
        assert.equal(s.service.getStatus("tab-a"), "running");
        assert.equal(s.service.getStatus("tab-b"), "running");
        // The two loops advance independently.
        s.created[0].clock.advance(MAX_FRAME_DT_MS);
        s.created[0].frames.flush(1);
        assert.isAbove(a.container.scrollTop, 0, "tab-a's loop advanced");
        assert.equal(b.container.scrollTop, 0, "tab-b's loop is untouched");
        s.created[1].clock.advance(MAX_FRAME_DT_MS);
        s.created[1].frames.flush(1);
        assert.isAbove(b.container.scrollTop, 0, "tab-b's loop advanced");
      } finally {
        s.service.disposeAll();
        a.remove();
        b.remove();
      }
    });

    it("start is idempotent while a controller is live", function () {
      const s = scriptedService();
      const a = registerTab(s, "tab-a");
      try {
        assert.isTrue(s.service.start("tab-a"));
        assert.isTrue(s.service.start("tab-a"));
        assert.equal(s.created.length, 1);
        assert.equal(s.service.getStatus("tab-a"), "running");
      } finally {
        s.service.disposeAll();
        a.remove();
      }
    });

    it("creates nothing when the reader exposes no scroll container", function () {
      const s = scriptedService();
      assert.isFalse(s.service.start("tab-missing"));
      assert.isEmpty(s.created);
      assert.isNull(s.service.getStatus("tab-missing"));
    });

    it("toggle plays and pauses — the pill's one-button contract", function () {
      const s = scriptedService();
      const a = registerTab(s, "tab-a");
      try {
        assert.equal(s.service.toggle("tab-a"), "started");
        assert.equal(s.service.toggle("tab-a"), "paused");
        assert.equal(s.service.getStatus("tab-a"), "paused");
        assert.equal(s.service.toggle("tab-a"), "resumed");
        assert.equal(s.service.getStatus("tab-a"), "running");
        assert.isFalse(
          s.service.toggle("tab-missing"),
          "a reader without a scroll container toggles to false",
        );
      } finally {
        s.service.disposeAll();
        a.remove();
      }
    });

    it("pause, resume, stop — and the bookkeeping each one keeps", function () {
      const s = scriptedService();
      const a = registerTab(s, "tab-a");
      try {
        s.service.start("tab-a");
        assert.isTrue(s.service.pause("tab-a"));
        assert.equal(s.service.getStatus("tab-a"), "paused");
        assert.isTrue(s.service.resume("tab-a"));
        assert.equal(s.service.getStatus("tab-a"), "running");
        assert.isTrue(s.service.stop("tab-a"));
        assert.isNull(s.service.getController("tab-a"));
        assert.isFalse(s.service.stop("tab-a"));
      } finally {
        s.service.disposeAll();
        a.remove();
      }
    });

    it("setSpeed clamps through the engine; setDirection flips live", function () {
      const s = scriptedService();
      const a = registerTab(s, "tab-a");
      try {
        s.service.start("tab-a");
        assert.isTrue(s.service.setSpeed("tab-a", 9999));
        assert.equal(
          s.created[0].controller.getSpeed(),
          SCROLL_SPEED_LIMITS.max,
        );
        assert.isTrue(s.service.setDirection("tab-a", "up"));
        assert.equal(s.created[0].controller.getDirection(), "up");
        assert.isFalse(s.service.setSpeed("tab-missing", 10));
        assert.isFalse(s.service.setDirection("tab-missing", "down"));
      } finally {
        s.service.disposeAll();
        a.remove();
      }
    });

    it("completing a run drops the controller and fires the end hook once", function () {
      const s = scriptedService();
      const a = registerTab(s, "tab-a");
      try {
        assert.isTrue(s.service.start("tab-a"));
        const { controller, frames, clock } = s.created[0];
        controller.setSpeed(SCROLL_SPEED_LIMITS.max);
        for (
          let i = 0;
          i < 100 && s.service.getStatus("tab-a") === "running";
          i += 1
        ) {
          clock.advance(MAX_FRAME_DT_MS);
          frames.flush(1);
        }
        assert.deepEqual(s.ends, ["tab-a"], "the end hook fired exactly once");
        assert.isNull(
          s.service.getController("tab-a"),
          "the completed controller is dropped",
        );
        assert.equal(
          a.container.scrollTop,
          a.maxScrollTop(),
          "the container stays parked at the bottom",
        );
      } finally {
        s.service.disposeAll();
        a.remove();
      }
    });

    it("sweeps controllers whose container left the document", function () {
      const s = scriptedService();
      const a = registerTab(s, "tab-a");
      try {
        assert.isTrue(s.service.start("tab-a"));
        assert.isNotNull(s.service.getController("tab-a"));
        a.remove();
        assert.isNull(
          s.service.getController("tab-a"),
          "a closed tab's entry must be swept on the next call",
        );
      } finally {
        s.service.disposeAll();
      }
    });

    it("disposeAll stops everything — the shutdown path", function () {
      const s = scriptedService();
      const a = registerTab(s, "tab-a");
      const b = registerTab(s, "tab-b");
      try {
        s.service.start("tab-a");
        s.service.start("tab-b");
        s.service.disposeAll();
        assert.isNull(s.service.getStatus("tab-a"));
        assert.isNull(s.service.getStatus("tab-b"));
        for (const { controller } of s.created) {
          assert.isFalse(controller.start(), "disposed controllers stay dead");
        }
      } finally {
        a.remove();
        b.remove();
      }
    });

    it("the production default speed reads the pref, clamped", function () {
      const saved = getPref("scrollDefaultSpeed");
      const s = scriptedService(); // no defaultSpeed override → the pref reader
      const a = registerTab(s, "tab-a");
      try {
        assert.equal(
          getPref("scrollDefaultSpeed"),
          16,
          "the scaffold-seeded default must be present (#70)",
        );
        assert.isTrue(s.service.start("tab-a"));
        assert.equal(s.created[0].controller.getSpeed(), 16);
        s.service.stop("tab-a");
        setPref("scrollDefaultSpeed", 9999);
        assert.isTrue(s.service.start("tab-a"));
        assert.equal(
          s.created[1].controller.getSpeed(),
          SCROLL_SPEED_LIMITS.max,
          "a foreign out-of-range pref clamps to 200",
        );
      } finally {
        s.service.disposeAll();
        a.remove();
        setPref("scrollDefaultSpeed", saved);
      }
    });

    it("exposes the service on Zotero.Flow.api.scroller", function () {
      const flow = (
        Zotero as unknown as Record<string, { api?: { scroller?: unknown } }>
      )[config.addonInstance];
      assert.isDefined(
        flow?.api?.scroller,
        "Zotero.Flow.api.scroller is missing",
      );
      assert.isFunction(
        (flow?.api?.scroller as ScrollerService).toggle,
        "the exposed service must carry the toggle surface",
      );
    });
  });
});

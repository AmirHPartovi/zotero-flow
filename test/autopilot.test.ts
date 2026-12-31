import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import {
  autopilotHint,
  createAutopilot,
  type AutopilotHost,
} from "../src/scroller/autopilot";
import {
  createWindowScrollUI,
  type ReaderRect,
} from "../src/scroller/pill-manager";
import { ScrollerService } from "../src/scroller/scroller-service";
import { getPref, setPref } from "../src/store/prefs";
import { onPrefsPaneLoad } from "../src/ui/prefs-pane";
import { createTimerPopover } from "../src/ui/popover";
import { htmlEl } from "../src/ui/dom";

/**
 * Reading autopilot (FR-11 / #19) and the pane's Auto-scroll section
 * (#46 item 2): the engine → scroll tie over a ManualClock engine and a
 * recorder host, the follow / pause commands against the real pill
 * manager, the popover toggle, and the pane's default-speed / presets /
 * autopilot controls bound through prefs.ts.
 */

const MIN = 60_000;
const RECT: ReaderRect = {
  left: 100,
  top: 50,
  width: 400,
  height: 300,
  bottom: 350,
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Poll `condition` every 10 ms until it holds or `ms` passes. */
async function waitForCondition(
  condition: () => boolean,
  ms: number,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("waitForCondition timed out");
    }
    await sleep(10);
  }
}

function scrollContainer(doc: Document): {
  container: Element;
  remove(): void;
} {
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

function createEngine(clock: ManualClock): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, autoStartBreaks: false },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

/** A recorder host: every command lands in `calls`. */
function recorderHost(enabled: () => boolean): AutopilotHost & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    isEnabled: enabled,
    startActive: () => {
      calls.push("start");
      return true;
    },
    pauseActive: () => {
      calls.push("pause");
    },
    pauseAll: () => {
      calls.push("pauseAll");
    },
  };
}

describe("reading autopilot (FR-11 / #19)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;
  let savedAutopilot: boolean;

  before(function () {
    win = Zotero.getMainWindows()[0];
    doc = win.document;
    savedAutopilot = getPref("autopilot");
  });

  afterEach(async function () {
    setPref("autopilot", savedAutopilot);
    // The plugin's own pref observer speaks when the follow cannot act
    // (#72) — its toast lives in the plugin bundle, not in this test
    // bundle's module graph, so `closeFlowToast` here cannot reach it.
    // Take the element out of the window directly; the suite's flips
    // must not leave a toast behind for other suites.
    await sleep(0);
    for (const toast of doc.querySelectorAll(".flow-toast")) {
      (toast as HTMLElement).remove();
    }
  });

  describe("the engine → scroll tie", function () {
    it("with the pref off, nothing starts by itself — a run only ends with the focus interval", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const host = recorderHost(() => false);
      const autopilot = createAutopilot({ timer, host });
      try {
        timer.start();
        assert.deepEqual(
          host.calls,
          [],
          "starting a focus interval never starts a scroll without the pref",
        );
        // The focus completes → a break: the always-on tie pauses every
        // live run, and nothing else happens.
        clock.advance(30 * MIN);
        assert.deepEqual(host.calls, ["pauseAll"]);
        timer.skip(); // → the next focus, paused (auto-start off)
        assert.deepEqual(host.calls, ["pauseAll"], "no pause without a run");
        timer.resume();
        assert.deepEqual(host.calls, ["pauseAll"], "resuming never starts");
        timer.pause();
        assert.deepEqual(
          host.calls,
          ["pauseAll", "pauseAll"],
          "pausing the focus ends the run's tie too",
        );
        timer.resume();
        timer.reset();
        assert.deepEqual(
          host.calls,
          ["pauseAll", "pauseAll", "pauseAll"],
          "a reset ends it",
        );
        // The next engine move from idle is not a "focus ended".
        timer.start();
        assert.lengthOf(host.calls, 3);
      } finally {
        autopilot.dispose();
        timer.dispose();
      }
    });

    it("a running focus interval scrolls; breaks, a paused timer and idle pause", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const enabled = true;
      const host = recorderHost(() => enabled);
      const autopilot = createAutopilot({ timer, host });
      try {
        timer.start(); // focus, running
        assert.deepEqual(host.calls, ["start"]);
        timer.pause();
        // The always-on tie fires first (pauseAll), then the follow.
        assert.deepEqual(
          host.calls,
          ["start", "pauseAll", "pause"],
          "a paused timer pauses",
        );
        timer.resume();
        assert.deepEqual(host.calls, ["start", "pauseAll", "pause", "start"]);
        // Manual scroll pauses are the host's business — the autopilot
        // never re-resumes mid-interval on its own.
        clock.advance(30 * MIN); // the focus completes → a break (auto-start off)
        assert.equal(host.calls.at(-1), "pause", "a break pauses");
        timer.skip(); // → the next focus, paused (auto-start off)
        assert.equal(
          host.calls.at(-1),
          "pause",
          "a paused new focus does not scroll",
        );
        timer.resume();
        assert.equal(host.calls.at(-1), "start", "resuming the focus scrolls");
        timer.reset();
        assert.equal(host.calls.at(-1), "pause", "idle pauses");
      } finally {
        autopilot.dispose();
        timer.dispose();
      }
    });

    it("sync applies the current state; dispose drops the subscription", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      let enabled = false;
      const host = recorderHost(() => enabled);
      const autopilot = createAutopilot({ timer, host });
      try {
        timer.start();
        assert.isEmpty(host.calls);
        enabled = true; // the user flips the pref mid-focus
        autopilot.sync();
        assert.deepEqual(host.calls, ["start"], "turning it on follows now");
        enabled = false;
        autopilot.dispose();
        timer.pause();
        assert.lengthOf(host.calls, 1, "nothing after dispose");
      } finally {
        autopilot.dispose();
        timer.dispose();
      }
    });
  });

  describe("the follow / pause commands against the pill manager", function () {
    function harness(active: () => string | null): {
      ui: ReturnType<typeof createWindowScrollUI>;
      service: ScrollerService;
      contexts: Map<string, { container: Element; frame: Window }>;
      rects: Map<string, ReaderRect>;
      cleanup(): void;
    } {
      const contexts = new Map<string, { container: Element; frame: Window }>();
      const rects = new Map<string, ReaderRect>();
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
        cleanup: () => {
          ui.destroy();
          service.disposeAll();
          for (const pill of doc.querySelectorAll(".flow-pill")) {
            (pill as HTMLElement).remove();
          }
        },
      };
    }

    it("startActive opens the pill on the active reader and resumes a paused run; pauseActive pauses", function () {
      const h = harness(() => "tab-a");
      const scroller = scrollContainer(doc);
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        assert.isTrue(h.ui.startActive());
        assert.equal(h.ui.activePillTab(), "tab-a", "the pill opened");
        assert.equal(h.service.getStatus("tab-a"), "running");
        h.ui.pauseActive();
        assert.equal(h.service.getStatus("tab-a"), "paused");
        assert.isTrue(h.ui.startActive(), "resumes in place");
        assert.equal(h.service.getStatus("tab-a"), "running");
        // The pill's own status line reflects the pref.
        setPref("autopilot", true);
        h.ui.pauseActive();
        h.ui.startActive();
        assert.equal(
          doc.querySelector(".flow-pill-hint")?.textContent,
          "Autopilot · following the timer",
        );
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("the always-on tie: a standalone run ends with the focus interval and says so", function () {
      setPref("autopilot", false);
      const h = harness(() => "tab-a");
      const scroller = scrollContainer(doc);
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const autopilot = createAutopilot({
        timer,
        host: {
          isEnabled: () => false,
          startActive: () => h.ui.startActive(),
          pauseActive: () => h.ui.pauseActive(),
          pauseAll: () => h.ui.pauseAllRuns(),
        },
      });
      const hint = (): string =>
        doc.querySelector(".flow-pill-hint")?.textContent ?? "";
      try {
        // Standalone: no timer, the run is the user's alone.
        h.ui.toggleActive();
        assert.equal(h.service.getStatus("tab-a"), "running");
        timer.start(); // the user starts a focus interval mid-read
        assert.equal(
          h.service.getStatus("tab-a"),
          "running",
          "starting the timer leaves the run alone",
        );
        assert.equal(hint(), "");
        clock.advance(30 * MIN); // the focus completes → a break
        assert.equal(
          h.service.getStatus("tab-a"),
          "paused",
          "the run ends with the focus interval",
        );
        assert.match(hint(), /Paused with the focus timer/);
        // One key brings it back, on the user's own call.
        h.ui.toggleActive();
        assert.equal(h.service.getStatus("tab-a"), "running");
        assert.equal(hint(), "", "the note clears once the user resumes");
        // A run started during a break is standalone again until the
        // next focus interval ends.
        h.ui.toggleActive(); // pause
        h.ui.toggleActive(); // resume
        timer.skip(); // → the next focus, paused (auto-start off)
        timer.resume();
        assert.equal(h.service.getStatus("tab-a"), "running");
        timer.reset();
        assert.equal(
          h.service.getStatus("tab-a"),
          "paused",
          "resetting the timer ends the run",
        );
        assert.match(hint(), /Paused with the focus timer/);
      } finally {
        autopilot.dispose();
        timer.dispose();
        h.cleanup();
        scroller.remove();
      }
    });

    it("no reader selected — startActive stays quiet", function () {
      const h = harness(() => null);
      try {
        assert.isFalse(h.ui.startActive());
        assert.isNull(doc.querySelector(".flow-pill"));
        h.ui.pauseActive(); // never throws without a pill
      } finally {
        h.cleanup();
      }
    });
  });

  describe("#72 — the toggle never does nothing silently", function () {
    /** A harness with the #72 seams: the follow hook and the retry budget. */
    function harness72(
      active: () => string | null,
      seams: { follow?: () => void; retryMs?: number } = {},
    ): {
      ui: ReturnType<typeof createWindowScrollUI>;
      service: ScrollerService;
      contexts: Map<string, { container: Element; frame: Window }>;
      rects: Map<string, ReaderRect>;
      intervals: { set: number; cleared: number };
      cleanup(): void;
    } {
      const contexts = new Map<string, { container: Element; frame: Window }>();
      const rects = new Map<string, ReaderRect>();
      const service = new ScrollerService({
        resolveContext: (tabID) => contexts.get(tabID) ?? null,
        onEnded: () => {},
      });
      // The timer seam: the manager schedules its sync on the window,
      // so a proxy over the window counts what it starts and stops.
      const intervals = { set: 0, cleared: 0 };
      // Native accessors and methods must run on the real window, so
      // every other property is read and bound against the target.
      const counted = new Proxy(win, {
        get(target, property) {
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
        follow: seams.follow,
      });
      return {
        ui,
        service,
        contexts,
        rects,
        intervals,
        cleanup: () => {
          ui.destroy();
          service.disposeAll();
          for (const pill of doc.querySelectorAll(".flow-pill")) {
            (pill as HTMLElement).remove();
          }
        },
      };
    }

    it("follow-on-tab-select: the newly selected reader starts scrolling during a running focus interval", function () {
      let active: string | null = "tab-a";
      let enabled = true;
      let autopilot: ReturnType<typeof createAutopilot> | null = null;
      // The production wiring: the tab event re-syncs the autopilot.
      const h = harness72(() => active, {
        follow: () => autopilot?.sync(),
      });
      const a = scrollContainer(doc);
      const b = scrollContainer(doc);
      h.contexts.set("tab-a", { container: a.container, frame: win });
      h.contexts.set("tab-b", { container: b.container, frame: win });
      h.rects.set("tab-a", RECT);
      h.rects.set("tab-b", RECT);
      const timer = createEngine(new ManualClock());
      autopilot = createAutopilot({
        timer,
        host: {
          isEnabled: () => enabled,
          startActive: () => h.ui.startActive(),
          pauseActive: () => h.ui.pauseActive(),
          pauseAll: () => h.ui.pauseAllRuns(),
        },
      });
      try {
        timer.start();
        assert.equal(
          h.service.getStatus("tab-a"),
          "running",
          "the focus interval scrolls the active reader",
        );
        // The user selects another reader tab.
        active = "tab-b";
        h.ui.handleTabEvent("select", ["tab-b"]);
        assert.equal(
          h.service.getStatus("tab-a"),
          "paused",
          "the tab left behind stays paused",
        );
        assert.equal(
          h.service.getStatus("tab-b"),
          "running",
          "the newly selected reader follows at once — no engine event in between",
        );
        assert.equal(
          h.ui.activePillTab(),
          "tab-b",
          "and the pill moved with it",
        );
        // A library tab: no reader is active, nothing to scroll.
        active = null;
        h.ui.handleTabEvent("select", ["library"]);
        assert.isNull(h.ui.activePillTab());
        assert.equal(h.service.getStatus("tab-b"), "paused");
        // Back to a reader with the pref off: the select only pauses.
        enabled = false;
        active = "tab-a";
        h.ui.handleTabEvent("select", ["tab-a"]);
        // #67's tab is there (presence is not the autopilot's business)…
        assert.equal(h.ui.activePillTab(), "tab-a");
        // …but nothing follows without the pref: the run stays paused
        // on return — the shortcut resumes it.
        assert.equal(
          h.service.getStatus("tab-a"),
          "paused",
          "the run stays paused on return — the shortcut resumes it",
        );
      } finally {
        autopilot.dispose();
        timer.dispose();
        h.cleanup();
        a.remove();
        b.remove();
      }
    });

    it("the loading document: an unavailable pill retries the container for a bounded time and picks the run up", async function () {
      const h = harness72(() => "tab-a", { retryMs: 120 });
      const scroller = scrollContainer(doc);
      h.rects.set("tab-a", RECT); // the reader is on screen…
      try {
        assert.isTrue(h.ui.toggleActive()); // …but its container is not there yet
        assert.equal(
          doc.querySelector(".flow-pill")?.getAttribute("data-flow-pill-state"),
          "unavailable",
        );
        assert.equal(h.intervals.set, 1, "the bounded retry runs");
        // The document finishes loading.
        h.contexts.set("tab-a", { container: scroller.container, frame: win });
        await waitForCondition(
          () => h.service.getStatus("tab-a") === "running",
          1000,
        );
        assert.equal(
          doc.querySelector(".flow-pill")?.getAttribute("data-flow-pill-state"),
          "running",
          "the command that opened the pill completes itself",
        );
        assert.equal(
          h.intervals.set,
          2,
          "the run's own honesty sync took over",
        );
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("the retry is bounded: a reader that never gets a container stops polling", async function () {
      const h = harness72(() => "tab-a", { retryMs: 60 });
      h.rects.set("tab-a", RECT);
      try {
        assert.isTrue(h.ui.toggleActive());
        assert.equal(h.intervals.set, 1);
        await sleep(400); // well past the budget
        assert.equal(
          doc.querySelector(".flow-pill")?.getAttribute("data-flow-pill-state"),
          "unavailable",
        );
        assert.isAtLeast(
          h.intervals.cleared,
          1,
          "the retry timer stopped on its own — the idle pill polls nothing",
        );
        assert.equal(
          doc.querySelector(".flow-pill-hint")?.textContent,
          "Auto-scroll not available here",
        );
      } finally {
        h.cleanup();
      }
    });

    it("a load event re-follows the reader that finished loading", function () {
      let autopilot: ReturnType<typeof createAutopilot> | null = null;
      const h = harness72(() => "tab-a", {
        follow: () => autopilot?.sync(),
        // Long enough that the poll cannot be what picks the run up.
        retryMs: 60_000,
      });
      const scroller = scrollContainer(doc);
      h.rects.set("tab-a", RECT);
      const timer = createEngine(new ManualClock());
      autopilot = createAutopilot({
        timer,
        host: {
          isEnabled: () => true,
          startActive: () => h.ui.startActive(),
          pauseActive: () => h.ui.pauseActive(),
          pauseAll: () => h.ui.pauseAllRuns(),
        },
      });
      try {
        timer.start();
        assert.equal(
          h.service.getStatus("tab-a"),
          null,
          "no container yet — nothing to scroll",
        );
        assert.equal(
          doc.querySelector(".flow-pill")?.getAttribute("data-flow-pill-state"),
          "unavailable",
          "the follow says so instead of staying silent",
        );
        // Zotero's reader finishes loading: the container exists and
        // the tab notifier reports the load.
        h.contexts.set("tab-a", { container: scroller.container, frame: win });
        h.ui.handleTabEvent("load", ["tab-a"]);
        assert.equal(
          h.service.getStatus("tab-a"),
          "running",
          "the load event picks the run up at once",
        );
      } finally {
        autopilot.dispose();
        timer.dispose();
        h.cleanup();
        scroller.remove();
      }
    });

    it("the hints: not focusing, no reader, following — each outcome in words", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      let enabled = false;
      let reader = false;
      const host = recorderHost(() => enabled);
      host.startActive = () => {
        host.calls.push("start");
        return reader;
      };
      const autopilot = createAutopilot({ timer, host });
      try {
        assert.equal(autopilot.sync(), "disabled", "the pref decides first");
        enabled = true;
        assert.equal(
          autopilot.sync(),
          "not-focusing",
          "idle: autopilot starts with the next focus session",
        );
        timer.start();
        assert.equal(
          autopilot.sync(),
          "no-reader",
          "a library tab: nothing to scroll",
        );
        reader = true;
        assert.equal(autopilot.sync(), "following");
        timer.pause();
        assert.equal(
          autopilot.sync(),
          "not-focusing",
          "a paused focus does not scroll",
        );
        assert.isNull(autopilotHint("following"), "nothing to explain");
        assert.isNull(autopilotHint("disabled"));
        assert.deepEqual(autopilotHint("not-focusing"), {
          title: "Reading autopilot",
          body: "Autopilot starts with your next focus session",
        });
        assert.deepEqual(autopilotHint("no-reader"), {
          title: "Reading autopilot",
          body: "Open a document to auto-scroll",
        });
      } finally {
        autopilot.dispose();
        timer.dispose();
      }
    });
  });

  describe("the popover's autopilot toggle and the #51 keyboard fixes", function () {
    function openPopover(timer: PomodoroTimer): {
      panel: HTMLElement;
      done: () => void;
    } {
      const anchor = (
        doc as Document & { createXULElement?: (tag: string) => Element }
      ).createXULElement!.call(doc, "vbox");
      doc.documentElement!.appendChild(anchor);
      const popover = createTimerPopover({ win, timer, log: null });
      popover.open(anchor);
      const panel = doc.querySelector(".flow-popover") as HTMLElement;
      return {
        panel,
        done: () => {
          popover.destroy();
          anchor.remove();
        },
      };
    }

    function keydown(
      target: Element,
      key: string,
      extra: Record<string, unknown> = {},
    ): KeyboardEvent {
      const event = new win.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...extra,
      });
      target.dispatchEvent(event);
      return event;
    }

    it("the toggle flips the pref and its pressed state", function () {
      setPref("autopilot", false);
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(timer);
      try {
        const toggle = panel.querySelector(
          '[data-flow-action="autopilot-toggle"]',
        ) as HTMLButtonElement;
        assert.isOk(toggle, "the toggle renders in the footer");
        assert.equal(toggle.getAttribute("aria-pressed"), "false");
        toggle.click();
        assert.isTrue(getPref("autopilot"));
        assert.equal(toggle.getAttribute("aria-pressed"), "true");
        toggle.click();
        assert.isFalse(getPref("autopilot"));
        assert.equal(toggle.getAttribute("aria-pressed"), "false");
      } finally {
        done();
        timer.dispose();
      }
    });

    it("ArrowRight still skips with a control focused (#51); Shift+Tab from the root wraps to the last", function () {
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(timer);
      try {
        timer.start();
        const pause = panel.querySelector(
          '[data-flow-action="toggle"]',
        ) as HTMLButtonElement;
        pause.focus();
        const arrow = keydown(pause, "ArrowRight");
        assert.isTrue(arrow.defaultPrevented, "the skip key is handled");
        assert.equal(timer.getSnapshot().phase, "shortBreak");
        // The root holds focus on open — Shift+Tab from it must not escape.
        panel.focus();
        const focusables = [
          ...panel.querySelectorAll<HTMLElement>(
            "button:not([disabled]), input, [tabindex]:not([tabindex='-1'])",
          ),
        ].filter((el) => el.offsetParent !== null || el === panel);
        const last = focusables[focusables.length - 1]!;
        const shiftTab = keydown(panel, "Tab", { shiftKey: true });
        assert.isTrue(shiftTab.defaultPrevented, "the trap cancels the wrap");
        assert.equal(doc.activeElement, last, "focus wrapped to the last item");
      } finally {
        done();
        timer.dispose();
      }
    });
  });

  describe("the pane's Auto-scroll section (#46 item 2)", function () {
    let host: Element;

    before(function () {
      const getContents = (
        Zotero.File as unknown as {
          getContentsFromURL: (url: string) => string;
        }
      ).getContentsFromURL;
      const markup = getContents(
        `chrome://${config.addonRef}/content/preferences.xhtml`,
      );
      const moz = (
        win as unknown as {
          MozXULElement?: {
            parseXULToFragment: (str: string) => DocumentFragment;
          };
        }
      ).MozXULElement;
      assert.isOk(moz, "MozXULElement unavailable");
      host = (
        doc as Document & { createXULElement?: (tag: string) => Element }
      ).createXULElement!.call(doc, "vbox");
      doc.documentElement!.append(host);
      host.append(doc.importNode(moz!.parseXULToFragment(markup), true));
    });

    after(function () {
      host?.remove();
      setPref("scrollDefaultSpeed", 16);
      setPref("scrollPresets", "4,16,64");
    });

    it("binds the default speed, the three presets and the autopilot toggle", function () {
      onPrefsPaneLoad(win);
      const speed = host.querySelector(
        "[data-flow-scroll-default]",
      ) as unknown as HTMLInputElement;
      assert.isOk(speed, "the default-speed input");
      assert.equal(
        speed.value,
        "16",
        "the documented default (the Steady preset, #70)",
      );
      speed.value = "999";
      speed.dispatchEvent(new win.Event("change", { bubbles: true }));
      assert.equal(getPref("scrollDefaultSpeed"), 200, "clamped to 1–200");

      const presets = [
        ...host.querySelectorAll("[data-flow-preset]"),
      ] as HTMLInputElement[];
      assert.lengthOf(presets, 3);
      assert.deepEqual(
        presets.map((input) => input.value),
        ["4", "16", "64"],
        "Slow / Steady / Brisk (#70)",
      );
      presets[1]!.value = "6";
      presets[1]!.dispatchEvent(new win.Event("change", { bubbles: true }));
      assert.equal(getPref("scrollPresets"), "4,6,64");
      assert.equal(presets[1]!.value, "6", "the sibling re-reads");

      const autopilot = host.querySelector(
        '[data-flow-pref="autopilot"]',
      ) as unknown as { checked: boolean };
      assert.isOk(autopilot, "the autopilot checkbox");
      assert.isFalse(autopilot.checked);
    });
  });
});

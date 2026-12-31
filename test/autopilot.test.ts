import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import { createAutopilot, type AutopilotHost } from "../src/scroller/autopilot";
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

  afterEach(function () {
    setPref("autopilot", savedAutopilot);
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

    it("startActive opens the pill on the active reader and resumes a paused run; pauseActive pauses", function () {
      const h = harness(() => "tab-a");
      const scroller = scrollContainer();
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
      const scroller = scrollContainer();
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

import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import {
  DEFAULT_TIMER_CONFIG,
  PomodoroTimer,
  type TimerStatusChangeEvent,
} from "../src/core/timer";
import { getPref, setPref } from "../src/store/prefs";
import { dashOffset, formatCountdown } from "../src/ui/dom";
import { createTimerPopover, type TaskRowSink } from "../src/ui/popover";
import { BUTTON_ID, createTimerChip } from "../src/ui/toolbar";
import { WindowTitleCountdown } from "../src/ui/title-countdown";

/**
 * FR-2 acceptance suite (#6): the countdown chip, the timer popover,
 * the window-title countdown and the engine additions they rely on
 * (`statusChange`, `startPhase`). UI tests mount scratch DOM inside the
 * real main window and drive isolated engines through a ManualClock —
 * the production timer on Zotero.Flow.api.timer stays untouched.
 */

const MIN = 60_000;

function createEngine(
  clock: ManualClock,
  raw: Partial<typeof DEFAULT_TIMER_CONFIG> = {},
): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, ...raw },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

function createXULElement(doc: Document, name: string): Element {
  const factory = (
    doc as Document & {
      createXULElement?: (tag: string) => Element;
    }
  ).createXULElement;
  assert.isFunction(factory, "createXULElement unavailable");
  return factory!.call(doc, name);
}

/** A scratch container under the window document element. */
function createScratchHost(doc: Document): Element {
  const host = createXULElement(doc, "vbox");
  doc.documentElement!.appendChild(host);
  return host;
}

function keydown(
  win: Window,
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

function timeText(button: Element): string {
  return button.querySelector(".flow-chip-time")?.textContent ?? "";
}

describe("timer UI (FR-2 / #6)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
  });

  describe("engine groundwork — statusChange & startPhase", function () {
    it("announces pause and resume through statusChange", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const events: TimerStatusChangeEvent[] = [];
      timer.on("statusChange", (event) => {
        events.push(event);
      });
      timer.start();
      clock.advance(5000);
      assert.isEmpty(
        events,
        "start is announced via phaseChange, not statusChange",
      );
      timer.pause();
      timer.resume();
      assert.deepEqual(events, [
        { from: "running", to: "paused", phase: "focus" },
        { from: "paused", to: "running", phase: "focus" },
      ]);
      timer.dispose();
    });

    it("startPhase begins any interval from idle", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      assert.isTrue(timer.startPhase("longBreak"));
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "longBreak");
      assert.equal(snapshot.status, "running");
      assert.equal(snapshot.plannedMs, 15 * MIN);
      timer.dispose();
    });

    it("startPhase mid-interval switches like skip — no dot credit", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      timer.start();
      clock.advance(10 * MIN);
      assert.isTrue(timer.startPhase("longBreak"));
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "longBreak");
      assert.equal(snapshot.status, "running", "the switched-to interval runs");
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 0,
        current: false,
      });
      timer.dispose();
    });

    it("start remains a no-op while an interval is active", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      timer.startPhase("shortBreak");
      assert.isFalse(timer.start(), "start must not hijack a break");
      assert.equal(timer.getSnapshot().phase, "shortBreak");
      timer.dispose();
    });
  });

  describe("countdown formatting & ring math", function () {
    it("formats mm:ss below one hour and h:mm above it (chip rule)", function () {
      assert.equal(formatCountdown(0), "00:00");
      assert.equal(formatCountdown(1500_000), "25:00");
      assert.equal(formatCountdown(1499_000), "24:59");
      assert.equal(formatCountdown(3600_000), "1:00");
      assert.equal(formatCountdown(3873_000), "1:04"); // 1:04:33 → 1:04
    });

    it("maps progress onto the ring stroke dashoffset, clamped", function () {
      assert.equal(dashOffset(100, 0), 100);
      assert.closeTo(dashOffset(100, 0.25), 75, 1e-9);
      assert.equal(
        dashOffset(100, 2),
        0,
        "progress above 1 clamps to a full ring",
      );
      assert.equal(
        dashOffset(100, -1),
        100,
        "negative progress clamps to empty",
      );
    });
  });

  describe("countdown chip", function () {
    it("renders the idle state: coral dot + Flow", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      assert.isOk(chip, "chip controller");
      try {
        assert.equal(chip!.button.getAttribute("data-flow-state"), "idle");
        assert.equal(timeText(chip!.button), "Flow");
        assert.equal(
          (chip!.button.querySelector(".flow-chip-dot") as HTMLElement).style
            .display,
          "",
          "dot visible while idle",
        );
        assert.equal(
          (chip!.button.querySelector(".flow-chip-arc") as HTMLElement).style
            .display,
          "none",
          "arc hidden while idle",
        );
      } finally {
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("ticks live mm:ss with the micro arc while focusing", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      try {
        timer.start();
        clock.advance(1000);
        assert.equal(chip!.button.getAttribute("data-flow-state"), "focus");
        assert.equal(timeText(chip!.button), "24:59");
        assert.match(
          chip!.button.getAttribute("aria-label") ?? "",
          /24:59/,
          "aria-label carries the live remaining time",
        );
        const arc = chip!.button.querySelector(
          ".flow-chip-arc .flow-arc-progress",
        ) as Element;
        const circumference = Number(arc.getAttribute("stroke-dasharray"));
        const offset = Number(arc.getAttribute("stroke-dashoffset"));
        // 1 s into a 25 min interval: arc is ~1/1500 full.
        assert.closeTo(offset, circumference * (1 - 1 / 1500), 1);
      } finally {
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("drops to 50 % opacity instantly on pause (statusChange)", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      try {
        timer.start();
        clock.advance(2000);
        timer.pause();
        assert.equal(chip!.button.getAttribute("data-flow-paused"), "true");
        assert.match(chip!.button.getAttribute("tooltiptext") ?? "", /Paused/i);
        timer.resume();
        assert.isFalse(chip!.button.hasAttribute("data-flow-paused"));
      } finally {
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("switches accents across focus → short break → long break", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      try {
        timer.start();
        clock.advance(25 * MIN); // focus completes → short break auto-starts
        assert.equal(
          chip!.button.getAttribute("data-flow-state"),
          "shortBreak",
        );
        assert.equal(timeText(chip!.button), "05:00");
        assert.isTrue(timer.startPhase("longBreak"));
        assert.equal(chip!.button.getAttribute("data-flow-state"), "longBreak");
        assert.equal(timeText(chip!.button), "15:00");
      } finally {
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("two chips bound to one engine stay in sync (multi-window parity)", function () {
      const hostA = createScratchHost(doc);
      const hostB = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chipA = createTimerChip({ doc, timer, host: hostA });
      const chipB = createTimerChip({ doc, timer, host: hostB });
      try {
        timer.start();
        clock.advance(42_000);
        assert.equal(timeText(chipA!.button), "24:18");
        assert.equal(timeText(chipA!.button), timeText(chipB!.button));
        assert.equal(
          chipA!.button.getAttribute("data-flow-state"),
          chipB!.button.getAttribute("data-flow-state"),
        );
      } finally {
        chipA?.destroy();
        chipB?.destroy();
        timer.dispose();
        hostA.remove();
        hostB.remove();
      }
    });

    it("destroy unsubscribes — the engine no longer touches removed DOM", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      chip!.destroy();
      timer.start();
      clock.advance(5000);
      assert.isFalse(doc.documentElement!.contains(chip!.button));
      assert.equal(
        timeText(chip!.button),
        "Flow",
        "no late updates after destroy",
      );
      timer.dispose();
      host.remove();
    });
  });

  describe("timer popover", function () {
    it("opens as a dialog with ring, dots, switcher and controls", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        assert.isOk(panel, "panel is in the document");
        assert.equal(panel.getAttribute("role"), "dialog");
        assert.match(panel.getAttribute("aria-label") ?? "", /Ready to focus/i);
        // Idle preview: the configured focus duration, empty ring.
        assert.equal(
          panel.querySelector(".flow-countdown")?.textContent,
          "25:00",
        );
        const progress = panel.querySelector(".flow-ring-progress") as Element;
        assert.equal(
          Number(progress.getAttribute("stroke-dashoffset")),
          Number(progress.getAttribute("stroke-dasharray")),
          "idle ring shows no progress",
        );
        assert.lengthOf(panel.querySelectorAll(".flow-dot"), 4);
        assert.equal(panel.querySelectorAll(".flow-switcher-btn").length, 3);
        assert.isTrue(
          (
            panel.querySelector(
              '[data-flow-action="skip"]',
            ) as HTMLButtonElement
          ).disabled,
          "skip is disabled while idle",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("runs from the main button and tracks the ring per tick", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        (
          panel.querySelector('[data-flow-action="toggle"]') as HTMLElement
        ).click();
        assert.equal(timer.getSnapshot().status, "running");
        clock.advance(1000);
        assert.equal(
          panel.querySelector(".flow-countdown")?.textContent,
          "24:59",
        );
        const progress = panel.querySelector(".flow-ring-progress") as Element;
        const circumference = Number(progress.getAttribute("stroke-dasharray"));
        assert.closeTo(
          Number(progress.getAttribute("stroke-dashoffset")),
          circumference * (1 - 1 / 1500),
          1,
        );
        // One dot is current (pulsing outline), none filled yet.
        assert.lengthOf(
          panel.querySelectorAll('.flow-dot[data-flow-dot="current"]'),
          1,
        );
        assert.isEmpty(
          panel.querySelectorAll('.flow-dot[data-flow-dot="filled"]'),
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("Space pauses/resumes; ArrowRight skips; Esc closes", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        (
          panel.querySelector('[data-flow-action="toggle"]') as HTMLElement
        ).click();

        const space = keydown(win, panel, " ");
        assert.isTrue(space.defaultPrevented);
        assert.equal(timer.getSnapshot().status, "paused");
        assert.match(
          panel.querySelector(".flow-ring-sub")?.textContent ?? "",
          /paused/i,
        );

        keydown(win, panel, " ");
        assert.equal(timer.getSnapshot().status, "running");

        const arrow = keydown(win, panel, "ArrowRight");
        assert.isTrue(arrow.defaultPrevented);
        assert.equal(timer.getSnapshot().phase, "shortBreak");

        const esc = keydown(win, panel, "Escape");
        assert.isTrue(esc.defaultPrevented);
        assert.isFalse(popover.isOpen());
        assert.isNull(doc.querySelector(".flow-popover"));
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("typing in the task row takes Space; only the free text changes", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const input = panel.querySelector(
          ".flow-task-input",
        ) as HTMLInputElement;
        input.value = "reading papers";
        input.dispatchEvent(new win.Event("input", { bubbles: true }));
        const space = keydown(win, input, " ");
        assert.isFalse(
          space.defaultPrevented,
          "Space inside the input must not toggle the timer",
        );
        assert.equal(timer.getSnapshot().status, "running");
        // The label survives close/reopen (free-text task, P1 scope).
        popover.close();
        popover.open(chip!.button);
        const reopened = doc.querySelector(".flow-popover") as HTMLElement;
        assert.equal(
          (reopened.querySelector(".flow-task-input") as HTMLInputElement)
            .value,
          "reading papers",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("the task row feeds the session sink it is given", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const sink: TaskRowSink = {
        currentTask: "",
        currentLink: null,
        currentTags: [],
        linkItem: () => Promise.resolve(false),
        linkCollection: () => {},
        clearLink: () => {},
        setTags: () => {},
        suggestTags: () => Promise.resolve([]),
        markNextSessionBroken: () => {},
      };
      const popover = createTimerPopover({ win, timer, session: sink });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const input = panel.querySelector(
          ".flow-task-input",
        ) as HTMLInputElement;
        input.value = "writing the review";
        input.dispatchEvent(new win.Event("input", { bubbles: true }));
        assert.equal(sink.currentTask, "writing the review");
        // The remembered label re-sinks on reopen (fresh panel build).
        popover.close();
        popover.open(chip!.button);
        assert.equal(sink.currentTask, "writing the review");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("the interval switcher starts the chosen interval; Tab is trapped", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        (
          panel.querySelector('[data-flow-phase="longBreak"]') as HTMLElement
        ).click();
        assert.equal(timer.getSnapshot().phase, "longBreak");
        assert.equal(timer.getSnapshot().status, "running");
        assert.equal(
          (
            panel.querySelector(
              '[data-flow-phase="longBreak"]',
            ) as HTMLButtonElement
          ).getAttribute("aria-pressed"),
          "true",
        );

        // Focus trap: Tab on the last focusable wraps to the first.
        const focusables = [
          ...panel.querySelectorAll<HTMLElement>(
            "button:not([disabled]), input, [tabindex]:not([tabindex='-1'])",
          ),
        ];
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        last.focus();
        const tab = keydown(win, last, "Tab");
        assert.isTrue(tab.defaultPrevented, "the trap cancels the wrap-around");
        assert.equal(
          doc.activeElement,
          first,
          "focus wrapped to the first element",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("clicking outside closes the popover", function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        popover.open(chip!.button);
        assert.isTrue(popover.isOpen());
        doc.documentElement!.dispatchEvent(
          new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
        assert.isFalse(popover.isOpen());
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });

  describe("window-title countdown", function () {
    let originalPref: boolean;

    before(function () {
      originalPref = getPref("titleCountdown");
    });

    it("appends (mm:ss) only while the pref is on; strips it when idle", function () {
      setPref("titleCountdown", false);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const titleCountdown = new WindowTitleCountdown(win, timer);
      try {
        const baseTitle = doc.title;
        timer.start();
        clock.advance(1000);
        assert.equal(doc.title, baseTitle, "pref off → no suffix");

        setPref("titleCountdown", true);
        clock.advance(1000);
        assert.equal(
          doc.title,
          `${baseTitle} (24:58)`,
          "pref on → live suffix",
        );

        timer.reset();
        assert.equal(doc.title, baseTitle, "idle → suffix stripped");
      } finally {
        titleCountdown.destroy();
        timer.dispose();
        host.remove();
        setPref("titleCountdown", originalPref);
      }
    });

    it("destroy() removes the suffix", function () {
      setPref("titleCountdown", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const titleCountdown = new WindowTitleCountdown(win, timer);
      try {
        const baseTitle = doc.title;
        timer.start();
        clock.advance(1000);
        assert.equal(doc.title, `${baseTitle} (24:59)`);
        titleCountdown.destroy();
        assert.equal(doc.title, baseTitle);
      } finally {
        timer.dispose();
        setPref("titleCountdown", originalPref);
      }
    });
  });

  describe("startup wiring", function () {
    it("registers a live chip in every main window, with the stylesheet", function () {
      for (const mainWindow of Zotero.getMainWindows()) {
        const button = mainWindow.document.getElementById(BUTTON_ID);
        assert.isDefined(
          button,
          `countdown chip missing in window ${mainWindow.name || "<unnamed>"}`,
        );
        assert.include(
          ["idle", "focus", "shortBreak", "longBreak"],
          button?.getAttribute("data-flow-state"),
          "chip carries a flow state",
        );
        // Our PI sits among the document's leading processing
        // instructions (Zotero ships its own) — scan up to the root.
        let node = mainWindow.document.firstChild;
        let found = false;
        while (node && node !== mainWindow.document.documentElement) {
          if (
            node.nodeType === 7 &&
            (node.nodeValue ?? "").includes("zoteroflow/content/styles.css")
          ) {
            found = true;
            break;
          }
          node = node.nextSibling;
        }
        assert.isTrue(found, "design-system stylesheet is injected");
      }
    });

    it("the real chip opens and closes the real popover (Esc)", function () {
      const button = doc.getElementById(BUTTON_ID);
      assert.isDefined(button, "chip must exist");
      button!.dispatchEvent(new win.Event("command"));
      const panel = doc.querySelector(".flow-popover");
      assert.isOk(panel, "popover opened from the production chip");
      panel!.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      assert.isNull(
        doc.querySelector(".flow-popover"),
        "Esc closed the popover",
      );
    });
  });
});

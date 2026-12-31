import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import { getPref, isFocusLocked, setPref } from "../src/store/prefs";
import { SessionService } from "../src/store/session-service";
import {
  monthKeyOf,
  readMonthSessions,
  type SessionRecord,
} from "../src/store/session-store";
import { closeFlowToast } from "../src/ui/toast";
import { getString } from "../src/utils/locale";
import { SHORTCUT_KEYSET_ID } from "../src/ui/shortcut-helpers";
import { createWindowShortcuts } from "../src/ui/shortcuts";
import { COMMITMENT_HOLD_MS, createTimerPopover } from "../src/ui/popover";
import { createTimerChip } from "../src/ui/toolbar";

/**
 * FR-5 acceptance suite (#10): the commitment lock. The pure guard
 * (`isFocusLocked` — a paused focus stays locked, breaks and idle never
 * are, the pref gates everything), the popover under lock (skip
 * disabled, stop hidden, switcher disabled, pause still free, the hold
 * revealed), the 3-second emergency hold (start / cancel / complete —
 * the broken session logged honestly even below the one-minute floor,
 * with the quiet toast), the service's one-shot broken marker, the
 * chip's lock glyph, and the skip shortcut's guard.
 *
 * Engines are isolated ManualClock instances driving the real main
 * window's scratch DOM; session writes go to a throwaway directory; the
 * hold itself is a user-initiated window timer, so its tests use a
 * shortened holdMs and wait real milliseconds. Every pref mutation is
 * restored.
 */

const MIN = 60_000;
const TEST_DIR = PathUtils.join(
  PathUtils.profileDir,
  "zotero-flow-commitment-test",
);
/** Short enough to complete inside real-time waits, long enough to cancel. */
const TEST_HOLD_MS = 80;
/** Real-time wait comfortably past TEST_HOLD_MS (and its 20 ms cancel gap). */
const HOLD_SETTLE_MS = 250;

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

/** Dispatch a pointer event the way a real press/release would. */
function pointer(win: Window, target: Element, type: string): void {
  const ctor = (win as unknown as { PointerEvent?: typeof Event }).PointerEvent;
  const event = ctor
    ? new ctor(type, { bubbles: true, cancelable: true })
    : new win.Event(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
}

/**
 * Await the real-time hold timer (the popover's window setTimeout) and
 * any queued session write (the service's serialized tail).
 */
async function settle(ms = HOLD_SETTLE_MS): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** The current month's records in the test directory. */
async function monthRecords(): Promise<SessionRecord[]> {
  return readMonthSessions(monthKeyOf(new Date()), TEST_DIR);
}

describe("commitment mode (FR-5 / #10)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  let savedCommitment: boolean;
  let savedToast: boolean;

  before(async function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
    savedCommitment = getPref("commitmentMode");
    savedToast = getPref("toastNotifications");
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  afterEach(async function () {
    setPref("commitmentMode", false); // the documented default
    closeFlowToast(win);
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  after(async function () {
    setPref("commitmentMode", savedCommitment);
    setPref("toastNotifications", savedToast);
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  // ------------------------------------------------------------------
  // The pure lock guard
  // ------------------------------------------------------------------

  describe("isFocusLocked (the one definition)", function () {
    it("locks a running focus interval while the pref is on", function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      try {
        timer.start();
        assert.isTrue(isFocusLocked(timer), "running focus is locked");
      } finally {
        timer.dispose();
      }
    });

    it("keeps a paused focus interval locked — the interval still runs", function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      try {
        timer.start();
        clock.advance(10_000);
        timer.pause();
        assert.isTrue(
          isFocusLocked(timer),
          "pausing is allowed and does not defeat the commitment",
        );
      } finally {
        timer.dispose();
      }
    });

    it("never locks a break (Flow parity: commitment applies to focus)", function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      try {
        timer.startPhase("shortBreak");
        assert.isFalse(isFocusLocked(timer), "short break is skippable");
        timer.startPhase("longBreak");
        assert.isFalse(isFocusLocked(timer), "long break is skippable");
      } finally {
        timer.dispose();
      }
    });

    it("unlocks idle, even with the pref on", function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      try {
        assert.isFalse(isFocusLocked(timer), "no interval, no lock");
      } finally {
        timer.dispose();
      }
    });

    it("unlocks everything while the pref is off", function () {
      setPref("commitmentMode", false);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      try {
        timer.start();
        clock.advance(5000);
        assert.isFalse(isFocusLocked(timer), "pref off → never locked");
      } finally {
        timer.dispose();
      }
    });

    // The lock is engaged per focus interval (#71): both surfaces that
    // flip the pref — the pane's checkbox and the popover's toggle —
    // get the same rule.
    it("keeps an engaged lock until the interval ends when the pref goes off mid-interval (#71)", function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      try {
        timer.start();
        assert.isTrue(isFocusLocked(timer), "locked while the pref is on");
        setPref("commitmentMode", false);
        assert.isTrue(
          isFocusLocked(timer),
          "turning the pref off does not lift an engaged lock",
        );
        clock.advance(30_000);
        timer.pause();
        assert.isTrue(isFocusLocked(timer), "a paused focus stays locked too");
        timer.skip();
        assert.isFalse(isFocusLocked(timer), "the break is not locked");
        timer.startPhase("focus");
        assert.isFalse(
          isFocusLocked(timer),
          "the next focus interval starts unlocked (the pref is off)",
        );
      } finally {
        timer.dispose();
      }
    });

    it("locks a running focus interval at once when the pref goes on mid-interval (#71)", function () {
      setPref("commitmentMode", false);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      try {
        timer.start();
        assert.isFalse(isFocusLocked(timer), "unlocked while the pref is off");
        clock.advance(30_000);
        setPref("commitmentMode", true);
        assert.isTrue(
          isFocusLocked(timer),
          "switching on mid-interval locks that interval at once",
        );
        timer.reset();
        assert.isFalse(isFocusLocked(timer), "idle is unlocked");
        timer.start();
        assert.isTrue(isFocusLocked(timer), "the pref is still on");
      } finally {
        timer.dispose();
      }
    });

    it("a reset ends the sticky lock: the next interval follows the pref again (#71)", function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      try {
        timer.start();
        assert.isTrue(isFocusLocked(timer));
        setPref("commitmentMode", false);
        assert.isTrue(isFocusLocked(timer), "sticky until the interval ends");
        timer.reset();
        assert.isFalse(isFocusLocked(timer), "idle unlocks");
        timer.start();
        assert.isFalse(isFocusLocked(timer), "the next interval is unlocked");
      } finally {
        timer.dispose();
      }
    });
  });

  // ------------------------------------------------------------------
  // The popover under lock
  // ------------------------------------------------------------------

  describe("popover gating (skip / stop / switcher / hold)", function () {
    it("locks the popover while a focus interval runs: skip disabled, stop hidden, switcher disabled, hold revealed, pause free", function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        assert.equal(
          panel.getAttribute("data-flow-commitment"),
          "true",
          "the panel carries the lock for the CSS surfaces",
        );
        assert.isTrue(
          (
            panel.querySelector(
              '[data-flow-action="skip"]',
            ) as HTMLButtonElement
          ).disabled,
          "skip is disabled while locked",
        );
        const stop = panel.querySelector(
          '[data-flow-action="stop"]',
        ) as HTMLButtonElement;
        assert.isTrue(stop.disabled, "stop is disabled while locked");
        assert.equal(
          win.getComputedStyle(stop).getPropertyValue("display").trim(),
          "none",
          "stop is hidden (§2.2 item 5 — CSS display via the attribute)",
        );
        for (const button of panel.querySelectorAll<HTMLButtonElement>(
          ".flow-switcher-btn",
        )) {
          assert.isTrue(
            button.disabled,
            "switching intervals mid-focus is the same early exit",
          );
        }
        assert.isFalse(
          (
            panel.querySelector(
              '[data-flow-action="toggle"]',
            ) as HTMLButtonElement
          ).disabled,
          "pausing stays free",
        );
        const hold = panel.querySelector(
          '[data-flow-action="hold"]',
        ) as HTMLButtonElement;
        assert.isFalse(hold.disabled, "the hold is the one enabled exit");
        assert.equal(
          win.getComputedStyle(hold).getPropertyValue("display").trim(),
          "flex",
          "the emergency hold is visible while locked (a flex item's " +
            "inline-flex blockifies to flex in computed style)",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("switcher and control clicks are inert under lock (defense in depth)", function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        // Synthetic clicks still dispatch on disabled buttons — the
        // command handler must re-check the lock itself.
        panel
          .querySelector('[data-flow-phase="shortBreak"]')!
          .dispatchEvent(new win.Event("click", { bubbles: true }));
        panel
          .querySelector('[data-flow-action="skip"]')!
          .dispatchEvent(new win.Event("click", { bubbles: true }));
        panel
          .querySelector('[data-flow-action="stop"]')!
          .dispatchEvent(new win.Event("click", { bubbles: true }));
        assert.equal(timer.getSnapshot().phase, "focus");
        assert.equal(timer.getSnapshot().status, "running");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("keeps breaks skippable — no lock outside focus", function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        timer.startPhase("shortBreak");
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        assert.isFalse(panel.hasAttribute("data-flow-commitment"));
        assert.isFalse(
          (
            panel.querySelector(
              '[data-flow-action="skip"]',
            ) as HTMLButtonElement
          ).disabled,
          "breaks are always skippable",
        );
        assert.isFalse(
          (
            panel.querySelector(
              '[data-flow-action="stop"]',
            ) as HTMLButtonElement
          ).disabled,
        );
        assert.isTrue(
          (
            panel.querySelector(
              '[data-flow-action="hold"]',
            ) as HTMLButtonElement
          ).disabled,
          "no emergency exit outside a locked focus",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("locks nothing while the pref is off", function () {
      setPref("commitmentMode", false);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        assert.isFalse(panel.hasAttribute("data-flow-commitment"));
        assert.isFalse(
          (
            panel.querySelector(
              '[data-flow-action="skip"]',
            ) as HTMLButtonElement
          ).disabled,
        );
        assert.isFalse(
          (
            panel.querySelector(
              '[data-flow-action="stop"]',
            ) as HTMLButtonElement
          ).disabled,
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("ArrowRight is swallowed without skipping while locked", function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const event = keydown(win, panel, "ArrowRight");
        assert.isTrue(event.defaultPrevented, "the key is swallowed");
        assert.equal(
          timer.getSnapshot().phase,
          "focus",
          "the keyboard skip is inert while locked",
        );
        assert.equal(timer.getSnapshot().status, "running");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });

  // ------------------------------------------------------------------
  // The emergency hold
  // ------------------------------------------------------------------

  describe("the 3-second hold", function () {
    it("exports the documented 3000 ms duration", function () {
      assert.equal(COMMITMENT_HOLD_MS, 3000);
    });

    it("completes when held: ends the interval, logs it broken — even below the one-minute floor — and shows the quiet toast", async function () {
      setPref("commitmentMode", true);
      setPref("toastNotifications", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        session: service,
        holdMs: TEST_HOLD_MS,
      });
      try {
        timer.start();
        clock.advance(20_000); // 20 s — below the 60 s logging floor
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const hold = panel.querySelector(
          '[data-flow-action="hold"]',
        ) as HTMLButtonElement;
        pointer(win, hold, "pointerdown");
        assert.equal(hold.getAttribute("data-flow-hold"), "active");
        await settle();
        assert.equal(timer.getSnapshot().status, "idle", "the interval ended");
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1, "a deliberate exit always logs");
        assert.equal(records[0]?.type, "focus");
        assert.isFalse(records[0]?.completed);
        assert.isTrue(records[0]?.broken, "the honest exit marker");
        assert.isTrue(records[0]?.commitmentMode);
        assert.closeTo(records[0]?.actualMinutes ?? -1, 0.3, 0.05);
        const toast = doc.querySelector(".flow-toast") as HTMLElement | null;
        assert.isOk(toast, "the quiet toast acknowledges the exit");
        assert.match(
          toast?.querySelector(".flow-toast-title")?.textContent ?? "",
          /ended early/i,
        );
        closeFlowToast(win);
      } finally {
        popover.destroy();
        chip?.destroy();
        service.dispose();
        timer.dispose();
        host.remove();
      }
    });

    it("an early release cancels — nothing ends, nothing logs", async function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        session: service,
        holdMs: TEST_HOLD_MS,
      });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const hold = panel.querySelector(
          '[data-flow-action="hold"]',
        ) as HTMLButtonElement;
        pointer(win, hold, "pointerdown");
        await new Promise((resolve) => setTimeout(resolve, 20));
        pointer(win, hold, "pointerup");
        assert.isFalse(hold.hasAttribute("data-flow-hold"));
        await settle();
        assert.equal(timer.getSnapshot().status, "running");
        assert.equal(timer.getSnapshot().phase, "focus");
        await service.flush();
        assert.isEmpty(await monthRecords(), "no hold completed, no record");
        assert.isNull(doc.querySelector(".flow-toast"));
      } finally {
        popover.destroy();
        chip?.destroy();
        service.dispose();
        timer.dispose();
        host.remove();
      }
    });

    it("holding Space works the same as holding the pointer", async function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        session: service,
        holdMs: TEST_HOLD_MS,
      });
      try {
        timer.start();
        clock.advance(90_000);
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const hold = panel.querySelector(
          '[data-flow-action="hold"]',
        ) as HTMLButtonElement;
        const event = keydown(win, hold, " ");
        assert.isTrue(event.defaultPrevented, "no native click activation");
        await settle();
        assert.equal(timer.getSnapshot().status, "idle");
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1);
        assert.isTrue(records[0]?.broken);
        closeFlowToast(win);
      } finally {
        popover.destroy();
        chip?.destroy();
        service.dispose();
        timer.dispose();
        host.remove();
      }
    });

    it("closing the popover mid-hold cancels it", async function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        session: service,
        holdMs: TEST_HOLD_MS,
      });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const hold = panel.querySelector(
          '[data-flow-action="hold"]',
        ) as HTMLButtonElement;
        pointer(win, hold, "pointerdown");
        popover.close();
        await settle();
        assert.equal(
          timer.getSnapshot().status,
          "running",
          "closing is a release, not a held decision",
        );
        await service.flush();
        assert.isEmpty(await monthRecords());
      } finally {
        popover.destroy();
        chip?.destroy();
        service.dispose();
        timer.dispose();
        host.remove();
      }
    });

    it("the hold is inert while unlocked (pref off)", async function () {
      setPref("commitmentMode", false);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        holdMs: TEST_HOLD_MS,
      });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const hold = panel.querySelector(
          '[data-flow-action="hold"]',
        ) as HTMLButtonElement;
        pointer(win, hold, "pointerdown");
        await settle();
        assert.equal(timer.getSnapshot().status, "running");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });

  // ------------------------------------------------------------------
  // The service's broken marker (pure, no UI)
  // ------------------------------------------------------------------

  describe("markNextSessionBroken (the service)", function () {
    it("logs the marked interval unconditionally — below the 1-minute floor — as broken", async function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.start();
        clock.advance(20_000);
        service.markNextSessionBroken();
        timer.reset();
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1, "a deliberate exit always logs");
        assert.isTrue(records[0]?.broken);
        assert.isFalse(records[0]?.completed);
        assert.isTrue(records[0]?.commitmentMode);
        assert.closeTo(records[0]?.actualMinutes ?? -1, 0.3, 0.05);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("the marker is one-shot — later intervals log normally", async function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.start();
        clock.advance(2 * MIN);
        service.markNextSessionBroken();
        timer.skip(); // the break auto-starts; the marked focus logs broken
        clock.advance(5 * MIN); // the break completes → focus enters paused
        timer.resume();
        clock.advance(2 * MIN);
        timer.skip(); // an ordinary abandoned session — unmarked
        await service.flush();
        const records = (await monthRecords()).filter(
          (record) => record.type === "focus",
        );
        assert.lengthOf(records, 2);
        assert.isTrue(records[0]?.broken, "the marked exit");
        assert.isFalse(records[1]?.broken, "the marker never leaks");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("a break never carries the marker (defensive)", async function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.startPhase("shortBreak");
        clock.advance(2 * MIN);
        service.markNextSessionBroken();
        timer.reset();
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1);
        assert.isFalse(records[0]?.broken);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("an unmarked reset below the floor still logs nothing", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.start();
        clock.advance(20_000);
        timer.reset();
        await service.flush();
        assert.isEmpty(await monthRecords());
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  // ------------------------------------------------------------------
  // The chip's lock glyph
  // ------------------------------------------------------------------

  describe("the chip's lock glyph", function () {
    it("appends the lock while focus is locked; drops it on breaks and when unlocked", function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      try {
        timer.start();
        assert.equal(chip!.button.getAttribute("data-flow-commitment"), "true");
        assert.equal(
          win
            .getComputedStyle(chip!.button.querySelector(".flow-chip-lock")!)
            .getPropertyValue("display")
            .trim(),
          "flex",
          "the lock glyph is visible on the chip (a flex item's " +
            "inline-flex blockifies to flex in computed style)",
        );
        timer.startPhase("shortBreak");
        assert.isFalse(chip!.button.hasAttribute("data-flow-commitment"));
        setPref("commitmentMode", false);
        timer.startPhase("focus");
        assert.isFalse(chip!.button.hasAttribute("data-flow-commitment"));
      } finally {
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("follows a pref flip between engine events (#71) — a paused focus ticks nothing", function () {
      setPref("commitmentMode", false);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      try {
        timer.start();
        clock.advance(10_000);
        timer.pause();
        assert.isFalse(
          chip!.button.hasAttribute("data-flow-commitment"),
          "unlocked while the pref is off",
        );
        // What the popover's toggle (or the pane's checkbox) does.
        setPref("commitmentMode", true);
        assert.equal(
          chip!.button.getAttribute("data-flow-commitment"),
          "true",
          "the glyph appears the moment the lock engages",
        );
        setPref("commitmentMode", false);
        assert.equal(
          chip!.button.getAttribute("data-flow-commitment"),
          "true",
          "the engaged lock keeps the glyph until the interval ends",
        );
      } finally {
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });

  // -----------------------------------------------------------------
  // The popover header's commitment toggle (#71)
  // -----------------------------------------------------------------

  describe("the header's commitment toggle (#71)", function () {
    function toggleOf(panel: HTMLElement): HTMLButtonElement {
      return panel.querySelector(".flow-title-lock") as HTMLButtonElement;
    }

    it("is the header's one lock: a button beside the title, flipping pref, icon and label in one click while idle", function () {
      setPref("commitmentMode", false);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const header = panel.querySelector(".flow-popover-header")!;
        const title = header.querySelector(".flow-popover-title")!;
        const toggle = toggleOf(panel);
        assert.equal(
          header.querySelectorAll(".flow-title-lock").length,
          1,
          "one lock on the popover header",
        );
        assert.equal(title.nextElementSibling, toggle, "beside the title");
        assert.equal(
          panel.querySelectorAll(".flow-title-lock").length,
          1,
          "not two",
        );
        assert.equal(
          toggle.getAttribute("data-flow-action"),
          "commitment",
          "the glyph is the switch",
        );
        assert.equal(toggle.getAttribute("aria-pressed"), "false");
        assert.isNotNull(
          toggle.querySelector(".flow-icon-lockOpen"),
          "open lock while commitment mode is off",
        );
        assert.isNull(toggle.querySelector(".flow-icon-lock"));
        assert.equal(
          toggle.getAttribute("aria-label"),
          getString("commitment-toggle-off"),
          "the label names the state — never the icon alone",
        );
        assert.equal(toggle.title, getString("commitment-toggle-off"));

        toggle.dispatchEvent(new win.Event("click", { bubbles: true }));
        assert.isTrue(getPref("commitmentMode"), "the pref flipped");
        assert.equal(toggle.getAttribute("aria-pressed"), "true");
        assert.isNotNull(
          toggle.querySelector(".flow-icon-lock"),
          "closed lock while commitment mode is on",
        );
        assert.isNull(toggle.querySelector(".flow-icon-lockOpen"));
        assert.equal(
          toggle.getAttribute("aria-label"),
          getString("commitment-toggle-on"),
        );
        assert.equal(toggle.title, getString("commitment-toggle-on"));
        assert.isFalse(
          panel.hasAttribute("data-flow-commitment"),
          "idle is never locked, whatever the pref",
        );

        toggle.dispatchEvent(new win.Event("click", { bubbles: true }));
        assert.isFalse(
          getPref("commitmentMode"),
          "the second click flips back",
        );
        assert.equal(toggle.getAttribute("aria-pressed"), "false");
        assert.isNotNull(toggle.querySelector(".flow-icon-lockOpen"));
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("while a focus interval is locked: switching off shows the open lock, but skip and stop stay locked until the interval ends", function () {
      setPref("commitmentMode", true);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        timer.start();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const toggle = toggleOf(panel);
        const skip = panel.querySelector(
          '[data-flow-action="skip"]',
        ) as HTMLButtonElement;
        const stop = panel.querySelector(
          '[data-flow-action="stop"]',
        ) as HTMLButtonElement;
        assert.equal(toggle.getAttribute("aria-pressed"), "true");
        assert.isTrue(skip.disabled);

        toggle.dispatchEvent(new win.Event("click", { bubbles: true }));
        assert.isFalse(getPref("commitmentMode"), "the pref is off now");
        assert.equal(
          toggle.getAttribute("aria-pressed"),
          "false",
          "the toggle mirrors the pref",
        );
        assert.isNotNull(
          toggle.querySelector(".flow-icon-lockOpen"),
          "the open lock says commitment mode is off",
        );
        assert.equal(
          panel.getAttribute("data-flow-commitment"),
          "true",
          "the engaged lock stays on the panel",
        );
        assert.isTrue(skip.disabled, "skip stays locked");
        assert.isTrue(
          stop.disabled,
          "stop stays locked (and hidden — the CSS rule the panel attribute drives is covered above)",
        );
        assert.equal(
          chip!.button.getAttribute("data-flow-commitment"),
          "true",
          "the chip keeps its closed-lock indicator",
        );
        assert.equal(timer.getSnapshot().phase, "focus");
        assert.equal(timer.getSnapshot().status, "running");

        // The interval ends on its own terms; the next one follows the pref.
        timer.skip();
        assert.isFalse(panel.hasAttribute("data-flow-commitment"));
        assert.isFalse(chip!.button.hasAttribute("data-flow-commitment"));
        timer.startPhase("focus");
        assert.isFalse(panel.hasAttribute("data-flow-commitment"));
        assert.isFalse(skip.disabled, "the next interval is unlocked");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("switching on during an unlocked focus interval locks it at once", function () {
      setPref("commitmentMode", false);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        timer.start();
        clock.advance(15_000);
        timer.pause();
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const toggle = toggleOf(panel);
        const skip = panel.querySelector(
          '[data-flow-action="skip"]',
        ) as HTMLButtonElement;
        assert.isFalse(skip.disabled, "unlocked while the pref is off");
        assert.isFalse(chip!.button.hasAttribute("data-flow-commitment"));

        toggle.dispatchEvent(new win.Event("click", { bubbles: true }));
        assert.isTrue(getPref("commitmentMode"));
        assert.equal(toggle.getAttribute("aria-pressed"), "true");
        assert.isNotNull(toggle.querySelector(".flow-icon-lock"));
        assert.equal(panel.getAttribute("data-flow-commitment"), "true");
        assert.isTrue(skip.disabled, "the running interval is locked at once");
        assert.equal(
          chip!.button.getAttribute("data-flow-commitment"),
          "true",
          "and the chip says so — no engine event in between",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("follows the pref when it flips elsewhere (the pane's checkbox, a restore) while the popover is open", function () {
      setPref("commitmentMode", false);
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const toggle = toggleOf(panel);
        // No engine event: the pref changes under the popover.
        setPref("commitmentMode", true);
        assert.equal(
          toggle.getAttribute("aria-pressed"),
          "true",
          "the toggle re-renders on the pref change",
        );
        assert.isNotNull(toggle.querySelector(".flow-icon-lock"));
        setPref("commitmentMode", false);
        assert.equal(toggle.getAttribute("aria-pressed"), "false");
        assert.isNotNull(toggle.querySelector(".flow-icon-lockOpen"));
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });

  // ------------------------------------------------------------------
  // The skip shortcut
  // ------------------------------------------------------------------

  describe("the skip shortcut guard", function () {
    it("skip is inert while locked; start/pause stays free", function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const keysetId = `${SHORTCUT_KEYSET_ID}-commitment-test`;
      const shortcuts = createWindowShortcuts({
        win,
        timer,
        onPopover: () => {},
        keysetId,
      });
      assert.isNotNull(shortcuts);
      const command = (pref: string): void => {
        doc
          .getElementById(`${keysetId}-${pref}`)!
          .dispatchEvent(new win.Event("command"));
      };
      try {
        timer.start();
        command("shortcutSkip");
        assert.equal(
          timer.getSnapshot().phase,
          "focus",
          "the skip shortcut cannot end a locked focus",
        );
        command("shortcutStartPause");
        assert.equal(timer.getSnapshot().status, "paused", "pause stays free");
        command("shortcutStartPause");
        assert.equal(timer.getSnapshot().status, "running");
      } finally {
        shortcuts!.destroy();
        timer.dispose();
      }
    });

    it("skip fires once the interval is a break", function () {
      setPref("commitmentMode", true);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const keysetId = `${SHORTCUT_KEYSET_ID}-commitment-test`;
      const shortcuts = createWindowShortcuts({
        win,
        timer,
        onPopover: () => {},
        keysetId,
      });
      const command = (pref: string): void => {
        doc
          .getElementById(`${keysetId}-${pref}`)!
          .dispatchEvent(new win.Event("command"));
      };
      try {
        timer.startPhase("shortBreak");
        command("shortcutSkip");
        assert.equal(
          timer.getSnapshot().phase,
          "focus",
          "breaks are always skippable, pref or no pref",
        );
      } finally {
        shortcuts!.destroy();
        timer.dispose();
      }
    });
  });
});

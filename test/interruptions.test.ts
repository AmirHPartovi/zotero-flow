import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import {
  INTERRUPTION_GRACE_MS,
  InterruptionTracker,
} from "../src/store/interruptions";
import {
  registerFocusWatch,
  unregisterFocusWatch,
  type FocusWatchTarget,
} from "../src/store/focus-watch";
import { SessionService } from "../src/store/session-service";
import {
  monthKeyOf,
  readMonthSessions,
  type SessionRecord,
} from "../src/store/session-store";

/**
 * Interruption tracking acceptance (FR-8 / #13 item 3): while a focus
 * interval runs, time away from Zotero accumulates into the record's
 * `interruptionsMinutes`. The pure tracker is driven with explicit
 * timestamps; the service wiring rides ManualClock engines and a
 * scripted engagement sampler (production samples
 * `Services.focus.activeWindow`, which headless CI cannot control);
 * the window forwarders run against the real main window.
 */

const MIN = 60_000;
const TEST_DIR = PathUtils.join(
  PathUtils.profileDir,
  "zotero-flow-interruption-test",
);

function createEngine(
  clock: ManualClock,
  raw: Partial<typeof DEFAULT_TIMER_CONFIG> = {},
): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, ...raw },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

/** Advance whole minutes of virtual time. */
function run(clock: ManualClock, minutes: number): void {
  clock.advance(minutes * MIN);
}

/** The current month's records in the test directory. */
async function monthRecords(): Promise<SessionRecord[]> {
  return readMonthSessions(monthKeyOf(new Date()), TEST_DIR);
}

async function cleanTestDir(): Promise<void> {
  await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
}

describe("interruption tracking (FR-8 / #13 item 3)", function () {
  describe("the pure tracker", function () {
    it("counts no away time when nothing happens", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      assert.equal(tracker.getAwayMs(25 * MIN), 0);
      assert.isFalse(tracker.isAway());
      assert.equal(tracker.stop(25 * MIN), 0);
    });

    it("counts a blur → focus span once it outlasts the grace period", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      tracker.noteWindowBlur(10_000);
      tracker.noteWindowFocus(10_000 + 4 * MIN);
      assert.equal(tracker.stop(30 * MIN), 4 * MIN);
    });

    it("discards blurs inside the grace period (in-app churn)", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      tracker.noteWindowBlur(0);
      // A second window blurring right after the first must not push
      // the moment later — the first blur of the streak is the moment.
      tracker.noteWindowBlur(1_500);
      tracker.noteWindowFocus(2_500);
      assert.equal(tracker.stop(25 * MIN), 0);
    });

    it("counts a blur that is still pending when the interval ends", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      tracker.noteWindowBlur(1_000);
      // The user never came back before the focus interval completed.
      assert.equal(
        tracker.stop(241_000),
        240_000,
        "the away span closes at stop()",
      );
    });

    it("opens away retroactively at the last engaged sample", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      tracker.noteEngagementSample(10_000, true);
      tracker.noteEngagementSample(11_000, false);
      tracker.noteEngagementSample(12_000, false);
      assert.isFalse(tracker.isAway(), "the grace period has not elapsed yet");
      tracker.noteEngagementSample(13_000, false);
      assert.isTrue(tracker.isAway());
      assert.equal(tracker.getAwayMs(13_000), 3_000);
      tracker.noteEngagementSample(70_000, true);
      assert.equal(
        tracker.stop(80_000),
        60_000,
        "away opened at 10 s (the last engaged moment), closed at 70 s",
      );
    });

    it("lets engaged samples retire a stale window blur (reader iframe)", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      // Focus moves into the reader iframe: the chrome window blurs…
      tracker.noteWindowBlur(1_000);
      // …but the 1 Hz sample says a Zotero window is still active.
      tracker.noteEngagementSample(2_000, true);
      tracker.noteEngagementSample(3_000, true);
      assert.equal(tracker.stop(25 * MIN), 0);
    });

    it("sharpens the away start to a window blur between two samples", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      tracker.noteEngagementSample(60_000, true);
      tracker.noteWindowBlur(60_500);
      tracker.noteEngagementSample(61_500, false); // inside grace — wait
      tracker.noteEngagementSample(62_500, false); // still inside
      tracker.noteEngagementSample(63_500, false); // 3 s from the blur
      tracker.noteEngagementSample(70_000, true);
      assert.equal(
        tracker.stop(80_000),
        9_500,
        "away [60.5 s, 70 s] — the blur moment, not the sample moment",
      );
    });

    it("freezes the accounting through a pause", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      tracker.noteWindowBlur(0);
      tracker.noteEngagementSample(3_000, false);
      tracker.freeze(10_000);
      // Signals while frozen are ignored entirely.
      tracker.noteWindowBlur(50_000);
      tracker.noteEngagementSample(60_000, false);
      tracker.unfreeze(70_000);
      tracker.noteEngagementSample(71_000, true);
      assert.equal(tracker.stop(100_000), 10_000);
    });

    it("start() resets the counters between intervals", function () {
      const tracker = new InterruptionTracker();
      tracker.start(0);
      tracker.noteWindowBlur(0);
      tracker.noteWindowFocus(4 * MIN);
      assert.equal(tracker.stop(25 * MIN), 4 * MIN);
      tracker.start(30 * MIN);
      assert.equal(tracker.stop(55 * MIN), 0);
    });

    it("honors a custom grace period", function () {
      const tracker = new InterruptionTracker({ graceMs: 0 });
      tracker.start(0);
      tracker.noteWindowBlur(0);
      tracker.noteWindowFocus(2_000);
      assert.equal(tracker.stop(60_000), 2_000);
      assert.equal(INTERRUPTION_GRACE_MS, 3000, "default grace documented");
    });
  });

  describe("the session service wiring", function () {
    beforeEach(async function () {
      await cleanTestDir();
    });

    afterEach(async function () {
      await cleanTestDir();
    });

    it("the FR-8 acceptance: four minutes in the browser record ~4 interruptionsMinutes", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      let engaged = true;
      const service = new SessionService({
        dir: TEST_DIR,
        now: () => clock.now(),
        sampleEngaged: () => engaged,
      }).attach(timer);
      try {
        timer.start();
        run(clock, 10); // ten engaged minutes
        engaged = false; // switch to the browser
        run(clock, 4); // four minutes away
        engaged = true; // back to Zotero
        run(clock, 11); // the focus interval completes at 25 min
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1, "only the focus interval was left");
        assert.isTrue(records[0].completed);
        assert.equal(records[0].actualMinutes, 25);
        assert.closeTo(
          records[0].interruptionsMinutes,
          4,
          0.1,
          "~4 minutes of interruptions",
        );
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("a focus interval without switches records zero interruptions", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({
        dir: TEST_DIR,
        now: () => clock.now(),
        sampleEngaged: () => true,
      }).attach(timer);
      try {
        timer.start();
        run(clock, 25); // focus completes; the break auto-starts
        run(clock, 5); // the break completes too
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 2);
        assert.equal(records[0].type, "focus");
        assert.equal(records[0].interruptionsMinutes, 0);
        assert.equal(records[1].type, "shortBreak");
        assert.equal(records[1].interruptionsMinutes, 0, "never tracked");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("paused time is not interruption time", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      let engaged = true;
      const service = new SessionService({
        dir: TEST_DIR,
        now: () => clock.now(),
        sampleEngaged: () => engaged,
      }).attach(timer);
      try {
        timer.start();
        run(clock, 6); // engaged
        engaged = false;
        run(clock, 2); // two minutes away
        timer.pause(); // freeze: away closes at 8 min
        engaged = true;
        run(clock, 10); // paused — no ticks, no samples, wall time moves
        timer.resume(); // re-open engaged at 18 min
        run(clock, 17); // completes the 25 min of engine time
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1);
        assert.equal(records[0].actualMinutes, 25, "pause excluded");
        assert.equal(
          records[0].interruptionsMinutes,
          2,
          "only the two pre-pause away minutes count",
        );
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("window events alone keep the accounting when no samples exist", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({
        dir: TEST_DIR,
        now: () => clock.now(),
        sampleEngaged: () => undefined, // no Services in this world
      }).attach(timer);
      try {
        timer.start();
        run(clock, 5);
        service.noteWindowBlur(); // virtual now: 5 min
        run(clock, 4);
        service.noteWindowFocus(); // virtual now: 9 min
        run(clock, 16); // the focus interval completes at 25 min
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1);
        assert.equal(records[0].interruptionsMinutes, 4);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  describe("the window forwarders (focus-watch)", function () {
    before(function () {
      assert.isAtLeast(Zotero.getMainWindows().length, 1);
    });

    // The production plugin already watches every main window
    // (hooks.ts registers at startup), so tests swap their own target
    // in and restore the production forwarder afterwards.
    function swapWatch(
      win: _ZoteroTypes.MainWindow,
      target: FocusWatchTarget,
    ): void {
      unregisterFocusWatch(win);
      registerFocusWatch(win, target);
    }

    function restoreWatch(win: _ZoteroTypes.MainWindow): void {
      unregisterFocusWatch(win);
      registerFocusWatch(win);
    }

    it("forwards capture-phase blur/focus from the real main window", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({
        dir: TEST_DIR,
        now: () => clock.now(),
        sampleEngaged: () => undefined,
      }).attach(timer);
      const win = Zotero.getMainWindows()[0];
      swapWatch(win, service);
      try {
        timer.start();
        run(clock, 3);
        win.dispatchEvent(new win.Event("blur"));
        run(clock, 4);
        win.dispatchEvent(new win.Event("focus"));
        run(clock, 18); // the focus interval completes at 25 min
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1);
        assert.equal(
          records[0].interruptionsMinutes,
          4,
          "the synthetic blur→focus span was counted",
        );
      } finally {
        restoreWatch(win);
        service.dispose();
        timer.dispose();
        await cleanTestDir();
      }
    });

    it("re-registration is a no-op and unregister stops the forwarding", function () {
      const win = Zotero.getMainWindows()[0];
      const seen: string[] = [];
      const first: FocusWatchTarget = {
        noteWindowBlur: () => seen.push("blur"),
        noteWindowFocus: () => seen.push("focus"),
      };
      const second: FocusWatchTarget = {
        noteWindowBlur: () => seen.push("late"),
        noteWindowFocus: () => seen.push("late"),
      };
      swapWatch(win, first);
      try {
        registerFocusWatch(win, second); // ignored — win already watched
        win.dispatchEvent(new win.Event("blur"));
        unregisterFocusWatch(win);
        win.dispatchEvent(new win.Event("focus"));
        assert.deepEqual(seen, ["blur"]);
      } finally {
        restoreWatch(win);
      }
    });
  });
});

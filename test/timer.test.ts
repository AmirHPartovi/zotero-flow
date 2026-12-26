import { assert } from "chai";
import { config } from "../package.json";
import { ManualClock } from "../src/core/clock";
import {
  DEFAULT_TIMER_CONFIG,
  PomodoroTimer,
  clampTimerConfig,
  type PersistedTimerState,
  type TimerCompleteEvent,
  type TimerConfig,
  type TimerPhaseChangeEvent,
} from "../src/core/timer";
import { loadTimerState, saveTimerState } from "../src/store/timer-state";

/**
 * FR-1 acceptance suite — the pomodoro state machine, driven by a
 * ManualClock so every transition is deterministic. Runs inside a live
 * Zotero (`npm test`); the last block also verifies the production
 * wiring (Zotero.Flow.api.timer) and the profile-file persistence.
 */
const MIN = 60_000;

type PersistRecorder = (state: PersistedTimerState | null) => void;

function createTimer(
  clock: ManualClock,
  rawConfig: Partial<TimerConfig> = {},
  onPersist?: PersistRecorder,
): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, ...rawConfig },
    // persistIntervalMs: 0 — no throttled tick checkpoints in these
    // tests; the throttle has its own dedicated test below.
    { clock, onPersist, persistIntervalMs: 0 },
  );
}

/** Advance whole minutes of virtual time. */
function run(clock: ManualClock, minutes: number): void {
  clock.advance(minutes * MIN);
}

describe("timer engine (FR-1 / #5)", function () {
  describe("timer engine — phase transitions (FR-1)", function () {
    it("starts a focus interval with the configured defaults", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      assert.isTrue(timer.start());
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.status, "running");
      assert.equal(snapshot.phase, "focus");
      assert.equal(snapshot.plannedMs, 25 * MIN);
      assert.equal(snapshot.remainingMs, 25 * MIN);
      assert.equal(snapshot.elapsedMs, 0);
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 0,
        current: true,
      });
    });

    it("emits one tick per second while running", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      let ticks = 0;
      timer.on("tick", () => {
        ticks += 1;
      });
      timer.start();
      clock.advance(3000);
      assert.equal(ticks, 3);
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.elapsedMs, 3000);
      assert.equal(snapshot.remainingMs, 25 * MIN - 3000);
    });

    it("pause freezes the interval; resume continues from the same instant", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      let ticks = 0;
      timer.on("tick", () => {
        ticks += 1;
      });
      timer.start();
      clock.advance(5000);
      assert.equal(ticks, 5);

      assert.isTrue(timer.pause());
      clock.advance(10 * MIN);
      assert.equal(ticks, 5, "ticks must stop while paused");
      assert.equal(timer.getSnapshot().remainingMs, 25 * MIN - 5000);
      assert.equal(timer.getSnapshot().status, "paused");
      assert.isFalse(timer.pause(), "pause is a no-op when already paused");

      assert.isTrue(timer.resume());
      assert.isFalse(timer.resume(), "resume is a no-op when already running");
      clock.advance(1000);
      assert.equal(ticks, 6);
      assert.equal(timer.getSnapshot().remainingMs, 25 * MIN - 6000);
    });

    it("ignores controls that do not apply to the current status", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      assert.isFalse(timer.skip(), "skip is a no-op while idle");
      assert.isFalse(timer.reset(), "reset is a no-op while idle");
      assert.isFalse(timer.pause(), "pause is a no-op while idle");
      assert.isFalse(timer.resume(), "resume is a no-op while idle");
      assert.isTrue(timer.start());
      assert.isFalse(timer.start(), "start is a no-op when not idle");
    });
  });

  describe("timer engine — cycle math & auto-start (FR-1)", function () {
    it("completes focus → the short break auto-starts and fills a dot", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      const completions: TimerCompleteEvent[] = [];
      timer.on("complete", (event) => {
        completions.push(event);
      });
      timer.start();
      run(clock, 25);
      assert.deepEqual(
        completions.map((c) => [c.phase, c.focusSessionsInCycle]),
        [["focus", 1]],
      );
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "shortBreak");
      assert.equal(
        snapshot.status,
        "running",
        "autoStartBreaks defaults to on",
      );
      assert.equal(snapshot.plannedMs, 5 * MIN);
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 1,
        current: false,
      });
    });

    it("auto-starts focus after a break when autoStartFocus is on", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock, { autoStartFocus: true });
      timer.start();
      run(clock, 25);
      run(clock, 5);
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "focus");
      assert.equal(snapshot.status, "running", "autoStartFocus was enabled");
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 1,
        current: true,
      });
    });

    it("advances 4 focus sessions to the long break, then a fresh cycle", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      const changes: TimerPhaseChangeEvent[] = [];
      const completions: TimerCompleteEvent[] = [];
      timer.on("phaseChange", (event) => {
        changes.push(event);
      });
      timer.on("complete", (event) => {
        completions.push(event);
      });

      timer.start();
      const breaks = ["shortBreak", "shortBreak", "shortBreak", "longBreak"];
      for (let i = 0; i < 4; i += 1) {
        run(clock, 25); // focus i + 1 completes
        assert.equal(timer.getSnapshot().phase, breaks[i]);
        if (i < 3) {
          run(clock, 5); // short break completes → focus waits paused
          assert.equal(timer.getSnapshot().phase, "focus");
          assert.equal(timer.getSnapshot().status, "paused");
          assert.isTrue(timer.resume());
        }
      }

      // Long break: every dot of the cycle is filled.
      assert.equal(timer.getSnapshot().phase, "longBreak");
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 4,
        current: false,
      });

      run(clock, 15); // long break completes → fresh cycle
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "focus");
      assert.equal(snapshot.status, "paused", "autoStartFocus defaults to off");
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 0,
        current: true,
      });

      assert.deepEqual(
        changes.map((c) => [c.from, c.to, c.reason]),
        [
          [null, "focus", "started"],
          ["focus", "shortBreak", "completed"],
          ["shortBreak", "focus", "completed"],
          ["focus", "shortBreak", "completed"],
          ["shortBreak", "focus", "completed"],
          ["focus", "shortBreak", "completed"],
          ["shortBreak", "focus", "completed"],
          ["focus", "longBreak", "completed"],
          ["longBreak", "focus", "completed"],
        ],
      );
      assert.deepEqual(
        completions.map((c) => [c.phase, c.focusSessionsInCycle]),
        [
          ["focus", 1],
          ["shortBreak", 1],
          ["focus", 2],
          ["shortBreak", 2],
          ["focus", 3],
          ["shortBreak", 3],
          ["focus", 4],
          ["longBreak", 4],
        ],
      );
    });
  });

  describe("timer engine — skip (FR-1)", function () {
    it("skip during focus moves to a break without dot credit", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      const completions: TimerCompleteEvent[] = [];
      timer.on("complete", (event) => {
        completions.push(event);
      });
      timer.start();
      run(clock, 10);
      assert.isTrue(timer.skip());
      assert.deepEqual(completions, [], "skipping never completes an interval");

      let snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "shortBreak");
      assert.equal(
        snapshot.status,
        "running",
        "autoStartBreaks defaults to on",
      );
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 0,
        current: false,
      });

      run(clock, 5); // the break completes
      snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "focus");
      assert.equal(snapshot.status, "paused");
      assert.deepEqual(
        timer.getSessionDots(),
        {
          total: 4,
          filled: 0,
          current: true,
        },
        "a skipped focus session earns no dot",
      );
      assert.deepEqual(
        completions.map((c) => c.phase),
        ["shortBreak"],
      );
    });

    it("skip during a break jumps to the next focus (paused by default)", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      const changes: TimerPhaseChangeEvent[] = [];
      timer.on("phaseChange", (event) => {
        changes.push(event);
      });
      timer.start();
      run(clock, 25); // focus completes → short break running
      assert.isTrue(timer.skip());
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "focus");
      assert.equal(snapshot.status, "paused", "autoStartFocus defaults to off");
      assert.deepEqual(changes.at(-1), {
        from: "shortBreak",
        to: "focus",
        reason: "skipped",
        autoStarted: false,
        fromElapsedMs: 0,
        fromPlannedMs: 5 * MIN,
      });
    });

    it("reports the elapsed time of the interval being left (session logging)", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      const changes: TimerPhaseChangeEvent[] = [];
      timer.on("phaseChange", (event) => {
        changes.push(event);
      });

      // Skip mid-focus after 10 minutes → 10 min of engine time reported.
      timer.start();
      run(clock, 10);
      assert.isTrue(timer.skip());
      let last = changes[changes.length - 1] as TimerPhaseChangeEvent;
      assert.equal(last.from, "focus");
      assert.equal(last.reason, "skipped");
      assert.equal(last.fromPlannedMs, 25 * MIN);
      assert.equal(last.fromElapsedMs, 10 * MIN);

      // A completed interval reports exactly its plan.
      run(clock, 5);
      last = changes[changes.length - 1] as TimerPhaseChangeEvent;
      assert.equal(last.from, "shortBreak");
      assert.equal(last.reason, "completed");
      assert.equal(last.fromPlannedMs, 5 * MIN);
      assert.equal(last.fromElapsedMs, 5 * MIN);

      // Reset mid-focus reports the partial elapsed time.
      assert.isTrue(timer.resume(), "focus waits paused after the break");
      run(clock, 7);
      assert.isTrue(timer.reset());
      last = changes[changes.length - 1] as TimerPhaseChangeEvent;
      assert.equal(last.from, "focus");
      assert.equal(last.reason, "reset");
      assert.equal(last.fromElapsedMs, 7 * MIN);

      // Starting fresh from idle carries no leaving interval.
      assert.isTrue(timer.start());
      last = changes[changes.length - 1] as TimerPhaseChangeEvent;
      assert.equal(last.from, null);
      assert.isUndefined(last.fromElapsedMs);
      assert.isUndefined(last.fromPlannedMs);
    });

    it("skipping the long break starts a fresh cycle", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      timer.start();
      for (let i = 0; i < 3; i += 1) {
        run(clock, 25);
        run(clock, 5);
        timer.resume();
      }
      run(clock, 25); // 4th focus → long break
      assert.equal(timer.getSnapshot().phase, "longBreak");
      assert.isTrue(timer.skip());
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.phase, "focus");
      assert.equal(snapshot.status, "paused");
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 0,
        current: true,
      });
    });
  });

  describe("timer engine — reset & config ranges (FR-1)", function () {
    it("reset clears the interval and the cycle", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      const changes: TimerPhaseChangeEvent[] = [];
      timer.on("phaseChange", (event) => {
        changes.push(event);
      });
      timer.start();
      run(clock, 25); // → short break
      assert.isTrue(timer.reset());
      const snapshot = timer.getSnapshot();
      assert.equal(snapshot.status, "idle");
      assert.equal(snapshot.phase, null);
      assert.equal(snapshot.remainingMs, 0);
      assert.deepEqual(timer.getSessionDots(), {
        total: 4,
        filled: 0,
        current: false,
      });
      assert.deepEqual(changes.at(-1), {
        from: "shortBreak",
        to: null,
        reason: "reset",
        autoStarted: false,
        fromElapsedMs: 0,
        fromPlannedMs: 5 * MIN,
      });
      assert.isTrue(timer.start(), "a fresh cycle can start again");
    });

    it("clamps out-of-range preferences to the documented limits", function () {
      assert.deepEqual(
        clampTimerConfig({
          focusMinutes: 999,
          shortBreakMinutes: 0,
          longBreakMinutes: -5,
          cycleLength: 1,
        }),
        {
          ...DEFAULT_TIMER_CONFIG,
          focusMinutes: 180,
          shortBreakMinutes: 1,
          longBreakMinutes: 1,
          cycleLength: 2,
        },
      );
    });

    it("falls back to the defaults for missing or invalid values", function () {
      assert.deepEqual(clampTimerConfig({}), DEFAULT_TIMER_CONFIG);
      assert.deepEqual(
        clampTimerConfig({ focusMinutes: Number.NaN, cycleLength: Number.NaN }),
        DEFAULT_TIMER_CONFIG,
      );
    });
  });

  describe("timer engine — persistence (FR-1)", function () {
    it("serializes mid-focus with phase, remaining and cycle position", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      timer.start();
      run(clock, 15);
      const state = timer.serialize();
      assert.isNotNull(state);
      assert.equal(state!.schemaVersion, 1);
      assert.equal(state!.phase, "focus");
      assert.equal(state!.status, "running");
      assert.equal(state!.plannedMs, 25 * MIN);
      assert.equal(state!.remainingMs, 10 * MIN);
      assert.equal(state!.focusSessionsInCycle, 0);
      assert.equal(state!.longBreakReached, false);
    });

    it("restores the frozen remaining time and runs on", function () {
      const clockA = new ManualClock();
      const engineA = createTimer(clockA);
      engineA.start();
      run(clockA, 15); // 10 minutes left
      const state = engineA.serialize();

      const clockB = new ManualClock();
      const engineB = createTimer(clockB);
      const changes: TimerPhaseChangeEvent[] = [];
      engineB.on("phaseChange", (event) => {
        changes.push(event);
      });
      assert.isTrue(engineB.restore(state!, { autoResume: true }));
      let snapshot = engineB.getSnapshot();
      assert.equal(snapshot.status, "running");
      assert.equal(snapshot.phase, "focus");
      assert.equal(snapshot.remainingMs, 10 * MIN);
      assert.deepEqual(
        changes.map((c) => [c.to, c.reason, c.autoStarted]),
        [["focus", "restored", true]],
      );

      run(clockB, 9);
      assert.equal(engineB.getSnapshot().phase, "focus");
      run(clockB, 1);
      snapshot = engineB.getSnapshot();
      assert.equal(snapshot.phase, "shortBreak"); // completed exactly on time
      assert.equal(snapshot.status, "running");
    });

    it("restore with autoResume=false pauses a running state", function () {
      const clockA = new ManualClock();
      const engineA = createTimer(clockA);
      engineA.start();
      run(clockA, 15);
      const state = engineA.serialize();

      const engineB = createTimer(new ManualClock());
      assert.isTrue(engineB.restore(state!, { autoResume: false }));
      const snapshot = engineB.getSnapshot();
      assert.equal(snapshot.status, "paused");
      assert.equal(snapshot.remainingMs, 10 * MIN);
      assert.isTrue(engineB.resume(), "the user can resume manually");
    });

    it("rejects invalid persisted states", function () {
      const timer = createTimer(new ManualClock());
      assert.isFalse(
        timer.restore({ schemaVersion: 2 } as unknown as PersistedTimerState),
      );
      assert.isFalse(
        timer.restore({
          schemaVersion: 1,
          phase: "nap",
          status: "running",
          remainingMs: 1000,
          plannedMs: 5000,
          focusSessionsInCycle: 0,
          longBreakReached: false,
          savedAt: 0,
        } as unknown as PersistedTimerState),
      );
      assert.equal(timer.getSnapshot().status, "idle");
    });

    it("checkpoints through onPersist on every transition", function () {
      const clock = new ManualClock();
      const persisted: (PersistedTimerState | null)[] = [];
      const timer = createTimer(clock, {}, (state) => {
        persisted.push(state);
      });
      timer.start();
      assert.lengthOf(persisted, 1);
      assert.equal(persisted[0]!.phase, "focus");
      timer.pause();
      assert.lengthOf(persisted, 2);
      assert.equal(persisted[1]!.status, "paused");
      timer.reset();
      assert.lengthOf(persisted, 3);
      assert.isNull(persisted[2], "reset clears the persisted state");
    });

    it("throttles checkpoints during ticks", function () {
      const clock = new ManualClock();
      const persisted: (PersistedTimerState | null)[] = [];
      const timer = new PomodoroTimer(DEFAULT_TIMER_CONFIG, {
        clock,
        onPersist: (state) => {
          persisted.push(state);
        },
        persistIntervalMs: 5000,
      });
      timer.start(); // initial checkpoint at t = 0
      clock.advance(20_000);
      // Checkpoints at t = 5, 10, 15, 20 s + the initial one.
      assert.lengthOf(persisted, 5);
      assert.equal(persisted[4]!.remainingMs, 25 * MIN - 20_000);
    });

    it("dispose stops all timers and leaks nothing", function () {
      const clock = new ManualClock();
      const timer = createTimer(clock);
      let ticks = 0;
      timer.on("tick", () => {
        ticks += 1;
      });
      timer.start();
      clock.advance(3000);
      assert.equal(ticks, 3);
      timer.dispose();
      assert.equal(clock.pendingCount, 0, "no pending timers after dispose");
      clock.advance(10 * MIN);
      assert.equal(ticks, 3, "nothing fires after dispose");
      assert.isFalse(timer.start(), "a disposed engine refuses control");
    });
  });

  describe("timer state file (FR-1)", function () {
    it("round-trips a checkpoint through [profile]/zotero-flow/timer-state.json", async function () {
      const state: PersistedTimerState = {
        schemaVersion: 1,
        savedAt: Date.now(),
        phase: "focus",
        status: "running",
        remainingMs: 10 * MIN,
        plannedMs: 25 * MIN,
        focusSessionsInCycle: 3,
        longBreakReached: false,
      };
      await saveTimerState(state);
      assert.deepEqual(await loadTimerState(), state);
      await saveTimerState(null);
      assert.isNull(await loadTimerState());
    });
  });

  describe("timer service wiring (#5)", function () {
    it("exposes the engine as Zotero.Flow.api.timer after startup", function () {
      const flow = (
        Zotero as unknown as Record<string, { api?: { timer?: PomodoroTimer } }>
      )[config.addonInstance];
      const timer = flow?.api?.timer;
      assert.isDefined(timer, "Zotero.Flow.api.timer is not defined");
      for (const method of [
        "start",
        "pause",
        "resume",
        "skip",
        "reset",
        "reconfigure",
        "getSnapshot",
        "getSessionDots",
        "serialize",
      ] as const) {
        assert.isFunction(timer?.[method], `timer.${method} is missing`);
      }
      const snapshot = timer!.getSnapshot();
      assert.include(["idle", "running", "paused"], snapshot.status);
      // dots is a plain SessionDots state object, not an array.
      assert.isNumber(snapshot.dots.total);
      assert.isNumber(snapshot.dots.filled);
      assert.isBoolean(snapshot.dots.current);
    });
  });
});

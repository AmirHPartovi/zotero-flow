import { type Clock, SystemClock } from "./clock";
import { EventEmitter } from "./events";

/**
 * Pure pomodoro state machine (FR-1, docs/ARCHITECTURE.md §3).
 *
 * No DOM, no Zotero APIs, no direct timers — the engine is driven by an
 * injectable `Clock` and announces changes through typed events. UI layers
 * only subscribe; they never own timing logic. Durations and cycle
 * behavior come in as plain config (clamped to the documented FR-1
 * ranges), so the same class runs in production and in the test suite.
 *
 * Persistence contract: the engine does not know *where* state is stored.
 * It reports checkpoints through `onPersist` — on every phase transition
 * and at most every `persistIntervalMs` of run time — because Zotero's
 * bootstrap skips plugin `onShutdown` on APP_SHUTDOWN (see
 * addon/bootstrap.js): a checkpointed file is the only thing that
 * survives both a normal quit and a hard kill.
 */

/** Pomodoro interval types (FR-1). */
export type TimerPhase = "focus" | "shortBreak" | "longBreak";

/** `idle` = no interval; `paused` = an interval frozen mid-run. */
export type TimerStatus = "idle" | "running" | "paused";

/** Documented preference ranges (FEATURES.md FR-1). */
export const TIMER_LIMITS = {
  focusMinutes: { min: 1, max: 180 },
  shortBreakMinutes: { min: 1, max: 30 },
  longBreakMinutes: { min: 1, max: 60 },
  cycleLength: { min: 2, max: 8 },
} as const;

/** Flow-parity defaults (FEATURES.md FR-1 / docs/ARCHITECTURE.md §4). */
export const DEFAULT_TIMER_CONFIG: TimerConfig = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  cycleLength: 4,
  autoStartBreaks: true,
  autoStartFocus: false,
};

export interface TimerConfig {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  cycleLength: number;
  autoStartBreaks: boolean;
  autoStartFocus: boolean;
}

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed =
    typeof value === "number" && Number.isFinite(value)
      ? Math.round(value)
      : fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** Clamp (partial) preferences to the documented FR-1 ranges. */
export function clampTimerConfig(raw: Partial<TimerConfig>): TimerConfig {
  return {
    focusMinutes: clampInt(
      raw.focusMinutes,
      DEFAULT_TIMER_CONFIG.focusMinutes,
      TIMER_LIMITS.focusMinutes.min,
      TIMER_LIMITS.focusMinutes.max,
    ),
    shortBreakMinutes: clampInt(
      raw.shortBreakMinutes,
      DEFAULT_TIMER_CONFIG.shortBreakMinutes,
      TIMER_LIMITS.shortBreakMinutes.min,
      TIMER_LIMITS.shortBreakMinutes.max,
    ),
    longBreakMinutes: clampInt(
      raw.longBreakMinutes,
      DEFAULT_TIMER_CONFIG.longBreakMinutes,
      TIMER_LIMITS.longBreakMinutes.min,
      TIMER_LIMITS.longBreakMinutes.max,
    ),
    cycleLength: clampInt(
      raw.cycleLength,
      DEFAULT_TIMER_CONFIG.cycleLength,
      TIMER_LIMITS.cycleLength.min,
      TIMER_LIMITS.cycleLength.max,
    ),
    autoStartBreaks:
      raw.autoStartBreaks ?? DEFAULT_TIMER_CONFIG.autoStartBreaks,
    autoStartFocus: raw.autoStartFocus ?? DEFAULT_TIMER_CONFIG.autoStartFocus,
  };
}

export interface TimerTickEvent {
  phase: TimerPhase;
  status: TimerStatus;
  remainingMs: number;
  elapsedMs: number;
  plannedMs: number;
}

export interface TimerPhaseChangeEvent {
  from: TimerPhase | null;
  to: TimerPhase | null;
  reason: "started" | "completed" | "skipped" | "restored" | "reset";
  /** Whether the new interval began running on its own (auto-start). */
  autoStarted: boolean;
  /**
   * Engine run time of the interval being left (pause excluded), when one
   * is being left. Session logging (FR-1) reads this — it is the honest
   * "actually spent" figure, unlike wall-clock time which keeps running
   * while the engine is paused.
   */
  fromElapsedMs?: number;
  /** Planned duration of the interval being left, when one is being left. */
  fromPlannedMs?: number;
}

export interface TimerCompleteEvent {
  /** The interval that just ran to its end. */
  phase: TimerPhase;
  plannedMs: number;
  /** Completed focus sessions in the current cycle, including this one. */
  focusSessionsInCycle: number;
}

/**
 * Pause/resume announcements (FR-2): `tick` events stop while paused,
 * so the engine needs a dedicated signal for the two transitions the
 * UI could otherwise not observe until the next tick.
 */
export interface TimerStatusChangeEvent {
  from: TimerStatus;
  to: TimerStatus;
  phase: TimerPhase | null;
}

/** Flow's signature cycle indicator (FR-1). */
export interface SessionDots {
  /** Number of dots — the cycle length. */
  total: number;
  /** Filled dots — focus sessions completed in the current cycle. */
  filled: number;
  /** True while a focus interval is the current interval (it pulses). */
  current: boolean;
}

export interface TimerSnapshot {
  status: TimerStatus;
  phase: TimerPhase | null;
  remainingMs: number;
  elapsedMs: number;
  plannedMs: number;
  dots: SessionDots;
}

export interface TimerEvents {
  tick: TimerTickEvent;
  phaseChange: TimerPhaseChangeEvent;
  complete: TimerCompleteEvent;
  statusChange: TimerStatusChangeEvent;
}

/** Checkpoint written to [profile]/zotero-flow/timer-state.json. */
export interface PersistedTimerState {
  schemaVersion: 1;
  /** Epoch ms at save time (informational; the timer freezes on quit). */
  savedAt: number;
  phase: TimerPhase;
  status: "running" | "paused";
  remainingMs: number;
  plannedMs: number;
  /** Cycle position: completed focus sessions since the last long break. */
  focusSessionsInCycle: number;
  /** The cycle's long break was reached; reset the counter on next focus. */
  longBreakReached: boolean;
}

export interface PomodoroTimerOptions {
  clock?: Clock;
  /**
   * Persistence hook — `null` means "back to idle, clear the state".
   * Called on every phase transition and at most every
   * `persistIntervalMs` of run time. `persistIntervalMs: 0` disables the
   * throttled checkpoints (transitions still persist).
   */
  onPersist?: (state: PersistedTimerState | null) => void;
  /** Checkpoint cadence (default: every tick, FR-1's kill-test safety). */
  persistIntervalMs?: number;
  /** Tick cadence — 1 s, matching the per-second chip (FR-2). */
  tickIntervalMs?: number;
}

const TICK_MS = 1000;

function isTimerPhase(value: unknown): value is TimerPhase {
  return value === "focus" || value === "shortBreak" || value === "longBreak";
}

export class PomodoroTimer extends EventEmitter<TimerEvents> {
  private config: TimerConfig;
  private readonly clock: Clock;
  private readonly onPersistHook: (state: PersistedTimerState | null) => void;
  private readonly persistEveryMs: number;
  private readonly tickMs: number;

  private status: TimerStatus = "idle";
  private phase: TimerPhase | null = null;
  private plannedMs = 0;
  /** Run time accumulated before the current running stretch. */
  private accumulatedMs = 0;
  private runStartedAt = 0;
  private focusSessionsInCycle = 0;
  private longBreakReached = false;
  private tickHandle: number | null = null;
  private lastPersistAt = 0;
  private disposed = false;

  constructor(
    rawConfig: Partial<TimerConfig> = {},
    options: PomodoroTimerOptions = {},
  ) {
    super();
    this.config = clampTimerConfig(rawConfig);
    this.clock = options.clock ?? new SystemClock();
    this.onPersistHook = options.onPersist ?? (() => {});
    this.persistEveryMs = options.persistIntervalMs ?? TICK_MS;
    this.tickMs = options.tickIntervalMs ?? TICK_MS;
  }

  // ------------------------------------------------------------------
  // Controls (FR-1: start / pause / resume / skip / reset)
  // ------------------------------------------------------------------

  /** Start a focus interval from idle. No-op unless idle. */
  start(): boolean {
    if (this.disposed || this.status !== "idle") {
      return false;
    }
    this.enterPhase("focus", "started", true);
    return true;
  }

  /**
   * Begin the given interval directly — the popover's interval
   * switcher (FR-2). From idle it starts that interval; while an
   * interval is active it switches immediately, behaving exactly like
   * `skip` (no credit for the interval being left). The switched-to
   * interval always begins running: the user pressed a button labeled
   * with the interval they want, right now.
   */
  startPhase(phase: TimerPhase): boolean {
    if (this.disposed) {
      return false;
    }
    if (this.status === "idle") {
      this.enterPhase(phase, "started", true);
      return true;
    }
    const leaving = this.captureLeaving();
    this.enterPhase(phase, "skipped", true, leaving);
    return true;
  }

  /** Freeze the current interval. No-op unless running. */
  pause(): boolean {
    if (this.disposed || this.status !== "running") {
      return false;
    }
    const from = this.status;
    this.accumulatedMs += this.clock.now() - this.runStartedAt;
    this.status = "paused";
    this.cancelTick();
    this.emitEvent("statusChange", {
      from,
      to: "paused",
      phase: this.phase,
    });
    this.persist();
    return true;
  }

  /** Continue a paused interval. No-op unless paused. */
  resume(): boolean {
    if (this.disposed || this.status !== "paused") {
      return false;
    }
    const from = this.status;
    this.status = "running";
    this.runStartedAt = this.clock.now();
    this.scheduleTick();
    this.emitEvent("statusChange", {
      from,
      to: "running",
      phase: this.phase,
    });
    this.persist();
    return true;
  }

  /**
   * Jump to the next interval without credit:
   * - during focus   → the earned break (long when the cycle is full)
   * - during a break → the next focus interval
   * Skipping never fills a session dot — only completed focus sessions
   * do (FR-1). Commitment mode (FR-5) will gate this at the service/UI
   * layer when it lands in Phase 2.
   */
  skip(): boolean {
    if (this.disposed || this.status === "idle") {
      return false;
    }
    const leaving = this.captureLeaving();
    const next: TimerPhase =
      this.phase === "focus" ? this.nextBreakPhase() : "focus";
    const autoStart =
      next === "focus"
        ? this.config.autoStartFocus
        : this.config.autoStartBreaks;
    this.enterPhase(next, "skipped", autoStart, leaving);
    return true;
  }

  /** Abandon the interval and clear the cycle ("reset cycle", FR-1). */
  reset(): boolean {
    if (this.disposed || this.status === "idle") {
      return false;
    }
    const from = this.phase;
    const leaving = this.captureLeaving();
    this.cancelTick();
    this.status = "idle";
    this.phase = null;
    this.plannedMs = 0;
    this.accumulatedMs = 0;
    this.focusSessionsInCycle = 0;
    this.longBreakReached = false;
    this.emitEvent("phaseChange", {
      from,
      to: null,
      reason: "reset",
      autoStarted: false,
      ...(leaving
        ? { fromElapsedMs: leaving.elapsedMs, fromPlannedMs: leaving.plannedMs }
        : {}),
    });
    this.onPersistHook(null);
    return true;
  }

  /** Stop all timers, drop listeners, checkpoint the final state. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.cancelTick();
    if (this.status === "idle") {
      this.onPersistHook(null);
    } else {
      this.persist();
    }
    this.disposed = true;
    this.removeAllListeners();
  }

  /**
   * Apply new preferences. New durations take effect from the NEXT
   * interval; the running one keeps its plan (changing the length under
   * a running timer would be surprising, and breaks skip/complete math).
   */
  reconfigure(raw: Partial<TimerConfig>): void {
    this.config = clampTimerConfig({ ...this.config, ...raw });
  }

  // ------------------------------------------------------------------
  // State
  // ------------------------------------------------------------------

  getSnapshot(): TimerSnapshot {
    const elapsed = this.elapsedMs();
    const idle = this.status === "idle";
    return {
      status: this.status,
      phase: this.phase,
      remainingMs: idle ? 0 : Math.max(0, this.plannedMs - elapsed),
      elapsedMs: idle ? 0 : elapsed,
      plannedMs: this.plannedMs,
      dots: this.getSessionDots(),
    };
  }

  /** The clamped, effective config (read-only copy for UI previews). */
  getConfig(): TimerConfig {
    return { ...this.config };
  }

  /**
   * Session-dot state for the UI (N dots = cycle length; FR-1).
   * Dots reflect *completed* focus sessions only (UI-UX-DESIGN §2.3
   * "completed = filled") — entering the long break directly (via the
   * interval switcher or `skip`) never fills dots on its own.
   */
  getSessionDots(): SessionDots {
    return {
      total: this.config.cycleLength,
      filled: Math.min(this.focusSessionsInCycle, this.config.cycleLength),
      current: this.phase === "focus",
    };
  }

  /** Checkpoint for [profile]/zotero-flow/timer-state.json. */
  serialize(): PersistedTimerState | null {
    if (this.status === "idle" || this.phase === null) {
      return null;
    }
    const snapshot = this.getSnapshot();
    return {
      schemaVersion: 1,
      savedAt: this.clock.now(),
      phase: this.phase,
      status: this.status === "running" ? "running" : "paused",
      remainingMs: snapshot.remainingMs,
      plannedMs: this.plannedMs,
      focusSessionsInCycle: this.focusSessionsInCycle,
      longBreakReached: this.longBreakReached,
    };
  }

  /**
   * Restore a persisted interval. The remaining time is frozen at save
   * time — Zotero being closed does not consume it (FR-1 persistence).
   * `autoResume: false` maps a saved "running" state to paused (the
   * "pause on quit" preference).
   */
  restore(
    state: PersistedTimerState,
    options: { autoResume?: boolean } = {},
  ): boolean {
    if (this.disposed || this.status !== "idle") {
      return false;
    }
    if (
      !state ||
      state.schemaVersion !== 1 ||
      !isTimerPhase(state.phase) ||
      !state.plannedMs
    ) {
      return false;
    }
    const planned = Math.max(1, state.plannedMs);
    // A phase that ended inside the final tick window is clamped to one
    // tick, so it completes on restore instead of hanging at 0:00.
    const remaining = Math.min(
      planned,
      Math.max(this.tickMs, state.remainingMs),
    );
    this.phase = state.phase;
    this.plannedMs = planned;
    this.accumulatedMs = planned - remaining;
    this.focusSessionsInCycle = clampInt(
      state.focusSessionsInCycle,
      0,
      0,
      this.config.cycleLength,
    );
    this.longBreakReached = Boolean(state.longBreakReached);
    const resumeRunning =
      options.autoResume !== false && state.status === "running";
    this.status = resumeRunning ? "running" : "paused";
    this.runStartedAt = this.clock.now();
    if (this.status === "running") {
      this.scheduleTick();
    }
    this.emitEvent("phaseChange", {
      from: null,
      to: this.phase,
      reason: "restored",
      autoStarted: resumeRunning,
    });
    this.persist();
    return true;
  }

  // ------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------

  private elapsedMs(): number {
    if (this.status !== "running") {
      return this.accumulatedMs;
    }
    return this.accumulatedMs + (this.clock.now() - this.runStartedAt);
  }

  private phaseDurationMs(phase: TimerPhase): number {
    switch (phase) {
      case "focus":
        return this.config.focusMinutes * 60_000;
      case "shortBreak":
        return this.config.shortBreakMinutes * 60_000;
      case "longBreak":
        return this.config.longBreakMinutes * 60_000;
    }
  }

  private nextBreakPhase(): TimerPhase {
    return this.focusSessionsInCycle >= this.config.cycleLength
      ? "longBreak"
      : "shortBreak";
  }

  private enterPhase(
    phase: TimerPhase,
    reason: TimerPhaseChangeEvent["reason"],
    autoStarted: boolean,
    leaving?: { elapsedMs: number; plannedMs: number },
  ): void {
    const from = this.phase;
    // A focus interval after the long break starts a fresh cycle.
    if (phase === "focus" && this.longBreakReached) {
      this.focusSessionsInCycle = 0;
      this.longBreakReached = false;
    }
    if (phase === "longBreak") {
      this.longBreakReached = true;
    }
    this.phase = phase;
    this.plannedMs = this.phaseDurationMs(phase);
    this.accumulatedMs = 0;
    this.runStartedAt = this.clock.now();
    this.status = autoStarted ? "running" : "paused";
    if (this.status === "running") {
      this.scheduleTick();
    } else {
      this.cancelTick();
    }
    this.emitEvent("phaseChange", {
      from,
      to: phase,
      reason,
      autoStarted,
      ...(leaving
        ? { fromElapsedMs: leaving.elapsedMs, fromPlannedMs: leaving.plannedMs }
        : {}),
    });
    this.persist();
  }

  /** Snapshot of the current interval's elapsed/planned time, if any. */
  private captureLeaving():
    { elapsedMs: number; plannedMs: number } | undefined {
    if (this.phase === null) {
      return undefined;
    }
    return { elapsedMs: this.elapsedMs(), plannedMs: this.plannedMs };
  }

  private completeCurrentPhase(): void {
    if (this.phase === null) {
      return;
    }
    const finished = this.phase;
    const planned = this.plannedMs;
    this.accumulatedMs = planned;
    this.cancelTick();
    if (finished === "focus") {
      this.focusSessionsInCycle = Math.min(
        this.focusSessionsInCycle + 1,
        this.config.cycleLength,
      );
    }
    this.emitEvent("complete", {
      phase: finished,
      plannedMs: planned,
      focusSessionsInCycle: this.focusSessionsInCycle,
    });
    const next: TimerPhase =
      finished === "focus" ? this.nextBreakPhase() : "focus";
    const autoStart =
      finished === "focus"
        ? this.config.autoStartBreaks
        : this.config.autoStartFocus;
    // A completed interval spent exactly its plan (the tick that fires
    // the completion guarantees elapsed === planned).
    this.enterPhase(next, "completed", autoStart, {
      elapsedMs: planned,
      plannedMs: planned,
    });
  }

  private scheduleTick(): void {
    this.cancelTick();
    this.tickHandle = this.clock.schedule(this.tickMs, () => this.onTick());
  }

  private cancelTick(): void {
    if (this.tickHandle !== null) {
      this.clock.cancel(this.tickHandle);
      this.tickHandle = null;
    }
  }

  private onTick(): void {
    this.tickHandle = null;
    if (this.disposed || this.status !== "running") {
      return;
    }
    if (this.elapsedMs() >= this.plannedMs) {
      this.completeCurrentPhase();
      return;
    }
    const snapshot = this.getSnapshot();
    this.emitEvent("tick", {
      phase: snapshot.phase as TimerPhase,
      status: snapshot.status,
      remainingMs: snapshot.remainingMs,
      elapsedMs: snapshot.elapsedMs,
      plannedMs: snapshot.plannedMs,
    });
    const now = this.clock.now();
    if (
      this.persistEveryMs > 0 &&
      now - this.lastPersistAt >= this.persistEveryMs
    ) {
      this.persist();
    }
    this.scheduleTick();
  }

  private persist(): void {
    this.lastPersistAt = this.clock.now();
    this.onPersistHook(this.serialize());
  }
}

/**
 * Interruption accounting for focus intervals (FR-8 / #13 item 3):
 * while a focus interval runs, time with the Zotero window unfocused
 * accumulates and lands in the session record's
 * `interruptionsMinutes`.
 *
 * Pure by design — no DOM, no Zotero APIs, no timers. Every method
 * takes its timestamp explicitly (the session service passes its
 * injectable clock; tests drive it straight). The two production signal
 * kinds are layered outside this module:
 *
 * 1. **Engagement samples** (`noteEngagementSample`) — one per engine
 *    tick, i.e. 1 Hz while a focus interval actually runs
 *    (`Services.focus.activeWindow != null`, feature-detected in
 *    `session-service.ts`). `activeWindow` is application-level, so
 *    reading inside a reader iframe, a popped-out reader window or the
 *    preferences window all read as engaged. This is the authoritative
 *    signal: window events can and do churn on intra-window focus
 *    moves.
 * 2. **Window events** (`noteWindowBlur` / `noteWindowFocus`) —
 *    capture-phase `focus`/`blur` (plus `activate`/`deactivate`) from
 *    every main window (`src/store/focus-watch.ts`). They sharpen the
 *    away boundaries to the exact switch moment and keep the accounting
 *    alive if `Services.focus` is ever unavailable (at the cost of
 *    counting main-window → popout-reader switches as away).
 *
 * Semantics:
 * - A blur only becomes away once it outlasts the grace period (3 s):
 *    element churn inside a window never counts, and sub-grace
 *    glances at another app are noise, not interruptions.
 * - Away opens *retroactively* at the last moment we know the user was
 *   engaged (a pending blur or the last engaged sample) — never later
 *   than the truth, so a switch to the browser that happened between
 *   two ticks still counts from when it actually happened.
 * - Pausing freezes the accounting (engine pause already excludes the
 *   time from `actualMinutes`; counting it as interruption would be
 *   double punishment), and stopping closes any open interval.
 */

/** Blurs shorter than this are churn, not interruptions. */
export const INTERRUPTION_GRACE_MS = 3000;

export interface InterruptionTrackerOptions {
  /** Away candidates must outlast this to count (default 3 s). */
  graceMs?: number;
}

/**
 * Away-time accumulator for one focus interval. `start` resets, the
 * `note*` methods absorb signals, `stop` finalizes and returns the
 * away time in ms.
 */
export class InterruptionTracker {
  private readonly graceMs: number;

  /** Whether a focus interval is being tracked. */
  private tracking = false;

  /** Paused intervals absorb no signals (see `freeze`). */
  private frozen = false;

  /** Accumulated away time of closed away intervals, ms. */
  private awayMs = 0;

  /** Start of the currently open away interval, wall-clock ms. */
  private awayStartedAt: number | null = null;

  /** First blur of a streak still inside the grace window. */
  private blurPendingAt: number | null = null;

  /** Last moment the user was provably engaged. */
  private lastEngagedAt: number | null = null;

  constructor(options: InterruptionTrackerOptions = {}) {
    this.graceMs = options.graceMs ?? INTERRUPTION_GRACE_MS;
  }

  /**
   * Begin a fresh focus interval. The user starts intervals from
   * inside Zotero (chip, popover or shortcut), so it opens engaged.
   */
  start(nowMs: number): void {
    this.tracking = true;
    this.frozen = false;
    this.awayMs = 0;
    this.awayStartedAt = null;
    this.blurPendingAt = null;
    this.lastEngagedAt = nowMs;
  }

  /**
   * Finalize the interval: a pending blur that outlasted the grace
   * period becomes away time, an open away interval closes at
   * `nowMs`. Returns the total away time in ms; repeated calls return
   * the same total (the next `start` resets it).
   */
  stop(nowMs: number): number {
    if (this.tracking && !this.frozen) {
      if (
        this.awayStartedAt === null &&
        this.blurPendingAt !== null &&
        nowMs - this.blurPendingAt >= this.graceMs
      ) {
        this.awayStartedAt = this.blurPendingAt;
      }
      this.blurPendingAt = null;
      if (this.awayStartedAt !== null) {
        this.closeAway(nowMs);
      }
    }
    this.tracking = false;
    this.frozen = false;
    this.blurPendingAt = null;
    return this.awayMs;
  }

  /**
   * Freeze the accounting (engine paused): an open away interval
   * closes at `nowMs` and every further signal is ignored until
   * `unfreeze` — paused time is excluded from `actualMinutes` already.
   */
  freeze(nowMs: number): void {
    if (!this.tracking || this.frozen) {
      return;
    }
    this.frozen = true;
    this.blurPendingAt = null;
    if (this.awayStartedAt !== null) {
      this.closeAway(nowMs);
    }
  }

  /** Resume after a pause — the user pressed resume, so re-open engaged. */
  unfreeze(nowMs: number): void {
    if (!this.tracking) {
      return;
    }
    this.frozen = false;
    this.blurPendingAt = null;
    this.lastEngagedAt = nowMs;
  }

  /** A Zotero window lost focus (capture-phase `blur`/`deactivate`). */
  noteWindowBlur(nowMs: number): void {
    if (!this.tracking || this.frozen || this.awayStartedAt !== null) {
      return;
    }
    // The first blur of a streak marks the candidate; a second window
    // blurring right after the first (multi-window setups) must not
    // push the moment later.
    this.blurPendingAt ??= nowMs;
  }

  /**
   * A Zotero window regained focus (capture-phase `focus`/`activate`).
   * Closes an open away interval and retires any pending blur —
   * counting it in full if it outlasted the grace period, discarding
   * it as in-app churn if it did not.
   */
  noteWindowFocus(nowMs: number): void {
    if (!this.tracking || this.frozen) {
      return;
    }
    const pending = this.blurPendingAt;
    this.blurPendingAt = null;
    if (this.awayStartedAt !== null) {
      this.closeAway(nowMs);
    } else if (pending !== null && nowMs - pending >= this.graceMs) {
      this.awayMs += nowMs - pending;
    }
    this.lastEngagedAt = nowMs;
  }

  /**
   * The 1 Hz engagement sample (engine tick): `true` while any Zotero
   * window is the application's active window. An engaged sample
   * retires pending blurs and closes an open away interval — samples
   * are authoritative over window events; a not-engaged sample opens
   * one retroactively at the last known-engaged moment, once the
   * grace period has elapsed.
   */
  noteEngagementSample(nowMs: number, engaged: boolean): void {
    if (!this.tracking || this.frozen) {
      return;
    }
    if (engaged) {
      this.blurPendingAt = null;
      if (this.awayStartedAt !== null) {
        this.closeAway(nowMs);
      }
      this.lastEngagedAt = nowMs;
      return;
    }
    if (this.awayStartedAt !== null) {
      return;
    }
    const candidate = this.blurPendingAt ?? this.lastEngagedAt ?? nowMs;
    if (nowMs - candidate >= this.graceMs) {
      this.blurPendingAt = null;
      this.awayStartedAt = candidate;
    }
  }

  /** Total away time so far, including a still-open away interval. */
  getAwayMs(nowMs: number): number {
    const open =
      this.awayStartedAt === null ? 0 : Math.max(0, nowMs - this.awayStartedAt);
    return this.awayMs + open;
  }

  /** Whether an away interval is currently open. */
  isAway(): boolean {
    return this.awayStartedAt !== null;
  }

  private closeAway(nowMs: number): void {
    if (this.awayStartedAt === null) {
      return;
    }
    this.awayMs += Math.max(0, nowMs - this.awayStartedAt);
    this.awayStartedAt = null;
  }
}

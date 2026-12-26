/**
 * Injectable clock (docs/ARCHITECTURE.md §2 — src/core/clock.ts).
 *
 * The timer engine never touches `Date.now`/`setTimeout` directly:
 * everything goes through a `Clock`, so the test suite can drive the
 * engine deterministically (`ManualClock`) while production code uses
 * the real timer stack (`SystemClock`).
 */
export interface Clock {
  /** Current timestamp in ms. */
  now(): number;
  /** Run `callback` after `delayMs`; returns a cancellable handle. */
  schedule(delayMs: number, callback: () => void): number;
  /** Cancel a scheduled callback. */
  cancel(handle: number): void;
}

/** Production clock — `Date.now` + the main-thread timer stack. */
export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }

  schedule(delayMs: number, callback: () => void): number {
    return setTimeout(callback, delayMs) as unknown as number;
  }

  cancel(handle: number): void {
    clearTimeout(handle as unknown as Parameters<typeof clearTimeout>[0]);
  }
}

/** Deterministic clock for tests: virtual time + a pending-timer queue. */
export class ManualClock implements Clock {
  private virtualNow = 0;
  private nextId = 1;
  private readonly pending = new Map<number, { at: number; run: () => void }>();

  now(): number {
    return this.virtualNow;
  }

  schedule(delayMs: number, callback: () => void): number {
    const id = this.nextId++;
    this.pending.set(id, {
      at: this.virtualNow + Math.max(0, delayMs),
      run: callback,
    });
    return id;
  }

  cancel(handle: number): void {
    this.pending.delete(handle);
  }

  /**
   * Fast-forward virtual time, running every due callback in scheduling
   * order — including timers scheduled from inside callbacks (the engine
   * chains its 1 s ticks).
   */
  advance(ms: number): void {
    const target = this.virtualNow + ms;
    for (;;) {
      let dueId: number | null = null;
      let due: { at: number; run: () => void } | null = null;
      for (const [id, timer] of this.pending) {
        if (timer.at <= target && (due === null || timer.at < due.at)) {
          due = timer;
          dueId = id;
        }
      }
      if (due === null || dueId === null) {
        break;
      }
      this.virtualNow = due.at;
      this.pending.delete(dueId);
      due.run();
    }
    this.virtualNow = target;
  }

  /** Number of currently scheduled timers (leak checks in tests). */
  get pendingCount(): number {
    return this.pending.size;
  }
}

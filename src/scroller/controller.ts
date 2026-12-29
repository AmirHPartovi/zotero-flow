/**
 * The per-reader scroll controller (FR-10 / #15, AUTO-SCROLL.md §3.3):
 * a requestAnimationFrame loop that advances one reader's scroll
 * container at a constant, zoom-compensated speed (1–200 viewport CSS
 * px/s — the container scrolls in CSS pixels, so zoom needs no
 * compensation pass by construction, §3.4).
 *
 * Pure by construction — no Zotero APIs, no reader internals. The
 * container element and the frame window (the rAF + clock owner — the
 * reader iframe's own window, so a hidden tab throttles the loop for
 * free, §3.3) arrive as constructor inputs, and the scheduler and the
 * clock are injectable the same way `PomodoroTimer`'s injectable
 * `Clock` makes the timer suite deterministic: the acceptance suite
 * drives frames by hand through a scripted queue.
 *
 * Frame math (§3.3): each frame advances a float position by
 * `speed × dt` (dt clamped to ≤ 100 ms, so a throttled tab never jumps)
 * and commands `Math.round(position)` once per frame. Rounding only
 * the commanded value keeps the sub-pixel remainder in the accumulator,
 * so a 1 px/s scroll still advances visibly instead of rounding to
 * zero forever. The command is a direct `scrollTop` assignment —
 * instant by construction, never a `smooth` animation queueing against
 * the rAF (§3.3's "never smooth" rule). The spec's
 * `scrollTo({ behavior: "instant" })` spelling is avoided deliberately:
 * the `instant` token of `ScrollBehavior` is not uniformly accepted
 * across the supported Firefox ESR bases (Zotero 7 = ESR 115), and a
 * rejected enum value throws a `TypeError` at frame rate.
 *
 * The loop never fights a foreign scroll position: when the actual
 * `scrollTop` diverges from the last commanded value (the user scrolled
 * manually, or a zoom re-anchored the view), the accumulator rebases to
 * the actual position and continues from there (§3.4's zoom case; the
 * #17 smart-pause listeners ride on top of this guarantee).
 *
 * End of document (§3.3): within `END_EPSILON_PX` of the far edge the
 * position clamps, the loop stops and `onEnd` fires exactly once per
 * run. A container that left the document (tab closed, reader
 * reloaded) stops the loop quietly — a closed document has not been
 * "read to the end", so no `onEnd` fires.
 */

/** FR-10's documented speed range (FEATURES.md / AUTO-SCROLL.md §2.1). */
export const SCROLL_SPEED_LIMITS = { min: 1, max: 200 } as const;

/** The `scrollDefaultSpeed` pref's default (addon/prefs.js mirror). */
export const DEFAULT_SCROLL_SPEED = 45;

/** Frame dt clamp (§3.3) — a throttled or hidden tab never jumps. */
export const MAX_FRAME_DT_MS = 100;

/** Within this of the far edge, the end has arrived (§3.3). */
export const END_EPSILON_PX = 2;

/** Beyond this, the actual position diverged from the commanded one. */
const DIVERGENCE_PX = 1;

export type ScrollDirection = "down" | "up";

/** `idle` = not scrolling; `ended` = the run reached the document edge. */
export type ScrollStatus = "idle" | "running" | "paused" | "ended";

/** Clamp a raw speed into FR-10's 1–200 px/s (unusable → the default). */
export function clampScrollSpeed(raw: number): number {
  const value =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.round(raw)
      : DEFAULT_SCROLL_SPEED;
  return Math.min(
    SCROLL_SPEED_LIMITS.max,
    Math.max(SCROLL_SPEED_LIMITS.min, value),
  );
}

export interface ScrollControllerOptions {
  /** The scroll container (e.g. PDF.js's `#viewerContainer`). */
  container: Element;
  /** The window whose rAF drives the loop — the reader iframe's. */
  frame: Window;
  /** Initial speed in px/s (clamped; default 45 — the pref's default). */
  speed?: number;
  /** Initial direction (default: down). */
  direction?: ScrollDirection;
  /** The document edge was reached — fired once per run, at the stop. */
  onEnd?: (controller: ScrollController) => void;
  /** Frame scheduler (default: frame.requestAnimationFrame). */
  schedule?: (callback: () => void) => number;
  /** Scheduler cancel (default: frame.cancelAnimationFrame). */
  cancel?: (handle: number) => void;
  /** Frame clock (default: frame.performance.now). */
  now?: () => number;
}

export class ScrollController {
  private readonly container: Element;
  private readonly onEnd?: (controller: ScrollController) => void;
  private readonly scheduleFrame: (callback: () => void) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly now: () => number;

  private status: ScrollStatus = "idle";
  private speedPx: number;
  private direction: ScrollDirection;
  /** The sub-pixel accumulator — the commanded position, as a float. */
  private position: number;
  private lastFrameAt = 0;
  private handle: number | null = null;
  private disposed = false;

  constructor(options: ScrollControllerOptions) {
    this.container = options.container;
    this.onEnd = options.onEnd;
    this.speedPx = clampScrollSpeed(options.speed ?? DEFAULT_SCROLL_SPEED);
    this.direction = options.direction ?? "down";
    const frame = options.frame;
    this.scheduleFrame =
      options.schedule ??
      ((callback: () => void) => frame.requestAnimationFrame(callback));
    this.cancelFrame =
      options.cancel ??
      ((handle: number) => frame.cancelAnimationFrame(handle));
    this.now =
      options.now ??
      (() => {
        const perf = frame.performance;
        return perf ? perf.now() : Date.now();
      });
    this.position = this.container.scrollTop;
  }

  // ------------------------------------------------------------------
  // Controls (§2.1: play/pause without ever touching the pomodoro timer)
  // ------------------------------------------------------------------

  /** Begin (or restart) scrolling from the container's current position. */
  start(): boolean {
    if (this.disposed || this.status === "running") {
      return false;
    }
    if (this.status === "paused") {
      return this.resume();
    }
    this.position = this.container.scrollTop;
    this.lastFrameAt = this.now();
    this.status = "running";
    this.schedule();
    return true;
  }

  /** Freeze the loop (the pill's pause, #16; smart pause rides here, #17). */
  pause(): boolean {
    if (this.status !== "running") {
      return false;
    }
    this.cancel();
    this.status = "paused";
    return true;
  }

  /** Continue a paused loop from where the container actually sits. */
  resume(): boolean {
    if (this.disposed || this.status !== "paused") {
      return false;
    }
    this.position = this.container.scrollTop;
    this.lastFrameAt = this.now();
    this.status = "running";
    this.schedule();
    return true;
  }

  /** Stop and return to idle (the run is over; no document edge reached). */
  stop(): boolean {
    if (this.status === "idle") {
      return false;
    }
    this.cancel();
    this.status = "idle";
    return true;
  }

  /** Stop for good (the service drops the controller; shutdown path). */
  dispose(): void {
    this.stop();
    this.disposed = true;
  }

  // ------------------------------------------------------------------
  // Live settings (§2.1: speed and direction change without stopping)
  // ------------------------------------------------------------------

  /** Live speed change (clamped) — the running loop applies it next frame. */
  setSpeed(raw: number): void {
    this.speedPx = clampScrollSpeed(raw);
  }

  getSpeed(): number {
    return this.speedPx;
  }

  /**
   * Flip direction instantly (§2.1 — the flip never stops the loop):
   * the accumulator rebases, so scrolling continues from the actual
   * position in the new direction.
   */
  setDirection(direction: ScrollDirection): void {
    if (this.direction === direction) {
      return;
    }
    this.direction = direction;
    this.position = this.container.scrollTop;
  }

  getDirection(): ScrollDirection {
    return this.direction;
  }

  getStatus(): ScrollStatus {
    return this.status;
  }

  /** Whether the container is still in a live document (the sweep check). */
  isAttached(): boolean {
    // A tab closed mid-scroll leaves a dead document behind: reading
    // `isConnected` through the dead wrapper throws ("can't access dead
    // object"), which must read as "detached", never break the sweep.
    try {
      return this.container.isConnected;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------

  private schedule(): void {
    this.cancel();
    try {
      this.handle = this.scheduleFrame(() => this.onFrame());
    } catch {
      // The frame window died between the command and this frame (tab
      // closed mid-scroll): its rAF is gone with it — nothing to run.
      this.handle = null;
      this.status = "idle";
    }
  }

  private cancel(): void {
    if (this.handle !== null) {
      const handle = this.handle;
      this.handle = null;
      try {
        this.cancelFrame(handle);
      } catch {
        // A dead frame window (tab closed) took its pending frame along.
      }
    }
  }

  private onFrame(): void {
    this.handle = null;
    if (this.disposed || this.status !== "running") {
      return;
    }
    // The container left the document (tab closed, reader reloaded):
    // stop quietly — a closed document has not been read to its end.
    if (!this.isAttached()) {
      this.status = "idle";
      return;
    }
    const at = this.now();
    const dtMs = Math.min(Math.max(at - this.lastFrameAt, 0), MAX_FRAME_DT_MS);
    this.lastFrameAt = at;

    // A foreign position (manual scroll, zoom re-anchor) rebases the
    // accumulator — the loop never fights the user (§3.4).
    const actual = this.container.scrollTop;
    if (Math.abs(actual - Math.round(this.position)) > DIVERGENCE_PX) {
      this.position = actual;
    }
    const delta = (this.speedPx * dtMs) / 1000;
    this.position += this.direction === "down" ? delta : -delta;

    const max = this.maxScrollTop();
    if (this.direction === "down") {
      if (this.position >= max - END_EPSILON_PX) {
        this.apply(Math.max(0, max));
        this.finishEnded();
        return;
      }
    } else if (this.position <= END_EPSILON_PX) {
      this.apply(0);
      this.finishEnded();
      return;
    }
    this.apply(Math.round(this.position));
    this.schedule();
  }

  /** The furthest scrollTop the container accepts (0 when unscrollable). */
  private maxScrollTop(): number {
    return Math.max(
      0,
      this.container.scrollHeight - this.container.clientHeight,
    );
  }

  private apply(top: number): void {
    // Direct assignment: instant by construction, zero behavior-enum
    // surface across the supported Zotero majors (see the header note).
    this.container.scrollTop = top;
  }

  private finishEnded(): void {
    this.status = "ended";
    this.cancel();
    this.onEnd?.(this);
  }
}

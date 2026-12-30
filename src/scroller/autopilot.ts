import type { PomodoroTimer } from "../core/timer";

/**
 * Reading autopilot (FR-11 / #19, AUTO-SCROLL §2.4): the tie between
 * the pomodoro engine and the scroll engine.
 *
 * Two rules, kept deliberately small:
 *
 * 1. **A run ends with the timer — always on.** Auto-scroll stands on
 *    its own: with no focus interval running, a run starts and stops
 *    on the user's command alone and the timer is never consulted. The
 *    moment a focus interval stops running (it completes into a break,
 *    is reset, or is paused), every live run pauses with it — a page
 *    scrolling on through a break helps nobody. The user restarts it
 *    with one key, or rule 2 does.
 * 2. **Reading autopilot — the pref (default off).** When on, a running
 *    focus interval also *starts* (or resumes) scrolling the active
 *    reader of every window, and the next focus interval resumes it
 *    again — the reader "breathes" with the cycle.
 *
 * Both rules act only when the engine moves (`phaseChange`,
 * `statusChange`) and when the pref itself changes (`sync`): nothing
 * re-resumes mid-interval on its own, so a manual pause — the pill's
 * button, the #17 smart pause — always wins until the engine moves.
 * They drive the readers through the host (production: the pill
 * manager's per-window UI), never the timer — starting or stopping
 * scrolling can never interrupt a session's timing.
 *
 * Pure over the injected engine and host, so the acceptance suite
 * drives a ManualClock engine and a recorder host.
 */

export interface AutopilotHost {
  /** Whether the `autopilot` pref is on (production: `getPref`). */
  isEnabled(): boolean;
  /**
   * Start (or resume) scrolling the active reader; false when no
   * reader tab is selected anywhere.
   */
  startActive(): boolean;
  /** Pause the active reader's run. */
  pauseActive(): void;
  /**
   * Pause every live run — the always-on rule, for a focus interval
   * that just stopped running (the pill names the timer as the cause).
   */
  pauseAll(): void;
}

export interface AutopilotOptions {
  timer: PomodoroTimer;
  host: AutopilotHost;
}

export interface Autopilot {
  /**
   * Apply the timer's current state now — called when the pref turns
   * on and at startup: a running focus interval starts scrolling, a
   * break or idle pauses.
   */
  sync(): void;
  /** Drop the engine subscription. */
  dispose(): void;
}

/** Whether the engine is in a running focus interval right now. */
function isFocusRunning(timer: PomodoroTimer): boolean {
  const { phase, status } = timer.getSnapshot();
  return phase === "focus" && status === "running";
}

/**
 * Follow the engine's current state: a running focus interval scrolls,
 * everything else (a paused timer, a break, idle) pauses.
 */
function follow(timer: PomodoroTimer, host: AutopilotHost): void {
  if (isFocusRunning(timer)) {
    host.startActive();
  } else {
    host.pauseActive();
  }
}

export function createAutopilot(options: AutopilotOptions): Autopilot {
  const { timer, host } = options;
  let disposed = false;
  // The state the previous engine event saw — the always-on rule fires
  // on the transition out of a running focus interval, never on a state.
  let wasFocusRunning = isFocusRunning(timer);

  const onEngine = (): void => {
    const focusRunning = isFocusRunning(timer);
    const focusEnded = wasFocusRunning && !focusRunning;
    wasFocusRunning = focusRunning;
    if (disposed) {
      return;
    }
    // Rule 1 — a run that was live during the focus interval ends with
    // it, whatever the autopilot pref says.
    if (focusEnded) {
      host.pauseAll();
    }
    // Rule 2 — the pref-gated follow. Interval boundaries and the
    // timer's own pause / resume are the only triggers: nothing
    // re-resumes mid-interval on its own, so a manual scroll pause wins
    // until the engine moves.
    if (host.isEnabled()) {
      follow(timer, host);
    }
  };

  timer.on("phaseChange", onEngine);
  timer.on("statusChange", onEngine);

  return {
    sync(): void {
      onEngine();
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      timer.off("phaseChange", onEngine);
      timer.off("statusChange", onEngine);
    },
  };
}

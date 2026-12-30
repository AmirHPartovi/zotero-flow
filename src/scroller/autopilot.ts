import type { PomodoroTimer } from "../core/timer";

/**
 * Reading autopilot (FR-11 / #19, AUTO-SCROLL §2.4): the tie between
 * the pomodoro engine and the scroll engine. With the `autopilot` pref
 * on, the active reader scrolls during focus intervals, pauses during
 * breaks and resumes with the next focus interval — the reader
 * "breathes" with the cycle.
 *
 * The rules, kept deliberately small:
 * - autopilot acts only when the engine moves (`phaseChange`,
 *   `statusChange`) and when the pref itself changes (`sync`): it never
 *   re-resumes mid-interval on its own, so a manual pause — the pill's
 *   button, the #17 smart pause — always wins until the engine moves;
 * - it drives the active reader of every main window through the host
 *   (production: the pill manager's per-window UI), never the timer —
 *   starting or stopping autopilot can never interrupt a session's
 *   timing;
 * - with the pref off nothing is wired: auto-scroll stays fully
 *   independent of the timer (FR-10's own rule).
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

/**
 * Follow the engine's current state: a running focus interval scrolls,
 * everything else (a paused timer, a break, idle) pauses.
 */
function follow(timer: PomodoroTimer, host: AutopilotHost): void {
  const { phase, status } = timer.getSnapshot();
  if (phase === "focus" && status === "running") {
    host.startActive();
  } else {
    host.pauseActive();
  }
}

export function createAutopilot(options: AutopilotOptions): Autopilot {
  const { timer, host } = options;
  let disposed = false;

  const onEngine = (): void => {
    if (disposed || !host.isEnabled()) {
      return;
    }
    follow(timer, host);
  };

  // Interval boundaries and the timer's own pause / resume — the
  // reader follows the engine exactly; nothing re-resumes mid-interval
  // on its own, so a manual scroll pause wins until the engine moves.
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

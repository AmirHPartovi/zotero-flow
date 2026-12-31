import type { PomodoroTimer } from "../core/timer";
import { getString } from "../utils/locale";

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
 * #72 — the toggle never does nothing silently. `sync` reports what the
 * follow could do (`AutopilotOutcome`), and `autopilotHint` turns the
 * two quiet outcomes into the calm toast that names the reason (the
 * pref observer shows it when the user turns autopilot on; engine
 * events, tab events and startup stay quiet). A document that is
 * already at its end says so on the pill's own status line, and the
 * pill manager follows the engine on tab events too, so the newly
 * active reader starts scrolling during a running focus interval.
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

/**
 * What the follow could do (#72) — `sync`'s answer. `disabled`: the
 * pref is off. `following`: a running focus interval scrolls the active
 * reader. `not-focusing`: the timer is idle, paused or on a break — the
 * next focus interval starts the run. `no-reader`: a focus interval
 * runs, but no reader tab is selected anywhere.
 */
export type AutopilotOutcome =
  "disabled" | "following" | "not-focusing" | "no-reader";

export interface Autopilot {
  /**
   * Apply the timer's current state now — called when the pref turns
   * on and at startup: a running focus interval starts scrolling, a
   * break or idle pauses. Returns what the follow could do (#72).
   */
  sync(): AutopilotOutcome;
  /** Drop the engine subscription. */
  dispose(): void;
}

/**
 * The calm toast for a follow that could not act (#72): the reason in
 * words, or null when the run follows the timer or the pref is off.
 */
export function autopilotHint(outcome: AutopilotOutcome): {
  title: string;
  body: string;
} | null {
  switch (outcome) {
    case "not-focusing":
      return {
        title: getString("autopilot-hint-title"),
        body: getString("autopilot-hint-not-focusing"),
      };
    case "no-reader":
      return {
        title: getString("autopilot-hint-title"),
        body: getString("autopilot-hint-no-reader"),
      };
    default:
      return null;
  }
}

/** Whether the engine is in a running focus interval right now. */
function isFocusRunning(timer: PomodoroTimer): boolean {
  const { phase, status } = timer.getSnapshot();
  return phase === "focus" && status === "running";
}

export function createAutopilot(options: AutopilotOptions): Autopilot {
  const { timer, host } = options;
  let disposed = false;
  // The state the previous engine event saw — the always-on rule fires
  // on the transition out of a running focus interval, never on a state.
  let wasFocusRunning = isFocusRunning(timer);

  const onEngine = (): AutopilotOutcome => {
    const focusRunning = isFocusRunning(timer);
    const focusEnded = wasFocusRunning && !focusRunning;
    wasFocusRunning = focusRunning;
    if (disposed) {
      return "disabled";
    }
    // Rule 1 — a run that was live during the focus interval ends with
    // it, whatever the autopilot pref says.
    if (focusEnded) {
      host.pauseAll();
    }
    // Rule 2 — the pref-gated follow. Interval boundaries, the timer's
    // own pause / resume and the tab events that change the active
    // reader (#72) are the triggers: nothing re-resumes mid-interval on
    // its own, so a manual scroll pause wins until the engine moves.
    if (!host.isEnabled()) {
      return "disabled";
    }
    if (!focusRunning) {
      host.pauseActive();
      return "not-focusing";
    }
    return host.startActive() ? "following" : "no-reader";
  };

  timer.on("phaseChange", onEngine);
  timer.on("statusChange", onEngine);

  return {
    sync(): AutopilotOutcome {
      return onEngine();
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

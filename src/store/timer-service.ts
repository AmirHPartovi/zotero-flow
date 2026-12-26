import { SystemClock } from "../core/clock";
import { type TimerConfig, PomodoroTimer } from "../core/timer";
import { getPref } from "./prefs";
import { loadTimerState, saveTimerState } from "./timer-state";

/**
 * Production wiring for the pure engine (FR-1): config from
 * `extensions.zotero.flow.*`, a `SystemClock`, and file persistence under
 * `[profile]/zotero-flow/`. Created once in `onStartup` and exposed as
 * `Zotero.Flow.api.timer`.
 *
 * Because Zotero's bootstrap skips plugin shutdown on APP_SHUTDOWN (see
 * addon/bootstrap.js), the engine checkpoints through `onPersist` on
 * every transition and every tick — the final state on quit is never
 * more than one second stale.
 */
export function createTimer(): PomodoroTimer {
  return new PomodoroTimer(timerConfigFromPrefs(), {
    clock: new SystemClock(),
    onPersist: (state) => {
      void saveTimerState(state).catch((error: unknown) => {
        ztoolkit.log(`Failed to save timer state: ${String(error)}`);
      });
    },
  });
}

/** Read the FR-1 preferences into engine config (clamped to ranges). */
export function timerConfigFromPrefs(): TimerConfig {
  return {
    focusMinutes: getPref("focusMinutes"),
    shortBreakMinutes: getPref("shortBreakMinutes"),
    longBreakMinutes: getPref("longBreakMinutes"),
    cycleLength: getPref("cycleLength"),
    autoStartBreaks: getPref("autoStartBreaks"),
    autoStartFocus: getPref("autoStartFocus"),
  };
}

/**
 * Restore the persisted interval after a restart, honoring the
 * `resumeOnRestart` preference ("pause on quit" when false).
 */
export async function restoreTimer(timer: PomodoroTimer): Promise<void> {
  const state = await loadTimerState();
  if (state) {
    timer.restore(state, { autoResume: getPref("resumeOnRestart") });
  }
}

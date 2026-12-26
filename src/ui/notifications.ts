import { config } from "../../package.json";
import type {
  PomodoroTimer,
  TimerPhase,
  TimerPhaseChangeEvent,
} from "../core/timer";
import { getPref } from "../store/prefs";
import { getString } from "../utils/locale";
import { showFlowToast } from "./toast";

/**
 * Interval-end notifications (FR-3 / issue #7): the in-app toast plus
 * the optional system notification, both with an action that starts the
 * correct next interval.
 *
 * The notifier subscribes to the engine's `phaseChange` with reason
 * "completed" — the only transitions that deserve an interruption (a
 * skip or reset is already a user action at the controls). `event.to`
 * names the interval that follows, which is exactly what the action
 * starts.
 */

/** The system-notification backend (substituted in tests). */
export type SystemAlertFn = (
  title: string,
  body: string,
  onActivate: () => void,
) => void;

export interface NotifierOptions {
  /** Windows that receive the toast (default: every main window). */
  windows?: () => _ZoteroTypes.MainWindow[];
  /** System-notification backend (default: nsIAlertsService). */
  systemAlert?: SystemAlertFn;
}

export interface Notifier {
  /** Unsubscribe from the engine (shutdown path). */
  dispose(): void;
}

export function createNotifier(
  timer: PomodoroTimer,
  options: NotifierOptions = {},
): Notifier {
  const windows = options.windows ?? (() => Zotero.getMainWindows());
  const systemAlert = options.systemAlert ?? defaultSystemAlert;

  /**
   * Start the interval the notification is about, whatever state the
   * engine is in by the time the user reacts: a paused next interval
   * (auto-start off) resumes, an old one still running switches, an
   * already-running match is left alone.
   */
  const startNext = (phase: TimerPhase): void => {
    const snapshot = timer.getSnapshot();
    if (snapshot.phase === phase) {
      if (snapshot.status === "paused") {
        timer.resume();
      }
      return;
    }
    timer.startPhase(phase);
  };

  const notify = (event: TimerPhaseChangeEvent): void => {
    if (event.reason !== "completed" || event.from === null) {
      return;
    }
    const next = event.to as TimerPhase;
    const focusEnded = event.from === "focus";
    const actionLabel = getString(
      focusEnded ? "toast-action-take-break" : "toast-action-start-focus",
    );

    if (getPref("toastNotifications")) {
      const title = getString(
        focusEnded ? "toast-title-focus-end" : "toast-title-break-end",
      );
      const body = getString(
        focusEnded ? "toast-body-focus-end" : "toast-body-break-end",
      );
      for (const win of windows()) {
        showFlowToast({
          win,
          title,
          body,
          action: { label: actionLabel, onClick: () => startNext(next) },
        });
      }
    }

    if (getPref("systemNotifications")) {
      const title = getString(
        focusEnded
          ? "notification-title-focus-end"
          : "notification-title-break-end",
      );
      const body = getString(
        focusEnded
          ? "notification-body-focus-end"
          : "notification-body-break-end",
      );
      try {
        systemAlert(title, body, () => {
          Zotero.getMainWindow().focus();
          startNext(next);
        });
      } catch (error) {
        // No notification daemon (headless CI, minimal desktops) — the
        // toast above already covers the user.
        ztoolkit.log(`System notification failed: ${String(error)}`);
      }
    }
  };

  timer.on("phaseChange", notify);
  return {
    dispose: () => {
      timer.off("phaseChange", notify);
    },
  };
}

/**
 * The system notification via nsIAlertsService. The whole notification
 * is clickable: activating it starts the next interval (FR-3's
 * notification action), so it works on every platform — native buttons
 * are not reliably exposed by all desktop notifiers.
 */
interface AlertsService {
  showAlertNotification(
    imageUrl: string,
    title: string,
    text: string,
    textClickable: boolean,
    cookie: string,
    listener: {
      observe(subject: unknown, topic: string, data?: string): void;
    },
  ): void;
}

const defaultSystemAlert: SystemAlertFn = (title, body, onActivate) => {
  // `alerts` is missing from zotero-types' generated Services typings but
  // is a core platform service (present in every supported Zotero).
  const alerts = (Services as unknown as { alerts?: AlertsService }).alerts;
  if (!alerts) {
    return;
  }
  alerts.showAlertNotification(
    `chrome://${config.addonRef}/content/icons/icon.svg`,
    title,
    body,
    /* textClickable */ true,
    /* cookie */ config.addonRef,
    {
      observe(_subject: unknown, topic: string): void {
        if (topic === "alertclickcallback") {
          onActivate();
        }
      },
    },
  );
};

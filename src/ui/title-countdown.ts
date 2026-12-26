import type { PomodoroTimer } from "../core/timer";
import { getPref } from "../store/prefs";
import { formatCountdown } from "./dom";

/**
 * Optional window-title countdown (FR-2): appends `(18:42)` to the
 * main-window title while an interval is active, behind the
 * `titleCountdown` preference (default off).
 *
 * Zotero rewrites the title itself (selection changes etc.), so this
 * class never stores a "base title" — it only manages the suffix: strip
 * the previously appended one, append the fresh value. If Zotero
 * replaced the title in between, the strip is a harmless no-op.
 */
export class WindowTitleCountdown {
  private readonly win: _ZoteroTypes.MainWindow;
  private readonly timer: PomodoroTimer;
  private lastSuffix: string | null = null;
  private destroyed = false;

  constructor(win: _ZoteroTypes.MainWindow, timer: PomodoroTimer) {
    this.win = win;
    this.timer = timer;
    this.timer.on("tick", this.sync);
    this.timer.on("phaseChange", this.sync);
    this.timer.on("statusChange", this.sync);
    this.sync();
  }

  /** Recompute the suffix from the engine snapshot + preference. */
  sync = (): void => {
    if (this.destroyed) {
      return;
    }
    const doc = this.win.document;
    let title = doc.title;
    if (this.lastSuffix && title.endsWith(this.lastSuffix)) {
      title = title.slice(0, -this.lastSuffix.length);
    }
    const snapshot = this.timer.getSnapshot();
    const active =
      snapshot.status !== "idle" &&
      snapshot.phase !== null &&
      getPref("titleCountdown");
    this.lastSuffix = active
      ? ` (${formatCountdown(snapshot.remainingMs)})`
      : null;
    doc.title = title + (this.lastSuffix ?? "");
  };

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.timer.off("tick", this.sync);
    this.timer.off("phaseChange", this.sync);
    this.timer.off("statusChange", this.sync);
    if (this.lastSuffix && this.win.document.title.endsWith(this.lastSuffix)) {
      this.win.document.title = this.win.document.title.slice(
        0,
        -this.lastSuffix.length,
      );
    }
    this.lastSuffix = null;
  }
}

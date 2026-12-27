/**
 * Window-event wiring for interruption tracking (FR-8 / #13 item 3):
 * every main window forwards its capture-phase `focus`/`blur` events
 * (and the chrome-level `activate`/`deactivate`) into the session
 * service's tracker. Registered per window by the bootstrap hooks next
 * to the timer UI and the shortcuts — the same per-window cleanup
 * pattern — and every listener is dropped again on window unload and
 * plugin shutdown.
 *
 * Why capture phase and why both event pairs: element focus churn
 * inside the window (menus, clicks, focus moving into the reader
 * iframe) fires window-level blur/focus too. That is harmless by
 * construction — the tracker's grace period discards anything that
 * does not outlast 3 s, and the 1 Hz engagement samples
 * (`session-service.ts`, `Services.focus.activeWindow`) are the
 * authoritative engaged/not-engaged signal. The events exist to
 * sharpen the away boundaries to the exact switch moment and to keep
 * the accounting alive should `Services.focus` ever be unavailable.
 *
 * The forward target is injectable so tests can point the events at
 * an isolated service; production hooks pass nothing and the events go
 * to the `Zotero.Flow.api.session` singleton.
 */

/** What a window forwards its focus signals to. */
export interface FocusWatchTarget {
  noteWindowBlur(): void;
  noteWindowFocus(): void;
}

/** Per-window record so every forwarder cleans up on unload/shutdown. */
interface WindowWatch {
  onBlur: () => void;
  onFocus: () => void;
}

const _windows = new Map<Window, WindowWatch>();

/**
 * Forward one window's focus signals to the session service. A window
 * is only ever watched once; re-registration is a no-op.
 */
export function registerFocusWatch(
  win: _ZoteroTypes.MainWindow,
  target?: FocusWatchTarget,
): void {
  if (_windows.has(win)) {
    return;
  }
  const onBlur = (): void => {
    (target ?? addon.api.session)?.noteWindowBlur();
  };
  const onFocus = (): void => {
    (target ?? addon.api.session)?.noteWindowFocus();
  };
  win.addEventListener("blur", onBlur, true);
  win.addEventListener("focus", onFocus, true);
  // Chrome-window activation events; if a platform does not fire them
  // the registration sits unused — focus/blur cover that platform.
  win.addEventListener("deactivate", onBlur);
  win.addEventListener("activate", onFocus);
  _windows.set(win, { onBlur, onFocus });
}

/** Drop one window's forwarders (onMainWindowUnload). */
export function unregisterFocusWatch(win: Window): void {
  const watch = _windows.get(win);
  if (!watch) {
    return;
  }
  win.removeEventListener("blur", watch.onBlur, true);
  win.removeEventListener("focus", watch.onFocus, true);
  win.removeEventListener("deactivate", watch.onBlur);
  win.removeEventListener("activate", watch.onFocus);
  _windows.delete(win);
}

/** Drop every window's forwarders (onShutdown). */
export function unregisterAllFocusWatch(): void {
  for (const [win] of _windows) {
    unregisterFocusWatch(win);
  }
}

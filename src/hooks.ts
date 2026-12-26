import { getString, initLocale } from "./utils/locale";
import { registerPreferencePane } from "./ui/preferences";
import {
  registerToolbarButton,
  unregisterAllToolbarButtons,
  unregisterToolbarButton,
} from "./ui/toolbar";
import { createTimer, restoreTimer } from "./store/timer-service";

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  initLocale();

  // Preference pane (Phase 0 skeleton — issue #3). Registered once;
  // Zotero loads content/preferences.xhtml when the pane is opened.
  registerPreferencePane();

  // Pomodoro engine (FR-1 / #5): pure state machine + file persistence.
  // Restores the interval saved before the last quit (or kill), resuming
  // per the resumeOnRestart preference.
  const timer = createTimer();
  addon.api.timer = timer;
  await restoreTimer(timer);

  // Register UI in every already-open main window (multi-window safe).
  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  ztoolkit.log(getString("startup-ready"));

  // Mark initialized as true to confirm plugin loading status
  // outside of the plugin (e.g. scaffold testing process)
  addon.data.initialized = true;
}

function onMainWindowLoad(win: _ZoteroTypes.MainWindow): void {
  registerToolbarButton(win);
}

function onMainWindowUnload(win: Window): void {
  unregisterToolbarButton(win);
}

function onShutdown(): void {
  // Checkpoint & stop the engine's timers. On APP_SHUTDOWN Zotero skips
  // plugin shutdown entirely (addon/bootstrap.js) — the engine's per-tick
  // checkpoints are what make quit/kill safe, this is for disable/update.
  addon.api.timer?.dispose();
  addon.api.timer = undefined;
  unregisterAllToolbarButtons();
  ztoolkit.unregisterAll();
  addon.data.alive = false;
  // Remove addon object
  // @ts-expect-error - Plugin instance is not typed
  delete Zotero[addon.data.config.addonInstance];
}

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
};

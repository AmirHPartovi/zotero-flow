import { getString, initLocale } from "./utils/locale";
import { registerPreferencePane } from "./ui/preferences";
import {
  registerToolbarButton,
  unregisterAllToolbarButtons,
  unregisterToolbarButton,
} from "./ui/toolbar";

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

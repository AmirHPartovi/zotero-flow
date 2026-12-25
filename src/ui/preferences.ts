import { config } from "../../package.json";
import { getString } from "../utils/locale";

/**
 * Register the plugin's preference pane (Phase 0 skeleton — issue #3).
 *
 * Called once from onStartup. Zotero lists the pane in
 * Settings and loads `content/preferences.xhtml` on demand; the pane
 * itself is Fluent-only (no scripts) at this stage.
 */
export function registerPreferencePane(): void {
  Zotero.PreferencePanes.register({
    pluginID: config.addonID,
    src: rootURI + "content/preferences.xhtml",
    label: getString("prefpane-title"),
    image: `chrome://${config.addonRef}/content/icons/icon.svg`,
  });
}

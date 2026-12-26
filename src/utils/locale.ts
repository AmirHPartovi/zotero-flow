import { config } from "../../package.json";
import { FluentMessageId } from "../../typings/i10n";

export { initLocale, getString, getLocaleID };

/**
 * Initialize locale data
 */
function initLocale() {
  // Both Fluent files: addon.ftl for the main-window surfaces,
  // preferences.ftl for the strings the preference pane sets from JS
  // (button labels, the recorder state) — both are registered by
  // Zotero's plugin localization, and getString resolves across them.
  const l10n = new (
    typeof Localization === "undefined"
      ? ztoolkit.getGlobal("Localization")
      : Localization
  )(
    [`${config.addonRef}-addon.ftl`, `${config.addonRef}-preferences.ftl`],
    true,
  );
  addon.data.locale = {
    current: l10n,
  };
}

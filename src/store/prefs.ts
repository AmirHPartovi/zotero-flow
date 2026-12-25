import { config } from "../../package.json";

/**
 * Typed access to the plugin's preferences (`extensions.zotero.flow.*`).
 *
 * Keys and value types come from the generated `PluginPrefsMap`
 * (typings/prefs.d.ts), which is derived from addon/prefs.js — the single
 * source of truth of the data model (docs/ARCHITECTURE.md §4).
 */
const PREFS_PREFIX = config.prefsPrefix;

export type PrefKey = keyof _ZoteroTypes.Prefs["PluginPrefsMap"];
export type PrefValue<K extends PrefKey> =
  _ZoteroTypes.Prefs["PluginPrefsMap"][K];

export function getPref<K extends PrefKey>(key: K): PrefValue<K> {
  return Zotero.Prefs.get(`${PREFS_PREFIX}.${key}`, true) as PrefValue<K>;
}

export function setPref<K extends PrefKey>(key: K, value: PrefValue<K>): void {
  Zotero.Prefs.set(`${PREFS_PREFIX}.${key}`, value, true);
}

/**
 * Arrays are stored as comma-separated strings (see addon/prefs.js);
 * `scrollPresets` is the only such pref in the model.
 */
export function getScrollPresets(): number[] {
  return getPref("scrollPresets")
    .split(",")
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((value) => Number.isFinite(value));
}

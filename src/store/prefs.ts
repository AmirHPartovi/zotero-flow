import { config } from "../../package.json";

/**
 * Typed access to the plugin's preferences (`extensions.zotero.flow.*`).
 *
 * Keys and value types come from the generated `PluginPrefsMap`
 * (typings/prefs.d.ts), which is derived from addon/prefs.js — the single
 * source of truth of the data model (docs/ARCHITECTURE.md §4).
 *
 * Encoding conventions (see addon/prefs.js):
 * - plain values map 1:1 (numbers, booleans, strings)
 * - arrays are comma-separated strings (scrollPresets)
 * - mixer maps are JSON strings (soundVolumes, mixFocus, mixBreak)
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
 * Clamp a percentage pref (0–100). Preference panes can save strings
 * (Zotero's `preference=` binding writes element values verbatim), so
 * non-numeric input falls back to `fallback` instead of poisoning math.
 */
export function getPercentPref(key: PrefKey, fallback: number): number {
  const raw = getPref(key) as unknown;
  const value =
    typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(100, Math.max(0, value));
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

/** A mixer channel map: sound id → volume 0–100. */
export type VolumeMap = Record<string, number>;

function sanitizeVolumeMap(raw: unknown): VolumeMap {
  if (typeof raw !== "object" || raw === null) {
    return {};
  }
  const result: VolumeMap = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof id !== "string" || !id) {
      continue;
    }
    const volume =
      typeof value === "number" ? value : Number.parseInt(String(value), 10);
    if (Number.isFinite(volume) && volume > 0) {
      result[id] = Math.min(100, Math.round(volume));
    }
  }
  return result;
}

/** Parse a JSON map pref (`soundVolumes`, `mixFocus`, `mixBreak`). */
export function getVolumeMapPref(
  key: "soundVolumes" | "mixFocus" | "mixBreak",
): VolumeMap {
  try {
    return sanitizeVolumeMap(JSON.parse(getPref(key)));
  } catch {
    // Corrupt JSON in the pref — treat as "no mix saved".
    return {};
  }
}

/** Serialize a volume map back into its JSON pref. */
export function setVolumeMapPref(
  key: "soundVolumes" | "mixFocus" | "mixBreak",
  volumes: VolumeMap,
): void {
  setPref(key, JSON.stringify(sanitizeVolumeMap(volumes)));
}

/** The interval-type key of a remembered mix (FR-4). */
export type MixKind = "focus" | "break";

export function getMixPref(kind: MixKind): VolumeMap {
  return getVolumeMapPref(kind === "focus" ? "mixFocus" : "mixBreak");
}

export function setMixPref(kind: MixKind, volumes: VolumeMap): void {
  setVolumeMapPref(kind === "focus" ? "mixFocus" : "mixBreak", volumes);
}

/** Parsed form of a shortcut pref like `"accel shift F"` or `"none"`. */
export interface ShortcutSpec {
  modifiers: string;
  key: string;
}

/**
 * Parse a shortcut pref into XUL `<key>` attributes. The last token is
 * the key; everything before it is the modifiers list. `"none"` (or any
 * unparseable value) disables the shortcut.
 */
export function parseShortcutPref(
  key: "shortcutStartPause" | "shortcutSkip" | "shortcutPopover",
): ShortcutSpec | null {
  const raw = getPref(key).trim();
  if (!raw || raw.toLowerCase() === "none") {
    return null;
  }
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }
  const keyToken = tokens.pop() as string;
  if (keyToken.length !== 1) {
    // Only single-character keys are supported (XUL `key` attribute);
    // named keys (`keycode`) can be added when the shortcuts UI lands.
    return null;
  }
  return {
    modifiers: tokens.join(" "),
    key: keyToken.toUpperCase(),
  };
}

import { config } from "../../package.json";
import type { PomodoroTimer } from "../core/timer";
import { clampScrollSpeed } from "../scroller/controller";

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

/** A preference as the JSON backup carries it (FR-13): a JSON primitive. */
export type PrefSnapshotValue = string | number | boolean;
export type PrefSnapshot = Record<string, PrefSnapshotValue>;

/**
 * Every preference under the plugin's branch, key → value — the
 * backup's settings half (FR-13 / #22). Enumerated from the pref
 * branch rather than a hand-kept list, so a pref added later is backed
 * up the day it lands; non-primitive values (none exist today) are
 * skipped rather than stringified.
 */
export function snapshotPrefs(): PrefSnapshot {
  const snapshot: PrefSnapshot = {};
  const prefix = `${PREFS_PREFIX}.`;
  const childList: string[] =
    Zotero.Prefs.rootBranch.getChildList(PREFS_PREFIX);
  for (const full of childList) {
    const key = full.slice(prefix.length);
    if (!isSnapshotKey(key)) {
      continue;
    }
    const value: unknown = Zotero.Prefs.get(full, true);
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      snapshot[key] = value;
    }
  }
  return snapshot;
}

/**
 * Write a snapshot back (the restore path): every primitive value under
 * a well-formed key is set, which fires the same pref observers the
 * pane's edits fire — the engine, the shortcuts and the sounds apply
 * the restored settings live. Keys the build does not know are kept
 * too: they cost nothing and are already there when a newer build
 * reads them. Returns how many preferences were written.
 */
export function restorePrefs(snapshot: PrefSnapshot): number {
  let written = 0;
  for (const [key, value] of Object.entries(snapshot)) {
    if (
      !isSnapshotKey(key) ||
      !(
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      )
    ) {
      continue;
    }
    Zotero.Prefs.set(`${PREFS_PREFIX}.${key}`, value, true);
    written += 1;
  }
  return written;
}

/** A key that can only name a preference — never a branch path. */
function isSnapshotKey(key: string): boolean {
  return /^[A-Za-z][A-Za-z0-9]*$/.test(key);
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

// ---------------------------------------------------------------------
// Auto-scroll speeds (FR-10 / #16)
// ---------------------------------------------------------------------

/** Parse the `scrollSpeeds` JSON pref (reader type → px/s), sanitized. */
function parseScrollSpeeds(): Record<string, number> {
  const result: Record<string, number> = {};
  try {
    const parsed: unknown = JSON.parse(getPref("scrollSpeeds"));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return result;
    }
    for (const [type, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (typeof type !== "string" || !type) {
        continue;
      }
      const speed =
        typeof value === "number" ? value : Number.parseInt(String(value), 10);
      if (Number.isFinite(speed)) {
        result[type] = clampScrollSpeed(speed);
      }
    }
  } catch {
    // Corrupt JSON — treat as "no per-type speeds stored".
  }
  return result;
}

/**
 * The speed a reader type starts at (#16 / FR-10 §2.1): its remembered
 * last speed when one exists, else the `scrollDefaultSpeed` pref —
 * always clamped into the 1–200 range.
 */
export function getScrollSpeedFor(readerType: string): number {
  const remembered = parseScrollSpeeds()[readerType];
  if (remembered !== undefined) {
    return remembered;
  }
  return clampScrollSpeed(Number(getPref("scrollDefaultSpeed")));
}

/**
 * Remember a reader type's speed (the pill's slider / presets / ±5
 * keys all land here; the same write-per-input cadence the mixer's
 * `soundVolumes` lockstep uses). Clamped to the 1–200 range.
 */
export function setScrollSpeedFor(readerType: string, speed: number): void {
  const map = parseScrollSpeeds();
  map[readerType] = clampScrollSpeed(speed);
  setPref("scrollSpeeds", JSON.stringify(map));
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

/** The shortcut prefs (docs/ARCHITECTURE.md §4). */
export type ShortcutPrefKey =
  | "shortcutStartPause"
  | "shortcutSkip"
  | "shortcutPopover"
  | "shortcutScroll"
  | "shortcutZen";

/** The shortcut prefs in display order (the pane's rows, #9). */
export const SHORTCUT_PREFS: readonly ShortcutPrefKey[] = [
  "shortcutStartPause",
  "shortcutSkip",
  "shortcutPopover",
  "shortcutScroll",
  "shortcutZen",
];

/**
 * Parsed form of a shortcut pref like `"accel shift F"`, `"accel
 * VK_SPACE"` or `"none"` (disabled). Exactly one of `key` / `keycode`
 * is set — it names the XUL `<key>` attribute to use.
 */
export interface ShortcutSpec {
  modifiers: string;
  /** Single-character key (uppercased), when the shortcut uses `key`. */
  key?: string;
  /** XUL keycode token (`VK_SPACE`, `VK_F5`, …), when it uses `keycode`. */
  keycode?: string;
}

/**
 * Parse a shortcut pref into XUL `<key>` attributes. The last token is
 * the key (`F`) or a keycode token (`VK_SPACE`); everything before it
 * is the modifiers list. `"none"` (or any unparseable value) disables
 * the shortcut.
 */
export function parseShortcutPref(pref: ShortcutPrefKey): ShortcutSpec | null {
  const raw = getPref(pref).trim();
  if (!raw || raw.toLowerCase() === "none") {
    return null;
  }
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }
  const keyToken = tokens.pop() as string;
  const modifiers = tokens.join(" ");
  if (/^VK_[A-Z0-9_]+$/.test(keyToken)) {
    return { modifiers, keycode: keyToken };
  }
  if (keyToken.length === 1) {
    return { modifiers, key: keyToken.toUpperCase() };
  }
  return null;
}

// ---------------------------------------------------------------------
// Commitment lock (FR-5 / #10)
// ---------------------------------------------------------------------

/**
 * The commitment lock (FR-5), engaged per focus interval (#71): true
 * iff the `commitmentMode` pref was on at some moment of the current
 * focus interval (running or paused — a paused focus still has work
 * left to finish, so it stays locked). Turning the pref off mid-interval
 * does not lift a lock that is already engaged — the interval keeps its
 * lock until it ends, so the deliberate 3-second hold stays the only
 * early exit; the next focus interval starts unlocked. Turning it on
 * mid-interval locks that interval at once. Everything that would end
 * the focus interval early (skip, stop, phase switching, the skip
 * shortcut) gates on this helper, so popover, chip and shortcuts share
 * one definition. Breaks are never locked (Flow parity: commitment
 * applies to focus intervals only), and idle is unlocked (the lock
 * begins with the interval, not the session).
 */
export function isFocusLocked(timer: PomodoroTimer): boolean {
  watchLockInterval(timer);
  const { phase, status } = timer.getSnapshot();
  if (phase !== "focus" || status === "idle") {
    lockEngaged.delete(timer);
    return false;
  }
  if (getPref("commitmentMode")) {
    lockEngaged.add(timer);
  }
  return lockEngaged.has(timer);
}

/** The timers whose current focus interval is locked (#71). */
const lockEngaged = new WeakSet<PomodoroTimer>();
const lockWatched = new WeakSet<PomodoroTimer>();

/**
 * Clear a timer's engagement the moment its focus interval ends, even
 * if nothing calls `isFocusLocked` during the break that follows — the
 * next focus interval must start unlocked. One listener per timer; it
 * dies with the timer's own disposal.
 */
function watchLockInterval(timer: PomodoroTimer): void {
  if (lockWatched.has(timer)) {
    return;
  }
  lockWatched.add(timer);
  timer.on("phaseChange", (event) => {
    if (event.to !== "focus") {
      lockEngaged.delete(timer);
    }
  });
}

// ---------------------------------------------------------------------
// Day boundary (FR-6 / #11, #50)
// ---------------------------------------------------------------------

/**
 * `dayStartHour` clamped to the FR-6 range (00:00–06:00; a foreign or
 * unusable value reads as midnight). The one reader every day-scoped
 * surface goes through — the streak math, the goal snapshot and the
 * session log's day groups agree on it by construction.
 */
export function getDayStartHour(): number {
  const hour = Number(getPref("dayStartHour"));
  if (Number.isFinite(hour)) {
    return Math.min(6, Math.max(0, Math.round(hour)));
  }
  return 0;
}

// ---------------------------------------------------------------------
// Shortcut recording & display (preference pane, #9)
// ---------------------------------------------------------------------

/** The keyboard facts the recorder needs — a KeyboardEvent subset. */
export interface ShortcutKeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** event.key values that only modify the next press — keep waiting. */
const MODIFIER_EVENT_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

/** event.key → the XUL token for the pressed key (`F`, `VK_SPACE`, …). */
function shortcutKeyToken(key: string): string | null {
  if (key === " ") {
    // A literal space would vanish in the space-separated pref format.
    return "VK_SPACE";
  }
  if (key.length === 1) {
    return key.toUpperCase();
  }
  const named: Record<string, string> = {
    ArrowDown: "VK_DOWN",
    ArrowLeft: "VK_LEFT",
    ArrowRight: "VK_RIGHT",
    ArrowUp: "VK_UP",
    Backspace: "VK_BACK_SPACE",
    Delete: "VK_DELETE",
    End: "VK_END",
    Enter: "VK_RETURN",
    Home: "VK_HOME",
    Insert: "VK_INSERT",
    PageDown: "VK_PAGE_DOWN",
    PageUp: "VK_PAGE_UP",
  };
  if (named[key]) {
    return named[key];
  }
  if (/^F([1-9]|1[0-2])$/.test(key)) {
    return `VK_${key}`;
  }
  return null;
}

/**
 * Convert a key press into its pref string (`"accel shift F"`,
 * `"accel VK_SPACE"`, …) — the recorder's pure core. `null` means "not
 * a complete shortcut": a modifier-only press (the user is still
 * composing) or a combination without Ctrl/⌘ (plain typing must never
 * trigger anything, so accel is required).
 */
export function eventToShortcutPref(input: ShortcutKeyInput): string | null {
  if (MODIFIER_EVENT_KEYS.has(input.key)) {
    return null;
  }
  if (!input.ctrlKey && !input.metaKey) {
    return null;
  }
  const token = shortcutKeyToken(input.key);
  if (!token) {
    return null;
  }
  const modifiers = ["accel"];
  if (input.altKey) {
    modifiers.push("alt");
  }
  if (input.shiftKey) {
    modifiers.push("shift");
  }
  return [...modifiers, token].join(" ");
}

/** Human labels for the XUL keycode tokens the recorder can produce. */
const KEYCODE_LABELS: Record<string, string> = {
  VK_BACK_SPACE: "Backspace",
  VK_DELETE: "Delete",
  VK_DOWN: "Down",
  VK_END: "End",
  VK_HOME: "Home",
  VK_INSERT: "Insert",
  VK_LEFT: "Left",
  VK_PAGE_DOWN: "Page Down",
  VK_PAGE_UP: "Page Up",
  VK_RETURN: "Enter",
  VK_RIGHT: "Right",
  VK_SPACE: "Space",
  VK_UP: "Up",
};

/**
 * The human-readable form for the pane's shortcut rows and cheatsheet:
 * `Ctrl+Shift+F` on Windows/Linux, `Cmd+Shift+F` on macOS.
 */
export function formatShortcutDisplay(
  spec: ShortcutSpec,
  isMac = false,
): string {
  const parts: string[] = [];
  for (const token of spec.modifiers.split(/\s+/).filter(Boolean)) {
    const t = token.toLowerCase();
    if (t === "accel") {
      parts.push(isMac ? "Cmd" : "Ctrl");
    } else if (t === "alt" || t === "option") {
      parts.push("Alt");
    } else if (t === "shift") {
      parts.push("Shift");
    } else if (t === "control" || t === "ctrl") {
      parts.push("Ctrl");
    } else if (t === "meta" || t === "cmd" || t === "command") {
      parts.push("Cmd");
    }
  }
  if (spec.key) {
    parts.push(spec.key);
  }
  if (spec.keycode) {
    parts.push(
      KEYCODE_LABELS[spec.keycode] ?? spec.keycode.replace(/^VK_/, ""),
    );
  }
  return parts.join("+");
}

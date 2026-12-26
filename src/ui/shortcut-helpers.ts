import { config } from "../../package.json";
import type { ShortcutSpec } from "../store/prefs";

/** The id of our per-window XUL keyset (excluded from conflict scans). */
export const SHORTCUT_KEYSET_ID = `${config.addonRef}-keyset`;

/**
 * Shortcut conflict detection (#9 / ARCHITECTURE.md §3): before a
 * shortcut is registered — and again whenever the preference pane
 * redraws its rows — we scan the window's existing `<keyset>`s for a
 * key with the same effective modifiers and the same physical key.
 * Zotero resolves duplicate keys by document order, so a conflict
 * means our shortcut may simply never fire; the user is warned instead
 * of left guessing.
 *
 * Pure DOM logic: takes the document and the parsed spec, returns the
 * conflicting `<key>` (or `null`). Used by the main-window registration
 * (src/ui/shortcuts.ts) and the preference pane's shortcut rows
 * (src/ui/prefs-pane.ts) — it must stay free of sandbox globals so
 * both bundles can use it.
 */

export interface KeyConflictOptions {
  /** Keyset ids excluded from the scan (our own keyset). */
  skipKeysetIds?: string[];
  /** Platform — defaults to `Zotero.isMac` (accel = ⌘ on macOS). */
  isMac?: boolean;
}

/** True when running on macOS (Zotero's platform flag). */
function defaultIsMac(): boolean {
  return Boolean((Zotero as unknown as { isMac?: boolean }).isMac);
}

/**
 * Normalize a XUL modifiers list ("accel shift", "control", …) into a
 * comparable set: accel expands to the platform's primary modifier,
 * aliases (ctrl/control, meta/cmd) collapse, casing is ignored.
 */
function normalizeModifiers(
  modifiers: string | null,
  isMac: boolean,
): string[] {
  const set = new Set<string>();
  for (const token of (modifiers ?? "").split(/\s+/).filter(Boolean)) {
    const t = token.toLowerCase();
    if (t === "accel") {
      set.add(isMac ? "meta" : "control");
    } else if (t === "control" || t === "ctrl") {
      set.add("control");
    } else if (t === "meta" || t === "cmd" || t === "command") {
      set.add("meta");
    } else if (t === "alt" || t === "option") {
      set.add("alt");
    } else if (t === "shift") {
      set.add("shift");
    } else {
      set.add(t);
    }
  }
  return [...set].sort();
}

/**
 * The physical-key tokens an element's `key`/`keycode` attributes
 * stand for. A single letter is equivalent to its `VK_` keycode (a
 * `<key key="f">` and a `<key keycode="VK_F">` are the same key), so
 * both forms are generated and compared as a set intersection.
 */
function keyTokens(key: string | null, keycode: string | null): Set<string> {
  const tokens = new Set<string>();
  if (key) {
    const k = key.toUpperCase();
    tokens.add(`char:${k}`);
    if (/^[A-Z0-9]$/.test(k)) {
      tokens.add(`vk:VK_${k}`);
    }
  }
  if (keycode) {
    tokens.add(`vk:${keycode.toUpperCase()}`);
  }
  return tokens;
}

/**
 * Find a `<key>` in the document that conflicts with `spec` — same
 * effective modifiers and the same physical key — or `null`.
 */
export function findKeyConflict(
  doc: Document,
  spec: ShortcutSpec,
  options: KeyConflictOptions = {},
): Element | null {
  const isMac = options.isMac ?? defaultIsMac();
  const wantMods = normalizeModifiers(spec.modifiers, isMac).join(",");
  const wantTokens = keyTokens(spec.key ?? null, spec.keycode ?? null);
  const skip = new Set(options.skipKeysetIds ?? []);

  for (const keyset of doc.querySelectorAll("keyset")) {
    if (skip.has(keyset.id)) {
      continue;
    }
    for (const key of keyset.querySelectorAll("key")) {
      const keyAttr = key.getAttribute("key");
      const keycodeAttr = key.getAttribute("keycode");
      if (!keyAttr && !keycodeAttr) {
        continue;
      }
      const mods = normalizeModifiers(key.getAttribute("modifiers"), isMac);
      if (mods.join(",") !== wantMods) {
        continue;
      }
      const tokens = keyTokens(keyAttr, keycodeAttr);
      for (const token of tokens) {
        if (wantTokens.has(token)) {
          return key;
        }
      }
    }
  }
  return null;
}

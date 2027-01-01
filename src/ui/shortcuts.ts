import { config } from "../../package.json";
import type { PomodoroTimer } from "../core/timer";
import {
  isFocusLocked,
  parseShortcutPref,
  SHORTCUT_PREFS,
  type ShortcutPrefKey,
  type ShortcutSpec,
} from "../store/prefs";
import { toggleScrollForWindow } from "../scroller/pill-manager";
import { findKeyConflict, SHORTCUT_KEYSET_ID } from "./shortcut-helpers";
import { togglePopoverForWindow } from "./toolbar";
import { toggleZenForWindow } from "./zen";

/**
 * Global keyboard shortcuts (#9 / FR-2): start / pause / resume, skip
 * interval, open the timer popover — XUL `<key>` elements in a
 * dedicated `<keyset>` of each main window, so they fire from anywhere
 * (including while typing — every combo includes accel, by recorder
 * policy) and follow Zotero's own key handling.
 *
 * `createWindowShortcuts` is the testable core: engine and popover
 * action are injected, and the keyset id can be overridden so a test
 * instance never collides with the production one. The production
 * wrappers below drive it with the shared engine and re-register the
 * keyset the moment a shortcut pref changes.
 */

export { SHORTCUT_PREFS };

export interface WindowShortcutsOptions {
  win: _ZoteroTypes.MainWindow;
  timer: PomodoroTimer;
  /** Toggle the timer popover for this window (anchored at the chip). */
  onPopover: (win: _ZoteroTypes.MainWindow) => void;
  /**
   * Toggle auto-scroll for this window's active reader tab (FR-10 /
   * #16 — the `shortcutScroll` key). Optional so the acceptance suite
   * can drive the keyset without a scroll UI.
   */
  onScrollToggle?: (win: _ZoteroTypes.MainWindow) => void;
  /**
   * Toggle zen mode for this window (FR-14 / #23 — the `shortcutZen`
   * key). Optional for the same reason.
   */
  onZenToggle?: (win: _ZoteroTypes.MainWindow) => void;
  /** Keyset id (default: the production id; tests use their own). */
  keysetId?: string;
}

export interface WindowShortcuts {
  /** Re-read the shortcut prefs and rebuild the keyset. */
  rebuild: () => void;
  /** Remove the keyset (window unload / shutdown path). */
  destroy: () => void;
}

export function createWindowShortcuts(
  options: WindowShortcutsOptions,
): WindowShortcuts | null {
  const { win, timer, onPopover, onScrollToggle, onZenToggle } = options;
  const keysetId = options.keysetId ?? SHORTCUT_KEYSET_ID;
  const doc = win.document;
  const createXULElement = (
    doc as Document & { createXULElement?: (name: string) => Element }
  ).createXULElement;
  if (typeof createXULElement !== "function") {
    return null;
  }

  let keyset: Element | null = null;

  /** Same run semantics as the popover's main button (FR-2). */
  const actions: Record<ShortcutPrefKey, () => void> = {
    shortcutStartPause: () => {
      const { status } = timer.getSnapshot();
      if (status === "idle") {
        timer.startPhase("focus");
      } else if (status === "running") {
        timer.pause();
      } else {
        timer.resume();
      }
    },
    shortcutSkip: () => {
      // Commitment lock (FR-5 / #10): the skip shortcut is inert while
      // a focus interval is locked — only the popover's 3-second hold
      // ends it early. Pausing stays available (start/pause above).
      if (isFocusLocked(timer)) {
        return;
      }
      timer.skip();
    },
    shortcutPopover: () => {
      onPopover(win);
    },
    shortcutScroll: () => {
      // The scroll toggle is reader-scoped — the pill manager resolves
      // this window's active reader tab and stays quiet elsewhere.
      onScrollToggle?.(win);
    },
    shortcutZen: () => {
      // Zen is reader-scoped too (FR-14): the window's zen UI says so
      // in a toast when no reader is selected.
      onZenToggle?.(win);
    },
  };

  function buildKey(pref: ShortcutPrefKey, spec: ShortcutSpec): Element {
    const key = createXULElement!.call(doc, "key");
    key.setAttribute("id", `${keysetId}-${pref}`);
    key.setAttribute("modifiers", spec.modifiers);
    if (spec.key) {
      key.setAttribute("key", spec.key);
    }
    if (spec.keycode) {
      key.setAttribute("keycode", spec.keycode);
    }
    key.addEventListener("command", actions[pref]);
    return key;
  }

  function rebuild(): void {
    keyset?.remove();
    keyset = createXULElement!.call(doc, "keyset");
    keyset.id = keysetId;
    for (const pref of SHORTCUT_PREFS) {
      const spec = parseShortcutPref(pref);
      if (!spec) {
        continue; // "none" — disabled.
      }
      const conflict = findKeyConflict(doc, spec, {
        skipKeysetIds: [keysetId],
      });
      if (conflict) {
        // The key still registers — Zotero picks a winner by document
        // order — but the user should know it may never fire.
        ztoolkit.log(
          `Shortcut ${pref} (${spec.modifiers} ${
            spec.key ?? spec.keycode
          }) conflicts with a Zotero key (${
            conflict.id || conflict.getAttribute("command") || "unnamed"
          }); it may not fire`,
        );
      }
      keyset.append(buildKey(pref, spec));
    }
    doc.documentElement!.appendChild(keyset);
  }

  rebuild();

  return {
    rebuild,
    destroy() {
      keyset?.remove();
      keyset = null;
    },
  };
}

// ---------------------------------------------------------------------
// Production wiring (shared engine, popover at the chip)
// ---------------------------------------------------------------------

const _windows = new Map<Window, WindowShortcuts>();
let observerSymbols: symbol[] | null = null;

/**
 * Register the shortcuts in a main window (onMainWindowLoad). Requires
 * the shared engine (`addon.api.timer`); a window without it keeps
 * whatever Zotero itself provides.
 */
export function registerShortcuts(win: _ZoteroTypes.MainWindow): void {
  if (_windows.has(win)) {
    return;
  }
  const timer = addon.api.timer;
  if (!timer) {
    ztoolkit.log("Timer engine missing; skipping shortcut registration.");
    return;
  }
  const shortcuts = createWindowShortcuts({
    win,
    timer,
    onPopover: togglePopoverForWindow,
    onScrollToggle: toggleScrollForWindow,
    onZenToggle: toggleZenForWindow,
  });
  if (shortcuts) {
    _windows.set(win, shortcuts);
  }
}

/** Remove one window's keyset (onMainWindowUnload). */
export function unregisterShortcuts(win: Window): void {
  _windows.get(win)?.destroy();
  _windows.delete(win);
}

/**
 * Watch the shortcut prefs and rebuild every window's keyset the moment
 * one changes (the preference pane's recorder writes take effect
 * immediately). Idempotent; call once from onStartup.
 */
export function initShortcutPrefObservers(): void {
  if (observerSymbols !== null) {
    return;
  }
  observerSymbols = SHORTCUT_PREFS.map((pref) =>
    Zotero.Prefs.registerObserver(
      `${config.prefsPrefix}.${pref}`,
      () => {
        for (const [win, shortcuts] of _windows) {
          if (win.closed) {
            shortcuts.destroy();
            _windows.delete(win);
          } else {
            shortcuts.rebuild();
          }
        }
      },
      true,
    ),
  );
}

/** Drop every keyset and the pref observers (shutdown path). */
export function destroyShortcuts(): void {
  for (const [win] of [..._windows]) {
    unregisterShortcuts(win);
  }
  if (observerSymbols !== null) {
    for (const symbol of observerSymbols) {
      Zotero.Prefs.unregisterObserver(symbol);
    }
    observerSymbols = null;
  }
}

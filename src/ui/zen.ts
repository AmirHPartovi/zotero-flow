import type { PomodoroTimer } from "../core/timer";
import {
  resolveActiveReaderTabID,
  resolveReaderViewRect,
  resolveReaderViewWindow,
  type ReaderRect,
} from "../scroller/pill-manager";
import { getPref } from "../store/prefs";
import { getString } from "../utils/locale";
import { htmlEl } from "./dom";
import { createFocusHud, type FocusHud } from "./hud";
import { showFlowToast } from "./toast";

/**
 * Zen mode (FR-14 / #23, UI-UX-DESIGN §2.8) — Flow's distraction-free
 * timer, reader edition: the Zotero chrome recedes while the document
 * stays exactly where it is, and the focus HUD (`hud.ts`) floats in the
 * corner of the reading area.
 *
 * What dims: the main window's chrome rows — the menubar / titlebar and
 * the tab strip with its toolbar (where the chip rides), plus the
 * context pane beside the reader. One attribute on the document element
 * (`data-flow-zen`) carries the state; `styles.css` §7 dims those rows
 * by their ids and nothing else — no reflow, no layout change, so the
 * page the user is reading does not move by a pixel, and a Zotero that
 * reshapes its chrome merely keeps a row undimmed. What stays: the
 * reader with its own toolbar and sidebar (reading chrome — the user
 * selects, annotates and zooms mid-zen), the auto-scroll island, the
 * popover and every other Flow surface. The dimmed rows keep their
 * pointer events and come back to full opacity on hover, so nothing is
 * ever hidden from the user's reach.
 *
 * Entering needs a reader: zen is the reader edition, so the toggle
 * says so in a calm toast instead of dimming a library tab (#72's
 * "never do nothing silently"). Leaving is always one gesture away —
 * never a trap (FR-5's principle): Escape (unless the reader consumed
 * it — closing a find bar is the reader's own Escape), the shortcut,
 * the HUD's ×, any press on the dimmed chrome (the user is back to
 * Zotero; the press lands on what they aimed at, since hover already
 * revealed it), or leaving the reader tab. Switching to another reader
 * keeps zen and moves the HUD; the mode is per window, like the pill.
 *
 * `createWindowZenUI` is the testable core (the `createWindowScrollUI`
 * pattern): the active reader tab and the reading area's rect are
 * injectable, and the production wrappers below drive them with the
 * adapters `pill-manager.ts` exports (§5's isolation — the Zotero
 * internals stay in that one file). While zen is on, the only timer is
 * the bounded wait for a reader still mounting its view (the pill's
 * #72 budget); everything else is event-driven — tab events, the
 * window's and the view frame's `resize`.
 */

/** The document-element attribute that carries the zen state (styles.css §7). */
export const ZEN_ATTRIBUTE = "data-flow-zen";

/**
 * The chrome that dims — and whose press leaves zen. The same ids live
 * in `styles.css` §7; keep the two in step.
 */
export const ZEN_CHROME_SELECTORS = [
  "#titlebar",
  "#zotero-title-bar",
  "#zotero-context-pane",
  "#zotero-context-splitter",
].join(", ");

/** The wait for a reader still mounting its view (#72's budget). */
const LOAD_RETRY_MS = 4000;
/** The retry cadence while that wait runs. */
const SYNC_MS = 250;

/** Why the toggle could not act — the calm hint's name. */
export type ZenHint = "no-reader";

export interface ZenUIOptions {
  win: _ZoteroTypes.MainWindow;
  timer: PomodoroTimer;
  /** The active reader tab of this window (null = no reader selected). */
  resolveActiveTabID?: (win: _ZoteroTypes.MainWindow) => string | null;
  /** The reading area's on-screen rect (null = the reader is still mounting). */
  resolveViewRect?: (
    win: _ZoteroTypes.MainWindow,
    tabID: string,
  ) => ReaderRect | null;
  /** The view frame's window, whose `resize` re-docks the HUD (sidebar, split view). */
  resolveViewWindow?: (
    win: _ZoteroTypes.MainWindow,
    tabID: string,
  ) => Window | null;
  /** The mounting wait (default 4 s; the suite shortens it). */
  retryMs?: number;
  /** The retry cadence (default 250 ms). */
  syncMs?: number;
  /** Zen turned on (the popover makes room). */
  onEntered?: () => void;
  /** Zen turned off — by any of the exits. */
  onExited?: () => void;
  /** The calm hint when the toggle cannot act; defaults to the Flow toast. */
  hint?: (hint: ZenHint) => void;
}

export interface WindowZenUI {
  /** Dim the chrome and raise the HUD over the active reader. False without one. */
  enter(): boolean;
  /** Restore the chrome and drop the HUD. False when zen was off. */
  exit(): boolean;
  /** Enter or leave; returns the mode's new state. */
  toggle(): boolean;
  isActive(): boolean;
  /** A `Zotero.Notifier` "tab" event (`select` / `add` / `load` / `close`). */
  handleTabEvent(event: string, ids: readonly string[]): void;
  /** The reader tab the HUD is docked on (null while none is). */
  activeTab(): string | null;
  /** The mounted HUD's root (tests read it). */
  hudRoot(): HTMLElement | null;
  /** Leave zen and drop every listener (unload / shutdown path). */
  destroy(): void;
}

export function createWindowZenUI(options: ZenUIOptions): WindowZenUI {
  const {
    win,
    timer,
    resolveActiveTabID = resolveActiveReaderTabID,
    resolveViewRect = resolveReaderViewRect,
    resolveViewWindow = resolveReaderViewWindow,
    retryMs = LOAD_RETRY_MS,
    syncMs = SYNC_MS,
    onEntered,
    onExited,
  } = options;
  const doc = win.document;
  const root = doc.documentElement!;
  const hint =
    options.hint ??
    (() => {
      if (getPref("toastNotifications")) {
        showFlowToast({
          win,
          title: getString("zen-hint-title"),
          body: getString("zen-hint-no-reader"),
        });
      }
    });

  let active = false;
  let destroyed = false;
  /** The reader tab the HUD belongs to. */
  let tabID: string | null = null;
  let dock: HTMLElement | null = null;
  let hud: FocusHud | null = null;
  /** The view frame whose `resize` re-docks the HUD. */
  let viewWindow: Window | null = null;
  /** The bounded wait for a reader still mounting its view. */
  let syncHandle: number | null = null;
  let retryTicks = 0;

  // ------------------------------------------------------------------
  // The HUD's dock — the reading area's rect; the card sits in its corner
  // ------------------------------------------------------------------

  function position(): void {
    if (!dock || !tabID) {
      return;
    }
    const rect = resolveViewRect(win, tabID);
    if (!rect) {
      return; // momentarily unreachable — the next event re-docks
    }
    const style = dock.style;
    style.left = `${Math.round(rect.left)}px`;
    style.top = `${Math.round(rect.top)}px`;
    style.width = `${Math.round(rect.width)}px`;
    style.height = `${Math.round(rect.height)}px`;
  }

  /** Mount (or move) the HUD over a reader whose view rect resolved. */
  function dockTo(forTab: string): void {
    undock();
    tabID = forTab;
    dock = htmlEl(doc, "div", { class: "flow-hud-dock" });
    hud = createFocusHud({
      doc,
      timer,
      onExit: () => {
        exit();
      },
    });
    dock.append(hud.root);
    root.append(dock);
    position();
    // The reader's own sidebar and split view resize the view without
    // resizing the window — the view frame's `resize` is the signal.
    viewWindow = resolveViewWindow(win, forTab);
    viewWindow?.addEventListener("resize", onResize);
  }

  function undock(): void {
    viewWindow?.removeEventListener("resize", onResize);
    viewWindow = null;
    hud?.destroy();
    hud = null;
    dock?.remove();
    dock = null;
  }

  function stopSync(): void {
    if (syncHandle !== null) {
      win.clearInterval(syncHandle);
      syncHandle = null;
    }
  }

  /**
   * Mount the HUD on the current tab — now, when its view rect is
   * already there, or the moment it appears: a reader that is still
   * mounting (`#primary-view` not laid out yet) is waited for, bounded
   * like the pill's #72 budget, and the wait polls nothing after it.
   * A later `load` tab event mounts anyway.
   */
  function mount(): void {
    if (!active || !tabID || destroyed) {
      return;
    }
    if (resolveViewRect(win, tabID)) {
      stopSync();
      dockTo(tabID);
      return;
    }
    if (syncHandle === null) {
      retryTicks = Math.max(1, Math.ceil(retryMs / syncMs));
      syncHandle = win.setInterval(() => {
        if (!active || !tabID) {
          stopSync();
          return;
        }
        if (resolveViewRect(win, tabID)) {
          stopSync();
          dockTo(tabID);
          return;
        }
        retryTicks -= 1;
        if (retryTicks <= 0) {
          stopSync(); // the next resize or tab event mounts instead
        }
      }, syncMs);
    }
  }

  // ------------------------------------------------------------------
  // The exits
  // ------------------------------------------------------------------

  /** Any press on the dimmed chrome: the user is back to Zotero. */
  function onChromePress(event: Event): void {
    if (!active) {
      return;
    }
    const target = event.target as Element | null;
    if (
      target &&
      typeof target.closest === "function" &&
      target.closest(ZEN_CHROME_SELECTORS)
    ) {
      exit();
    }
  }

  /**
   * Escape leaves zen — unless something closer to the user already
   * handled it: the reader's own Escape (pdf.js closes its find bar and
   * stops the event), the popover's, the tag editor's. A bubble-phase
   * listener on the window runs after all of them, so their
   * `preventDefault()` is visible here and the key stays theirs.
   */
  function onKeydown(event: KeyboardEvent): void {
    if (!active || event.key !== "Escape" || event.defaultPrevented) {
      return;
    }
    event.preventDefault();
    exit();
  }

  function onResize(): void {
    position();
  }

  function enter(): boolean {
    if (destroyed) {
      return false;
    }
    if (active) {
      return true;
    }
    const tab = resolveActiveTabID(win);
    if (!tab) {
      hint("no-reader");
      return false;
    }
    active = true;
    tabID = tab;
    root.setAttribute(ZEN_ATTRIBUTE, "true");
    win.addEventListener("mousedown", onChromePress, true);
    win.addEventListener("keydown", onKeydown);
    win.addEventListener("resize", onResize);
    mount();
    ensureTabObserver();
    onEntered?.();
    notifyZenChange(win, true);
    return true;
  }

  function exit(): boolean {
    if (!active) {
      return false;
    }
    active = false;
    stopSync();
    undock();
    tabID = null;
    win.removeEventListener("mousedown", onChromePress, true);
    win.removeEventListener("keydown", onKeydown);
    win.removeEventListener("resize", onResize);
    root.removeAttribute(ZEN_ATTRIBUTE);
    releaseTabObserver();
    onExited?.();
    notifyZenChange(win, false);
    return true;
  }

  /**
   * A `Zotero.Notifier` "tab" event: the HUD belongs to the selected
   * reader. Another reader selected (or finished loading) moves it;
   * a non-reader tab selected — or the reader closed onto the library —
   * leaves zen, since there is nothing left to read. The same events
   * the pill manager rides (#46 item 1).
   */
  function handleTabEvent(event: string, ids: readonly string[]): void {
    if (!active || destroyed) {
      return;
    }
    if (event === "select" || event === "add" || event === "load") {
      const selected = resolveActiveTabID(win);
      if (!selected) {
        exit();
        return;
      }
      // Already docked on the selected reader: nothing to do. Otherwise
      // this is another reader selected — or the `load` of the reader
      // the HUD is still waiting for — and the HUD moves to it.
      if (selected === tabID && dock) {
        return;
      }
      stopSync();
      mountOn(selected);
      return;
    }
    if (event === "close" && tabID !== null && ids.includes(tabID)) {
      const selected = resolveActiveTabID(win);
      if (!selected) {
        exit();
        return;
      }
      stopSync();
      mountOn(selected);
    }
  }

  /** Point the HUD at a tab: dock it now, or wait for its view. */
  function mountOn(forTab: string): void {
    undock();
    tabID = forTab;
    if (resolveViewRect(win, forTab)) {
      dockTo(forTab);
    } else {
      mount();
    }
  }

  return {
    enter,
    exit,
    toggle() {
      if (active) {
        exit();
        return false;
      }
      return enter();
    },
    isActive: () => active,
    handleTabEvent,
    activeTab: () => tabID,
    hudRoot: () => hud?.root ?? null,
    destroy() {
      if (destroyed) {
        return;
      }
      exit();
      destroyed = true;
    },
  };
}

// ---------------------------------------------------------------------
// Production wiring (per main window — the registerScrollUI pattern)
// ---------------------------------------------------------------------

const _windows = new Map<Window, WindowZenUI>();

/** A window's zen state changed — the open popover's chip re-renders. */
type ZenListener = (win: Window, active: boolean) => void;
const _listeners = new Set<ZenListener>();

function notifyZenChange(win: Window, active: boolean): void {
  for (const listener of _listeners) {
    listener(win, active);
  }
}

/**
 * Observe zen changes in every window (the popover's chip, which must
 * re-render the moment the shortcut or the HUD — not the chip itself —
 * flips the mode). Returns the unsubscribe function.
 */
export function onZenChange(listener: ZenListener): () => void {
  _listeners.add(listener);
  return () => {
    _listeners.delete(listener);
  };
}

/** Structural view of `Zotero.Notifier` (feature-detected, §5). */
interface NotifierLike {
  registerObserver?: (
    observer: {
      notify(event: string, type: string, ids: string[]): void;
    },
    types: string[],
    id: string,
  ) => string;
  unregisterObserver?: (id: string) => void;
}

/**
 * The `Zotero.Notifier` "tab" observer, registered with the first window
 * that enters zen and released when the last one leaves — zero work
 * while nobody is in zen. A second observer next to the pill manager's
 * keeps the two modules independent.
 */
let tabObserverID: string | null = null;

function ensureTabObserver(): void {
  if (tabObserverID !== null) {
    return;
  }
  const notifier = (Zotero as unknown as { Notifier?: NotifierLike }).Notifier;
  if (typeof notifier?.registerObserver !== "function") {
    return;
  }
  tabObserverID = notifier.registerObserver(
    {
      notify(event, type, ids) {
        if (type !== "tab") {
          return;
        }
        for (const ui of _windows.values()) {
          ui.handleTabEvent(event, ids);
        }
      },
    },
    ["tab"],
    `${addon.data.config.addonID}:zen-tabs`,
  );
}

function releaseTabObserver(): void {
  if (tabObserverID === null) {
    return;
  }
  if ([..._windows.values()].some((ui) => ui.isActive())) {
    return; // another window is still in zen
  }
  try {
    (
      Zotero as unknown as { Notifier?: NotifierLike }
    ).Notifier?.unregisterObserver?.(tabObserverID);
  } catch {
    // already unregistered by Zotero (shutdown)
  }
  tabObserverID = null;
}

export interface ZenUIHooks {
  /** Zen turned on in this window (the toolbar closes its popover). */
  onEntered?: () => void;
  /** Zen turned off in this window. */
  onExited?: () => void;
}

/** Mount zen mode in a main window (onMainWindowLoad). */
export function registerZenUI(
  win: _ZoteroTypes.MainWindow,
  hooks: ZenUIHooks = {},
): void {
  if (_windows.has(win)) {
    return;
  }
  const timer = addon.api.timer;
  if (!timer) {
    ztoolkit.log("Timer engine missing; skipping zen UI registration.");
    return;
  }
  _windows.set(win, createWindowZenUI({ win, timer, ...hooks }));
}

/** Remove one window's zen UI (onMainWindowUnload). */
export function unregisterZenUI(win: Window): void {
  _windows.get(win)?.destroy();
  _windows.delete(win);
  releaseTabObserver();
}

/** Leave zen in every window and drop the tab observer (onShutdown). */
export function unregisterAllZenUI(): void {
  for (const [win] of [..._windows]) {
    unregisterZenUI(win);
  }
}

/** Enter zen in a window (the popover's chip, the API). */
export function enterZenForWindow(win: Window): boolean {
  return _windows.get(win)?.enter() ?? false;
}

/** Leave zen in a window (the API). */
export function exitZenForWindow(win: Window): boolean {
  return _windows.get(win)?.exit() ?? false;
}

/** The zen shortcut's action: toggle the window that received the key. */
export function toggleZenForWindow(win: Window): boolean {
  return _windows.get(win)?.toggle() ?? false;
}

/** Whether a window is in zen mode (the popover's chip reads it). */
export function isZenActive(win: Window): boolean {
  return _windows.get(win)?.isActive() ?? false;
}

/** The surface exposed as `Zotero.Flow.api.zen` (the console, the live suite). */
export interface ZenHost {
  toggle(win: Window): boolean;
  enter(win: Window): boolean;
  exit(win: Window): boolean;
  isActive(win: Window): boolean;
}

export const zenHost: ZenHost = {
  toggle: toggleZenForWindow,
  enter: enterZenForWindow,
  exit: exitZenForWindow,
  isActive: isZenActive,
};

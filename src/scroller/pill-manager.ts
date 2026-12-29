import {
  formatShortcutDisplay,
  getScrollPresets,
  getScrollSpeedFor,
  parseShortcutPref,
  setScrollSpeedFor,
} from "../store/prefs";
import type { ScrollerService } from "./scroller-service";
import {
  createScrollPill,
  PILL_HEIGHT_PX,
  type ScrollPill,
  type ScrollPillHost,
} from "./pill";
import type { ScrollDirection, ScrollStatus } from "./controller";

/**
 * The per-window binding between the scroll engine and its UI (FR-10 /
 * #16): one pill per window, mounted into the window's document and
 * positioned over the active reader's iframe — floating bottom-center
 * of the reader pane, exactly where §2.3 draws it.
 *
 * Activation (§2.1): the `shortcutScroll` keyset key and the
 * reader-toolbar button (registered by `reader-toolbar.ts`) both land
 * in `toggleScrollForWindow` / `toggleScrollForTab`. While a pill is
 * open, a 250 ms sync keeps it honest with the engine (it catches the
 * end-of-run drop and repositions on sidebar/pane resizes) and stops
 * the moment the pill closes — zero timers while idle (§8). While a
 * run is live, `Alt+↑/↓` steps the speed ±5 and `Alt+←/→` flips the
 * direction — one capture-phase listener on the main window, inert
 * unless this window has a live run (keyboard events from the reader
 * iframe reach the chrome window in the same process).
 *
 * `createWindowScrollUI` is the testable core (the
 * `createWindowShortcuts` pattern): every reader-facing seam — the
 * active tab, the reader's on-screen rect, the reader type behind the
 * per-type speed pref — is injectable, and the production wrappers
 * below drive it with feature-detected adapters (§5's isolation: all
 * `Zotero_Tabs` / `Reader._iframe` / attachment-contentType access
 * lives in this file).
 */

/** The pill's sync cadence while one is mounted (§2.3 state honesty). */
const SYNC_MS = 250;

/** The px/s step for the Alt+↑/↓ speed keys (§2.1). */
const SPEED_KEY_STEP = 5;

/** The pill's bottom margin inside the reader pane. */
const PILL_BOTTOM_MARGIN_PX = 16;

/** A plain rect — production copies the iframe's numbers into it. */
export interface ReaderRect {
  left: number;
  top: number;
  width: number;
  height: number;
  bottom: number;
}

export interface WindowScrollUIOptions {
  win: _ZoteroTypes.MainWindow;
  /** The scroll engine (production: the Zotero.Flow.api.scroller singleton). */
  service: ScrollerService;
  /** The active reader tab of this window (null = no reader selected). */
  resolveActiveTabID?: (win: _ZoteroTypes.MainWindow) => string | null;
  /** The reader's on-screen rect (null = no reader / internals absent). */
  resolveReaderRect?: (
    win: _ZoteroTypes.MainWindow,
    tabID: string,
  ) => ReaderRect | null;
  /** The reader type key behind the per-type speed pref (§2.1). */
  resolveReaderType?: (tabID: string) => string;
  /** The sync cadence (default 250 ms; the suite shortens it). */
  syncMs?: number;
}

export interface WindowScrollUI {
  /** Toggle the active reader tab's scroll (the shortcut's action). */
  toggleActive(): boolean;
  /** Toggle a specific reader tab (the reader-toolbar button). */
  toggleTab(tabID: string): boolean;
  /** The pill's tab, while one is mounted (tests read it). */
  activePillTab(): string | null;
  /** Drop the pill, listeners and timers (unload / shutdown path). */
  destroy(): void;
}

export function createWindowScrollUI(
  options: WindowScrollUIOptions,
): WindowScrollUI {
  const {
    win,
    service,
    resolveActiveTabID = defaultResolveActiveTabID,
    resolveReaderRect = defaultResolveReaderRect,
    resolveReaderType = defaultResolveReaderType,
    syncMs = SYNC_MS,
  } = options;
  const doc = win.document;

  let tabID: string | null = null;
  let pill: ScrollPill | null = null;
  let syncHandle: number | null = null;
  let destroyed = false;

  /** The pill's host — every command lands on this window's tab. */
  function host(): ScrollPillHost {
    const currentTab = tabID ?? "";
    return {
      status(): ScrollStatus | "ended" | null {
        if (!pill || currentTab !== tabID) {
          return null;
        }
        const status = service.getStatus(currentTab);
        if (status !== null) {
          return status;
        }
        // No controller: the run either completed (the service dropped
        // it at the document edge) or the reader is gone. The reader's
        // own rect tells them apart — §2.3's end state vs unmount.
        return resolveReaderRect(win, currentTab) ? "ended" : null;
      },
      getSpeed(): number {
        return (
          service.getController(currentTab)?.getSpeed() ??
          getScrollSpeedFor(resolveReaderType(currentTab))
        );
      },
      setSpeed(px: number): void {
        // The per-type memory persists even without a live controller
        // (an ended run's edit seeds the restart, §2.1's persistence).
        setScrollSpeedFor(resolveReaderType(currentTab), px);
        service.setSpeed(currentTab, px);
      },
      getDirection(): ScrollDirection {
        return service.getController(currentTab)?.getDirection() ?? "down";
      },
      setDirection(direction: ScrollDirection): void {
        service.setDirection(currentTab, direction);
      },
      toggle(): "started" | "resumed" | "paused" | false {
        return service.toggle(currentTab);
      },
      close(): void {
        service.stop(currentTab);
        closePill();
      },
    };
  }

  /** The human form of the resume shortcut for the paused hint. */
  function resumeKeyHint(): string {
    const spec = parseShortcutPref("shortcutScroll");
    return spec ? formatShortcutDisplay(spec, Boolean(Zotero.isMac)) : "";
  }

  function closePill(): void {
    if (syncHandle !== null) {
      win.clearInterval(syncHandle);
      syncHandle = null;
    }
    pill?.destroy();
    pill = null;
    tabID = null;
  }

  /** Anchor the pill bottom-center over the reader's on-screen rect. */
  function position(): void {
    if (!pill || !tabID) {
      return;
    }
    const rect = resolveReaderRect(win, tabID);
    if (!rect) {
      return; // momentarily unreachable (reader reload) — sync decides
    }
    pill.root.style.left = `${Math.round(rect.left + rect.width / 2)}px`;
    pill.root.style.top = `${Math.round(
      rect.bottom - PILL_BOTTOM_MARGIN_PX - PILL_HEIGHT_PX - pill.getLift(),
    )}px`;
  }

  /**
   * The effective status the pill renders: the engine's, or the
   * synthetic "ended" when the run completed and the service dropped
   * its controller while the reader is still on screen.
   */
  function effectiveStatus(forTab: string): ScrollStatus | "ended" | null {
    const status = service.getStatus(forTab);
    if (status !== null) {
      return status;
    }
    return resolveReaderRect(win, forTab) ? "ended" : null;
  }

  /** The 250 ms honesty tick: render, reposition, unmount when gone. */
  function sync(): void {
    if (!pill || !tabID || destroyed) {
      return;
    }
    // §3.1/§3.4 (no cross-tab scrolling): the pill belongs to the selected
    // reader tab. When another tab is selected, the run pauses and the pill
    // unmounts; the shortcut re-attaches on return (a fresh toggle resumes
    // the paused controller wherever the reader was left).
    if (resolveActiveTabID(win) !== tabID) {
      service.pause(tabID);
      closePill();
      return;
    }
    if (pill.root.getAttribute("data-flow-pill-state") === "unavailable") {
      // A reader without a scroll container has nothing to track —
      // the pill waits for close or the next toggle.
      return;
    }
    if (effectiveStatus(tabID) === null) {
      // The reader itself is gone — unmount quietly (§3.3).
      closePill();
      return;
    }
    pill.sync();
    position();
  }

  /** §2.1's live keys: Alt+↑/↓ speed ±5, Alt+←/→ direction. */
  function onKeydown(event: Event): void {
    if (!pill || !tabID || destroyed) {
      return;
    }
    if (pill.root.getAttribute("data-flow-pill-state") === "unavailable") {
      return;
    }
    const key = event as KeyboardEvent;
    if (!key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) {
      return;
    }
    let handled = true;
    switch (key.key) {
      case "ArrowUp":
        host().setSpeed(host().getSpeed() + SPEED_KEY_STEP);
        break;
      case "ArrowDown":
        host().setSpeed(host().getSpeed() - SPEED_KEY_STEP);
        break;
      case "ArrowRight":
        host().setDirection("down");
        break;
      case "ArrowLeft":
        host().setDirection("up");
        break;
      default:
        handled = false;
        break;
    }
    if (handled) {
      key.preventDefault();
      key.stopPropagation();
      pill.markInteraction();
      pill.sync();
    }
  }

  function openPill(forTab: string): void {
    if (pill && tabID && tabID !== forTab) {
      // The pill moves to another reader: the previous run pauses (§3.4).
      service.pause(tabID);
    }
    closePill();
    tabID = forTab;
    const readerType = resolveReaderType(forTab);
    const speed = getScrollSpeedFor(readerType);
    const started = service.start(forTab);
    if (started) {
      // §2.1: the reader type starts at its remembered speed (the
      // service's default-speed path covers the unset case, this makes
      // a remembered one explicit).
      service.setSpeed(forTab, speed);
    }
    pill = createScrollPill({
      doc,
      host: host(),
      presets: getScrollPresets(),
      resumeKey: resumeKeyHint(),
      unavailable: !started,
    });
    doc.documentElement!.appendChild(pill.root);
    position();
    pill.sync();
    // An unavailable reader has nothing to sync — the pill idles until
    // its close (or the next toggle) collects it.
    if (started) {
      syncHandle = win.setInterval(sync, syncMs);
    }
  }

  function toggleTab(forTab: string): boolean {
    if (destroyed) {
      return false;
    }
    if (pill && tabID === forTab) {
      const result = service.toggle(forTab);
      pill.sync();
      return result !== false;
    }
    openPill(forTab);
    return true;
  }

  function toggleActive(): boolean {
    const active = resolveActiveTabID(win);
    if (!active) {
      return false; // no reader selected — the shortcut stays quiet
    }
    return toggleTab(active);
  }

  function onResize(): void {
    position();
  }

  win.addEventListener("keydown", onKeydown, true);
  win.addEventListener("resize", onResize);

  return {
    toggleActive,
    toggleTab,
    activePillTab: () => tabID,
    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      closePill();
      win.removeEventListener("keydown", onKeydown, true);
      win.removeEventListener("resize", onResize);
    },
  };
}

// ---------------------------------------------------------------------
// Production adapters — §5's isolation (Zotero internals live here)
// ---------------------------------------------------------------------

/** Structural view of the tab strip the active-tab adapter reads. */
interface TabsLike {
  selectedType?: string;
  selectedID?: string;
}

/** The window's selected reader tab, or null when none is (§3.1). */
function defaultResolveActiveTabID(
  win: _ZoteroTypes.MainWindow,
): string | null {
  const tabs = (win as Window & { Zotero_Tabs?: TabsLike }).Zotero_Tabs;
  if (tabs?.selectedType === "reader" && typeof tabs.selectedID === "string") {
    return tabs.selectedID;
  }
  return null;
}

/** The reader iframe's on-screen rect (the pill's anchor). */
function defaultResolveReaderRect(
  win: _ZoteroTypes.MainWindow,
  tabID: string,
): ReaderRect | null {
  void win; // the reader resolves globally by tab id, like item-link
  try {
    const reader = (
      Zotero as unknown as {
        Reader?: { getByTabID?: (tabID: string) => unknown };
      }
    ).Reader?.getByTabID?.(tabID);
    const rect = (
      reader as { _iframe?: Element } | undefined
    )?._iframe?.getBoundingClientRect();
    if (!rect) {
      return null;
    }
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      bottom: rect.bottom,
    };
  } catch {
    return null;
  }
}

/**
 * The reader type behind the per-type speed pref (§2.1: PDF / EPUB /
 * snapshot each remember their last speed): the attachment's content
 * type, feature-detected end to end. Unresolvable → "pdf" (the only
 * type #16 ships; EPUB/snapshot keys arrive with #18).
 */
function defaultResolveReaderType(tabID: string): string {
  try {
    const reader = (
      Zotero as unknown as {
        Reader?: { getByTabID?: (tabID: string) => unknown };
      }
    ).Reader?.getByTabID?.(tabID);
    const itemID = (reader as { itemID?: number; _itemID?: number } | undefined)
      ?.itemID;
    const attachment = (
      Zotero as unknown as {
        Items?: { get?: (id: number) => unknown };
      }
    ).Items?.get?.(itemID ?? -1) as
      { attachmentContentType?: string } | undefined;
    const contentType = attachment?.attachmentContentType;
    if (contentType === "application/epub+zip") {
      return "epub";
    }
    if (contentType === "text/html") {
      return "snapshot";
    }
    return "pdf"; // the PDF case and every unresolvable one (#18 refines)
  } catch {
    return "pdf";
  }
}

// ---------------------------------------------------------------------
// Production wiring (per main window, the registerTimerUI pattern)
// ---------------------------------------------------------------------

const _windows = new Map<Window, WindowScrollUI>();

/** Mount the scroll UI in a main window (onMainWindowLoad). */
export function registerScrollUI(win: _ZoteroTypes.MainWindow): void {
  if (_windows.has(win)) {
    return;
  }
  const service = addon.api.scroller;
  if (!service) {
    ztoolkit.log("Scroll engine missing; skipping scroll UI registration.");
    return;
  }
  _windows.set(win, createWindowScrollUI({ win, service }));
}

/** The shortcutScroll keyset action + the reader-toolbar button. */
export function toggleScrollForWindow(win: _ZoteroTypes.MainWindow): void {
  _windows.get(win)?.toggleActive();
}

/** The reader-toolbar button's action (it knows its own tab). */
export function toggleScrollForTab(
  win: _ZoteroTypes.MainWindow,
  tabID: string,
): void {
  _windows.get(win)?.toggleTab(tabID);
}

/** Remove one window's scroll UI (onMainWindowUnload). */
export function unregisterScrollUI(win: Window): void {
  _windows.get(win)?.destroy();
  _windows.delete(win);
}

/** Remove every window's scroll UI (onShutdown). */
export function unregisterAllScrollUI(): void {
  for (const [win] of [..._windows]) {
    unregisterScrollUI(win);
  }
}

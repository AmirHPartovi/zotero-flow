import {
  formatShortcutDisplay,
  getPref,
  getScrollPresets,
  getScrollSpeedFor,
  parseShortcutPref,
  setPref,
  setScrollSpeedFor,
} from "../store/prefs";
import { epubFlowModeOf, resolveViewDocument } from "./containers";
import type { ScrollerService } from "./scroller-service";
import {
  createScrollPill,
  type PillUnavailableReason,
  type ScrollPill,
  type ScrollPillHost,
} from "./pill";
import type { ScrollDirection, ScrollStatus } from "./controller";

/**
 * The per-window binding between the scroll engine and its UI (FR-10 /
 * #16): one pill per window, mounted into the window's document and
 * docked over the active reader's on-screen rect — the island floats
 * bottom-center of that rect, exactly where §2.3 draws it, and the dock
 * clips it as it sinks behind the reader's bottom edge when collapsed.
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
 * The FR-11 tie: the autopilot asks `pauseAllRuns` when a focus
 * interval ends, and the pill then says its run was paused with the
 * timer (`pausedByTimer`) until the user or the autopilot starts it
 * again.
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
  /**
   * The reader's flow mode (§3.2's EPUB row, #18): `"paginated"` while
   * an EPUB lays its text out in columns (nothing scrolls until the
   * reader switches to Scrolled), `"scrolled"` or undefined otherwise.
   */
  resolveFlowMode?: (tabID: string) => string | undefined;
  /** The sync cadence (default 250 ms; the suite shortens it). */
  syncMs?: number;
}

export interface WindowScrollUI {
  /** Toggle the active reader tab's scroll (the shortcut's action). */
  toggleActive(): boolean;
  /** Toggle a specific reader tab (the reader-toolbar button). */
  toggleTab(tabID: string): boolean;
  /** A `Zotero.Notifier` "tab" event (`select` / `close`) for this window. */
  handleTabEvent(event: string, ids: readonly string[]): void;
  /**
   * Start (or resume) scrolling the active reader — the autopilot's
   * follow command (FR-11 / #19). False when no reader is selected.
   */
  startActive(): boolean;
  /** Pause the active reader's run (the autopilot's break command). */
  pauseActive(): void;
  /**
   * Pause every live run of the service (FR-11's always-on tie: a
   * focus interval ended) — the pill then names the timer as the cause.
   */
  pauseAllRuns(): void;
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
    resolveFlowMode = defaultResolveFlowMode,
    syncMs = SYNC_MS,
  } = options;
  const doc = win.document;

  let tabID: string | null = null;
  let pill: ScrollPill | null = null;
  let syncHandle: number | null = null;
  let destroyed = false;
  /** Why the mounted pill is unavailable (#18); null while it scrolls. */
  let unavailableReason: PillUnavailableReason | null = null;
  /** The mounted run was paused by the focus timer ending (FR-11). */
  let pausedByTimer = false;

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
        pausedByTimer = false; // a manual toggle is the user's own call
        // #47: a fresh controller (the play after the document edge) is
        // seeded with the reader type's remembered speed, never the
        // global default.
        return service.toggle(
          currentTab,
          getScrollSpeedFor(resolveReaderType(currentTab)),
        );
      },
      close(): void {
        service.stop(currentTab);
        closePill();
      },
      autopilot(): boolean {
        // §2.3's status line: "autopilot · following the timer" (FR-11).
        return getPref("autopilot");
      },
      pausedByTimer(): boolean {
        return pausedByTimer;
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
    unavailableReason = null;
    pausedByTimer = false;
  }

  /**
   * Dock the pill over the reader's on-screen rect: the dock is the
   * rect, and the island centers inside it (bottom-center, §2.3).
   */
  function position(): void {
    if (!pill || !tabID) {
      return;
    }
    const rect = resolveReaderRect(win, tabID);
    if (!rect) {
      return; // momentarily unreachable (reader reload) — sync decides
    }
    const style = pill.root.style;
    style.left = `${Math.round(rect.left)}px`;
    style.top = `${Math.round(rect.top)}px`;
    style.width = `${Math.round(rect.width)}px`;
    style.height = `${Math.round(rect.height)}px`;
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
      // the pill waits for close or the next toggle. A paginated EPUB
      // is the one case with a known way out (#18): the moment the
      // reader switches to Scrolled, the container appears and the
      // command that opened the pill completes itself.
      if (unavailableReason === "paginated" && service.start(tabID)) {
        openPill(tabID);
      }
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
    unavailableReason =
      !started && resolveFlowMode(forTab) === "paginated" ? "paginated" : null;
    if (started) {
      // §2.1: the reader type starts at its remembered speed (the
      // service's default-speed path covers the unset case, this makes
      // a remembered one explicit).
      service.setSpeed(forTab, speed);
    }
    pausedByTimer = false;
    pill = createScrollPill({
      doc,
      host: host(),
      presets: getScrollPresets(),
      resumeKey: resumeKeyHint(),
      unavailable: !started,
      unavailableReason,
      // The island opens the way the user last left it (the remembered
      // collapsed state); the pref is written back on every change.
      collapsed: getPref("scrollPillCollapsed"),
      onCollapseChange: (collapsed) =>
        setPref("scrollPillCollapsed", collapsed),
    });
    doc.documentElement!.appendChild(pill.root);
    position();
    pill.sync();
    // An unavailable reader has nothing to sync — the pill idles until
    // its close (or the next toggle) collects it — unless the cause is
    // a paginated EPUB, whose sync watches for the switch to Scrolled.
    if (started || unavailableReason !== null) {
      syncHandle = win.setInterval(sync, syncMs);
    }
  }

  function toggleTab(forTab: string): boolean {
    if (destroyed) {
      return false;
    }
    if (pill && tabID === forTab) {
      // #47: the ended → play path creates a controller inside the
      // service; hand it the remembered speed like openPill does.
      pausedByTimer = false; // the shortcut / toolbar is the user's call
      const result = service.toggle(
        forTab,
        getScrollSpeedFor(resolveReaderType(forTab)),
      );
      pill.sync();
      return result !== false;
    }
    openPill(forTab);
    return true;
  }

  /**
   * A `Zotero.Notifier` "tab" event for this window (#46 item 1):
   * `select` with another tab selected pauses this reader's run and
   * unmounts the pill at once (the 250 ms sync stays as the fallback);
   * `close` of a reader tab drops its controller and watcher eagerly
   * instead of waiting for the next sweep.
   */
  function handleTabEvent(event: string, ids: readonly string[]): void {
    if (destroyed) {
      return;
    }
    if (event === "select") {
      // No cross-tab scrolling: everything but the newly selected tab
      // pauses (a controller without a pill is one left paused by an
      // earlier switch — pausing it again is a no-op).
      for (const live of service.liveTabs()) {
        if (!ids.includes(live)) {
          service.pause(live);
        }
      }
      if (pill && tabID && !ids.includes(tabID)) {
        closePill();
      }
      return;
    }
    if (event === "close") {
      for (const id of ids) {
        service.stop(id);
      }
      if (pill && tabID && ids.includes(tabID)) {
        closePill();
      }
    }
  }

  function toggleActive(): boolean {
    const active = resolveActiveTabID(win);
    if (!active) {
      return false; // no reader selected — the shortcut stays quiet
    }
    return toggleTab(active);
  }

  /**
   * The autopilot's follow command (#19): a running focus interval
   * scrolls the active reader. A pill already open on it resumes if
   * paused; otherwise the pill opens (and the run starts) there. A
   * reader without a scroll container mounts the unavailable pill, which
   * the next sync leaves alone.
   */
  function startActive(): boolean {
    if (destroyed) {
      return false;
    }
    const active = resolveActiveTabID(win);
    if (!active) {
      return false;
    }
    if (pill && tabID === active) {
      if (service.getStatus(active) === "paused") {
        service.resume(active);
      }
      pausedByTimer = false;
      pill.sync();
      return true;
    }
    return toggleTab(active);
  }

  /** The autopilot's pause command (#19): the active reader's run pauses. */
  function pauseActive(): void {
    if (destroyed || !pill || !tabID) {
      return;
    }
    service.pause(tabID);
    pausedByTimer = service.getStatus(tabID) === "paused";
    pill.sync();
  }

  /**
   * FR-11's always-on tie: a focus interval ended, so every live run
   * pauses — the ones without a pill too (API-started runs). The
   * mounted pill then names the timer as the cause of its pause.
   */
  function pauseAllRuns(): void {
    if (destroyed) {
      return;
    }
    for (const live of service.liveTabs()) {
      service.pause(live);
    }
    pausedByTimer =
      pill !== null && tabID !== null && service.getStatus(tabID) === "paused";
    pill?.sync();
  }

  function onResize(): void {
    position();
  }

  win.addEventListener("keydown", onKeydown, true);
  win.addEventListener("resize", onResize);

  return {
    toggleActive,
    toggleTab,
    handleTabEvent,
    startActive,
    pauseActive,
    pauseAllRuns,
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
 * type, feature-detected end to end. Unresolvable → "pdf" (the
 * per-type memory is a convenience, never a correctness boundary — an
 * unknown attachment simply shares the PDF's remembered speed).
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
    return "pdf"; // the PDF case and every unresolvable one
  } catch {
    return "pdf";
  }
}

/**
 * The reader's flow mode (§3.2's EPUB row, #18): Zotero's `Reader`
 * exposes `flowMode` on EPUB readers (`"paginated"` by default — the
 * text lays out in columns behind `overflow: hidden`; `"scrolled"`
 * once the reader's View ▸ Scrolled is chosen) and `undefined` on every
 * other type. Feature-detected: absent internals read as undefined.
 */
function defaultResolveFlowMode(tabID: string): string | undefined {
  try {
    const reader = (
      Zotero as unknown as {
        Reader?: { getByTabID?: (tabID: string) => unknown };
      }
    ).Reader?.getByTabID?.(tabID) as
      { flowMode?: string; _iframe?: Element } | undefined;
    if (typeof reader?.flowMode === "string") {
      return reader.flowMode;
    }
    // The reader reports `flowMode` through debounced view stats — in
    // the first moments after an EPUB opens it is still undefined. The
    // content body's flow class is the synchronous truth.
    const readerDoc =
      (reader?._iframe as HTMLIFrameElement | undefined)?.contentDocument ??
      null;
    if (!readerDoc) {
      return undefined;
    }
    return epubFlowModeOf(resolveViewDocument(readerDoc).doc);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------
// Production wiring (per main window, the registerTimerUI pattern)
// ---------------------------------------------------------------------

const _windows = new Map<Window, WindowScrollUI>();

/**
 * #46 item 1 (ARCHITECTURE §7 risk 2): the `Zotero.Notifier` "tab"
 * observer. Zotero's own reader listens to exactly these events
 * (`select` / `close`) in `Zotero.Reader`'s observer, so the pill
 * manager reacts to a tab switch or close the moment it happens; the
 * 250 ms sync stays as the belt-and-braces fallback (repositioning, a
 * reader reload that fires no tab event). One observer for every
 * window, registered with the first window's scroll UI and dropped on
 * shutdown — zero work while idle.
 */
let tabObserverID: string | null = null;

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

function ensureTabObserver(): void {
  if (tabObserverID !== null) {
    return;
  }
  const notifier = (Zotero as unknown as { Notifier?: NotifierLike }).Notifier;
  if (typeof notifier?.registerObserver !== "function") {
    return; // no notifier — the sync poll covers the lifecycle alone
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
    `${addon.data.config.addonID}:scroll-tabs`,
  );
}

function releaseTabObserver(): void {
  if (tabObserverID === null) {
    return;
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
  ensureTabObserver();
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

/** Remove every window's scroll UI and the tab observer (onShutdown). */
export function unregisterAllScrollUI(): void {
  for (const [win] of [..._windows]) {
    unregisterScrollUI(win);
  }
  releaseTabObserver();
}

/**
 * The autopilot's production host (FR-11 / #19): the follow and pause
 * commands fan out to every window's scroll UI, so each window's active
 * reader follows the timer. Wired in onStartup next to the engine.
 */
export function autopilotHost(): {
  isEnabled(): boolean;
  startActive(): boolean;
  pauseActive(): void;
  pauseAll(): void;
} {
  return {
    isEnabled: () => getPref("autopilot"),
    startActive: () => {
      let started = false;
      for (const ui of _windows.values()) {
        started = ui.startActive() || started;
      }
      return started;
    },
    pauseActive: () => {
      for (const ui of _windows.values()) {
        ui.pauseActive();
      }
    },
    pauseAll: () => {
      for (const ui of _windows.values()) {
        ui.pauseAllRuns();
      }
    },
  };
}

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
import type { AutopilotOutcome } from "./autopilot";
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
 * Presence (#67): the auto-scroll tab sits in every open reader, with
 * or without a Flow session — mounted collapsed (the §2.3 edge tab)
 * when a reader tab is opened or selected, or when the window
 * registers with a reader already open, and taken away when the reader
 * closes or a non-reader tab is selected. No run starts with it and
 * nothing scrolls before play; the idle tab runs no timer (§8) — tab
 * events and the window's resize reposition it. The `scrollPillAutoShow`
 * pref (default on) decides presence only.
 *
 * Activation (§2.1): the `shortcutScroll` keyset key and the
 * reader-toolbar button (registered by `reader-toolbar.ts`) both land
 * in `toggleScrollForWindow` / `toggleScrollForTab`. While a run is
 * live, a 250 ms sync keeps the pill honest with the engine (it catches
 * the end-of-run drop and repositions on sidebar/pane resizes) and
 * stops when nothing is left to track — zero timers while idle (§8).
 * While a run is live, `Alt+↑/↓` steps the speed ±5 and `Alt+←/→` flips
 * the direction — one capture-phase listener on the main window, inert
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

/**
 * How long an unavailable pill keeps retrying container detection
 * (#72): a reader whose document is still loading (pdf.js rendering,
 * a snapshot settling) has no scroll container yet, and the generic
 * "not available" state used to give up for good. Bounded, so an idle
 * pill never polls (§8): the retries stop after this long and the
 * pill waits for the next command.
 */
const LOAD_RETRY_MS = 4000;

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
  /** The container-retry budget for a loading document (#72; default 4 s). */
  retryMs?: number;
  /**
   * The autopilot's follow command (#72 — production:
   * `addon.api.autopilot.sync()`): run after the tab event that makes
   * a reader active, so a running focus interval starts scrolling the
   * newly active reader instead of waiting for the next engine event.
   * The pref decides inside the follow; the tab left behind stays
   * paused. Absent (the suite) the tab events only pause and unmount.
   */
  follow?: () => void;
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
  /**
   * #67: mount the auto-scroll tab on the window's active reader when
   * no pill is mounted (the window-registration path; tab events do it
   * themselves).
   */
  autoMountActive(): void;
  /** Drop the pill, listeners and timers (unload / shutdown path). */
  destroy(): void;
}

export function createWindowScrollUI(
  options: WindowScrollUIOptions,
): WindowScrollUI {
  const {
    win,
    service,
    resolveActiveTabID = resolveActiveReaderTabID,
    resolveReaderRect = resolveReaderFrameRect,
    resolveReaderType = defaultResolveReaderType,
    resolveFlowMode = defaultResolveFlowMode,
    syncMs = SYNC_MS,
    retryMs = LOAD_RETRY_MS,
    follow,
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
  /**
   * Container retries left for a generically unavailable pill (#72);
   * zero once the bounded wait is over.
   */
  let retryTicks = 0;
  /**
   * #67: the reader the auto-scroll tab is waiting for — its document
   * is still loading, so there is nothing to scroll yet. The wait is
   * bounded (`retryTicks`) and polls nothing once it is over.
   */
  let awaitingTab: string | null = null;
  /**
   * #67: this mount has seen a run. With no controller, a mount that
   * ran renders the end state ("Reached the end"); one that never did
   * is simply idle — the auto-mounted tab before its first play.
   */
  let sawRun = false;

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
          sawRun = true;
          return status;
        }
        // No controller: the run either completed (the service dropped
        // it at the document edge), nothing ever ran on this mount
        // (#67's idle tab), or the reader is gone. The reader's own
        // rect tells "gone" apart — §2.3's end state vs idle vs unmount.
        if (!resolveReaderRect(win, currentTab)) {
          return null;
        }
        return sawRun ? "ended" : null;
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
        const result = service.toggle(
          currentTab,
          getScrollSpeedFor(resolveReaderType(currentTab)),
        );
        // The idle tab (#67) runs no sync; a live run needs its honesty
        // tick — the play that starts one brings it back.
        ensureSync();
        return result;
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
    retryTicks = 0;
    awaitingTab = null;
    sawRun = false;
  }

  /** Start the honesty tick if none runs (a run or a wait needs it). */
  function ensureSync(): void {
    if (syncHandle === null && !destroyed) {
      syncHandle = win.setInterval(sync, syncMs);
    }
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
    return resolveReaderRect(win, forTab) ? (sawRun ? "ended" : "idle") : null;
  }

  /**
   * #67: the bounded wait for a reader whose document is still loading
   * — the auto-scroll tab appears the moment the container exists, and
   * the wait stops (timer included) after the budget.
   */
  function syncAwaitedTab(): void {
    if (awaitingTab === null) {
      return;
    }
    if (
      service.canScroll(awaitingTab) &&
      resolveActiveTabID(win) === awaitingTab &&
      getPref("scrollPillAutoShow")
    ) {
      const ready = awaitingTab;
      awaitingTab = null;
      stopSync();
      mountIdle(ready);
      return;
    }
    retryTicks -= 1;
    if (retryTicks <= 0) {
      awaitingTab = null;
      stopSync();
    }
  }

  /** Stop the honesty tick (nothing left to track). */
  function stopSync(): void {
    if (syncHandle !== null) {
      win.clearInterval(syncHandle);
      syncHandle = null;
    }
  }

  /** The 250 ms honesty tick: render, reposition, unmount when gone. */
  function sync(): void {
    if (destroyed) {
      return;
    }
    if (!pill || !tabID) {
      syncAwaitedTab();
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
      // A reader without a scroll container has nothing to track. Two
      // ways out, both "the container appeared, so the command that
      // opened the pill completes itself": a paginated EPUB switched to
      // Scrolled (#18 — watched for as long as the pill is open), and a
      // document that was still loading (#72 — retried for a bounded
      // time, then the pill waits for close or the next toggle).
      if (service.start(tabID)) {
        openPill(tabID);
        return;
      }
      if (unavailableReason !== "paginated" && retryTicks > 0) {
        retryTicks -= 1;
        if (retryTicks === 0) {
          win.clearInterval(syncHandle!);
          syncHandle = null;
        }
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
    sawRun = true;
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
    // An unavailable reader has nothing to track. A paginated EPUB
    // keeps its sync for as long as the pill is open (it watches for
    // the switch to Scrolled); a generically unavailable reader — most
    // likely still loading — retries for a bounded time only (#72),
    // then the pill idles until its close (or the next toggle).
    if (started || unavailableReason !== null) {
      ensureSync();
    } else {
      retryTicks = Math.max(1, Math.ceil(retryMs / syncMs));
      ensureSync();
    }
  }

  /**
   * #67: mount the auto-scroll tab on a reader — present in every open
   * reader, with or without a Flow session. The tab is the collapsed
   * edge tab: presence, not intrusion. No run starts, nothing scrolls,
   * and no timer runs while it idles (§8) — tab events and the window's
   * resize reposition it, and play starts the honesty tick. A reader
   * with nothing to scroll shows no tab; one whose document is still
   * loading is waited for, boundedly (`syncAwaitedTab`).
   */
  function autoMount(forTab: string): void {
    if (destroyed || pill || !getPref("scrollPillAutoShow")) {
      return;
    }
    if (!resolveReaderRect(win, forTab)) {
      return; // no reader on screen
    }
    if (!service.canScroll(forTab)) {
      if (resolveFlowMode(forTab) === "paginated") {
        return; // the known non-scrollable state — no tab
      }
      if (awaitingTab === forTab) {
        return;
      }
      awaitingTab = forTab;
      retryTicks = Math.max(1, Math.ceil(retryMs / syncMs));
      ensureSync();
      return;
    }
    mountIdle(forTab);
  }

  /** Mount the idle, collapsed tab on a reader that can scroll (#67). */
  function mountIdle(forTab: string): void {
    closePill();
    tabID = forTab;
    pill = createScrollPill({
      doc,
      host: host(),
      presets: getScrollPresets(),
      resumeKey: resumeKeyHint(),
      // Always the edge tab: the remembered raise/collapse choice
      // (`scrollPillCollapsed`) is how the shortcut opens the island,
      // and a raised island in every reader would be the intrusion the
      // "tab" wording avoids. Raising it writes the choice back as
      // before.
      collapsed: true,
      onCollapseChange: (collapsed) =>
        setPref("scrollPillCollapsed", collapsed),
    });
    doc.documentElement!.appendChild(pill.root);
    position();
    pill.sync();
    // A run that is already live on this tab (API-started, or left
    // paused by an earlier switch) is something to track: the honesty
    // tick comes back for it.
    if (service.getStatus(forTab) !== null) {
      ensureSync();
    }
  }

  /** #67: the active reader's tab, if the window shows none yet. */
  function autoMountActive(): void {
    const active = resolveActiveTabID(win);
    if (active !== null) {
      autoMount(active);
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
      pill.setCollapsed(false);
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
   * instead of waiting for the next sweep. #72: the events that make a
   * reader active — `select`, and `load` once Zotero's reader finished
   * loading a tab selected while still loading — also trigger the
   * autopilot's follow, so the newly active reader starts scrolling
   * during a running focus interval instead of waiting for the next
   * engine event.
   */
  function handleTabEvent(event: string, ids: readonly string[]): void {
    if (destroyed) {
      return;
    }
    if (event === "select" || event === "add" || event === "load") {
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
      }
      follow?.();
      // #67: the tab is present in every open reader — the newly
      // active one included, when the follow did not already open it.
      autoMountActive();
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
   * paused, or plays if nothing runs there yet; otherwise the pill
   * opens (and the run starts) there. A reader without a scroll
   * container mounts the unavailable pill, which retries the container
   * for a bounded time (#72) and then waits.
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
      const status = service.getStatus(active);
      if (status === "paused") {
        service.resume(active);
      } else if (status === null) {
        // Idle (no run yet) or unavailable (a loading document): play
        // retries the container and starts the run when it is there.
        toggleTab(active);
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
    autoMountActive,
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
//
// The reader-geometry adapters are exported for zen mode (FR-14 / #23,
// src/ui/zen.ts): its HUD docks to the same reader the pill floats over,
// so the `Zotero_Tabs` / `Reader._iframe` access stays in this one file.
// ---------------------------------------------------------------------

/** Structural view of the tab strip the active-tab adapter reads. */
interface TabsLike {
  selectedType?: string;
  selectedID?: string;
}

/** The window's selected reader tab, or null when none is (§3.1). */
export function resolveActiveReaderTabID(
  win: _ZoteroTypes.MainWindow,
): string | null {
  const tabs = (win as Window & { Zotero_Tabs?: TabsLike }).Zotero_Tabs;
  if (tabs?.selectedType === "reader" && typeof tabs.selectedID === "string") {
    return tabs.selectedID;
  }
  return null;
}

/**
 * The reader iframe's on-screen rect (the pill's anchor; the HUD's
 * fallback).
 */
export function resolveReaderFrameRect(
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
 * The reader document behind a tab — `reader.html`, reached through the
 * feature-detected `_iframeWindow` / `_iframe` — or null while the
 * reader is still mounting.
 */
function readerDocumentOf(tabID: string): Document | null {
  try {
    const reader = (
      Zotero as unknown as {
        Reader?: { getByTabID?: (tabID: string) => unknown };
      }
    ).Reader?.getByTabID?.(tabID) as
      | {
          _iframeWindow?: { document?: Document };
          _iframe?: Element;
        }
      | undefined;
    const fromWindow = reader?._iframeWindow?.document;
    if (fromWindow) {
      return fromWindow;
    }
    return (
      (reader?._iframe as HTMLIFrameElement | undefined)?.contentDocument ??
      null
    );
  } catch {
    return null;
  }
}

/**
 * The reading area's on-screen rect (FR-14 / #23 — the HUD's anchor):
 * `#primary-view` of the reader document, the view that sits below the
 * reader's own toolbar and beside its sidebar, mapped into the main
 * window's coordinates. The reader keeps its own toolbar and sidebar
 * readable in zen (they are reading chrome, not Zotero chrome), so the
 * HUD must clear both — the view's rect already does. A reader without
 * the element (a reshaped future build) falls back to its whole rect,
 * inset below the toolbar's documented height (`reader.css`:
 * `.toolbar { height: 41px }`); null when nothing is reachable yet.
 */
export function resolveReaderViewRect(
  win: _ZoteroTypes.MainWindow,
  tabID: string,
): ReaderRect | null {
  const frame = resolveReaderFrameRect(win, tabID);
  if (!frame) {
    return null;
  }
  const view = readerDocumentOf(tabID)?.querySelector("#primary-view");
  const rect = view?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    const left = frame.left + rect.left;
    const top = frame.top + rect.top;
    return {
      left,
      top,
      width: rect.width,
      height: rect.height,
      bottom: top + rect.height,
    };
  }
  const top = frame.top + READER_TOOLBAR_FALLBACK_PX;
  return {
    left: frame.left,
    top,
    width: frame.width,
    height: Math.max(0, frame.height - READER_TOOLBAR_FALLBACK_PX),
    bottom: frame.bottom,
  };
}

/** `reader.css`'s toolbar height — the fallback inset when no view element resolves. */
const READER_TOOLBAR_FALLBACK_PX = 41;

/**
 * The view frame's window (`#primary-view iframe`'s `contentWindow`) —
 * its `resize` is how the HUD learns that the reader's sidebar opened
 * or a split view moved, neither of which resizes the main window.
 * Null when the reader nests no view frame.
 */
export function resolveReaderViewWindow(
  win: _ZoteroTypes.MainWindow,
  tabID: string,
): Window | null {
  void win; // the reader resolves globally by tab id
  const doc = readerDocumentOf(tabID);
  if (!doc) {
    return null;
  }
  const frame = doc.querySelector(
    "#primary-view iframe",
  ) as HTMLIFrameElement | null;
  return frame?.contentWindow ?? null;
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
  const follow = (): AutopilotOutcome =>
    addon.api.autopilot?.sync() ?? "disabled";
  _windows.set(win, createWindowScrollUI({ win, service, follow }));
  ensureTabObserver();
  // #72: the window registers after the autopilot's startup sync (the
  // usual order), so a focus interval that is already running must
  // follow here — the startup sync found no window to scroll. #67: a
  // reader already open at startup gets its tab.
  follow();
  _windows.get(win)?.autoMountActive();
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

import { config } from "../../package.json";
import { openLinkedItem } from "../link/item-link";
import { createStatsSource, type StatsSource } from "../stats/source";
import { getString } from "../utils/locale";
import { createStatsView, type StatsViewUI } from "./stats-view";

/**
 * The statistics dashboard's per-window host (FR-12 / #20): the
 * window-level overlay the view renders into (a dimmed backdrop, the
 * dialog centered on top), its stylesheet, its keyboard (Escape closes;
 * the view's few controls keep Tab order natural) and the Tools-menu
 * item that opens it.
 * One record per main window, built lazily on first open, torn down
 * on unload and on shutdown — the toolbar/popover split again: the
 * view is pure DOM, this module owns everything that needs a window.
 *
 * Opened from the popover's header button (`toolbar.ts` wires
 * `toggleStatsPanel`) and from Tools ▸ "Zotero Flow Statistics".
 */

const STYLESHEET_HREF = `chrome://${config.addonRef}/content/stats.css`;
/** The token sheet the dashboard composes (styles.css). */
const BASE_STYLESHEET_HREF = `chrome://${config.addonRef}/content/styles.css`;
const MENU_ID = `${config.addonRef}-menu-stats`;

/** Per-window record so every surface cleans up on unload/shutdown. */
interface WindowPanel {
  win: _ZoteroTypes.MainWindow;
  source: StatsSource | null;
  /** The backdrop while the dashboard is open (null = closed). */
  backdrop: HTMLElement | null;
  /** The view, built on first open and reused across opens. */
  view: StatsViewUI | null;
  menuItem: Element | null;
  stylesheets: ProcessingInstruction[];
  /** The element to return focus to on close. */
  previouslyFocused: Element | null;
  onKeyDown: (event: KeyboardEvent) => void;
}

const _windows = new Map<Window, WindowPanel>();

/**
 * Register the dashboard in a main window: the stylesheet and the
 * Tools-menu item. Multi-window safe — the first open builds the view.
 */
export function registerStatsPanel(win: _ZoteroTypes.MainWindow): void {
  if (_windows.has(win)) {
    return;
  }
  const doc = win.document;
  // Heal the pathological reload case (module state lost, DOM kept).
  doc.getElementById(MENU_ID)?.remove();
  // Only the sheets this call inserts are ours to remove later.
  const stylesheets = [BASE_STYLESHEET_HREF, STYLESHEET_HREF]
    .map((href) => injectStylesheet(doc, href))
    .filter((sheet): sheet is ProcessingInstruction => sheet !== null);
  const record: WindowPanel = {
    win,
    source: createSource(),
    backdrop: null,
    view: null,
    menuItem: null,
    stylesheets,
    previouslyFocused: null,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Escape" && record.backdrop) {
        event.preventDefault();
        event.stopPropagation();
        closeStatsPanel(win);
      }
    },
  };
  record.menuItem = addMenuItem(win, () => toggleStatsPanel(win));
  _windows.set(win, record);
}

/** The production source over the session service (null = no engine yet). */
function createSource(): StatsSource | null {
  const session = addon.api.session;
  if (!session) {
    return null;
  }
  return createStatsSource(session);
}

/** Remove one window's dashboard surfaces (onMainWindowUnload). */
export function unregisterStatsPanel(win: Window): void {
  const record = _windows.get(win);
  if (!record) {
    return;
  }
  closeStatsPanel(win);
  record.menuItem?.remove();
  for (const sheet of record.stylesheets) {
    sheet.remove();
  }
  _windows.delete(win);
}

/** Every window's dashboard surfaces (the shutdown path). */
export function unregisterAllStatsPanels(): void {
  for (const win of [..._windows.keys()]) {
    unregisterStatsPanel(win);
  }
}

/** Whether the dashboard is on screen in `win`. */
export function isStatsPanelOpen(win: Window): boolean {
  return _windows.get(win)?.backdrop !== null && _windows.has(win);
}

/**
 * Open (or close) the dashboard in a window — the popover header
 * button and the Tools-menu item both land here. A no-op when the
 * window has no dashboard (the session service was missing at
 * registration time).
 */
export function toggleStatsPanel(win: Window): void {
  if (isStatsPanelOpen(win)) {
    closeStatsPanel(win);
    return;
  }
  openStatsPanel(win);
}

function openStatsPanel(win: Window): void {
  const record = _windows.get(win);
  if (!record || record.backdrop) {
    return;
  }
  const doc = record.win.document;
  if (!record.view) {
    record.view = createStatsView({
      doc,
      source: record.source,
      onClose: () => closeStatsPanel(win),
      // An item row (#21) opens its item the way the log view does
      // (#12's resolution: the reader tab, else the library selection)
      // and the dashboard makes room for it.
      onOpenItem: (key) => {
        void openLinkedItem(key, record.win);
        closeStatsPanel(win);
      },
    });
  }
  record.previouslyFocused = doc.activeElement;
  const backdrop = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  backdrop.className = "flow-stats-backdrop";
  backdrop.setAttribute("data-flow-stats-backdrop", "true");
  backdrop.append(record.view.view);
  // A click on the dimmed layer itself (not the dialog) closes.
  backdrop.addEventListener("click", (event: Event) => {
    if (event.target === backdrop) {
      closeStatsPanel(win);
    }
  });
  backdrop.addEventListener("keydown", record.onKeyDown, true);
  doc.documentElement!.appendChild(backdrop);
  record.backdrop = backdrop;
  void record.view.sync();
  record.view.focus();
}

function closeStatsPanel(win: Window): void {
  const record = _windows.get(win);
  if (!record || !record.backdrop) {
    return;
  }
  record.backdrop.remove();
  record.backdrop = null;
  const target = record.previouslyFocused;
  record.previouslyFocused = null;
  if (target && target.isConnected) {
    (target as HTMLElement).focus?.();
  }
}

/**
 * The host surface exposed as `Zotero.Flow.api.stats` (ARCHITECTURE
 * §3): the live suite drives the production instance through it, and
 * it is the console's way to open the dashboard.
 */
export interface StatsPanelHost {
  /** Open or close the dashboard in a window. */
  toggle(win: Window): void;
  /** Whether the dashboard is on screen in a window. */
  isOpen(win: Window): boolean;
  /** Register a main window (the startup/unload path). */
  register(win: _ZoteroTypes.MainWindow): void;
  /** Tear every window down (the shutdown path). */
  unregisterAll(): void;
}

export const statsPanelHost: StatsPanelHost = {
  toggle: toggleStatsPanel,
  isOpen: isStatsPanelOpen,
  register: registerStatsPanel,
  unregisterAll: unregisterAllStatsPanels,
};

/**
 * The Tools-menu item (createXULElement, feature-detected): appended
 * to the Tools popup; its `command` event opens the dashboard.
 */
function addMenuItem(
  win: _ZoteroTypes.MainWindow,
  onOpen: () => void,
): Element | null {
  const doc = win.document;
  if (typeof doc.createXULElement !== "function") {
    return null;
  }
  const popup =
    doc.getElementById("menu_Tools")?.querySelector("menupopup") ??
    doc.getElementById("menu_ToolsPopup");
  if (!popup) {
    return null;
  }
  const item = doc.createXULElement("menuitem");
  item.setAttribute("id", MENU_ID);
  item.setAttribute("label", getString("stats-menu-label"));
  item.addEventListener("command", onOpen);
  popup.append(item);
  return item;
}

/**
 * Inject a plugin stylesheet ahead of the root element unless the
 * window already carries it — Zotero ships its own leading PIs, so
 * scan all of them before deciding. Returns the PI (existing or new).
 */
function injectStylesheet(
  doc: Document,
  href: string,
): ProcessingInstruction | null {
  let node = doc.firstChild;
  while (node && node !== doc.documentElement) {
    if (
      node.nodeType === 7 /* Node.PROCESSING_INSTRUCTION_NODE */ &&
      node.nodeValue?.includes(href)
    ) {
      return null; // already there (the toolbar's) — not ours to remove
    }
    node = node.nextSibling;
  }
  const pi = doc.createProcessingInstruction(
    "xml-stylesheet",
    `href="${href}" type="text/css"`,
  );
  doc.insertBefore(pi, doc.documentElement);
  return pi;
}

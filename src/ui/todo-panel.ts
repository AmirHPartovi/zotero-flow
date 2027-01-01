import { config } from "../../package.json";
import { deckStore } from "../todo/deck-store";
import {
  deckToCsv,
  decksToCsv,
  exportTodoCsv,
  parseTodoCsv,
  readTodoCsv,
  todoCsvFileName,
} from "../todo/csv";
import type { Deck } from "../todo/model";
import { getString } from "../utils/locale";
import { consumeEscape } from "./escape-stack";
import { zoteroFileDialogHost } from "./file-dialogs";
import { showFlowToast } from "./toast";
import { createTodoView, type TodoViewUI } from "./todo-view";

/**
 * The To-Do window's per-window host (FR-17 / #87): the window-level
 * overlay the view renders into (a dimmed backdrop, the dialog centered
 * on top — the statistics dashboard's shell), its stylesheet, its
 * window-level Escape (a surface stacked inside the window closes
 * first; the window itself closes when nothing is), and the CSV
 * hand-offs the view's `⋯` menus ask for (the file dialogs live here,
 * with the result toasts). One record per main window, built lazily on
 * first open, torn down on unload and on shutdown — the view is pure
 * DOM, this module owns everything that needs a window.
 *
 * Opened from the popover's header button (`toolbar.ts` wires
 * `toggleTodoPanel`).
 */

const STYLESHEET_HREF = `chrome://${config.addonRef}/content/todo.css`;
/** The token sheet the window composes (styles.css). */
const BASE_STYLESHEET_HREF = `chrome://${config.addonRef}/content/styles.css`;

/** Per-window record so every surface cleans up on unload/shutdown. */
interface WindowPanel {
  win: _ZoteroTypes.MainWindow;
  /** The backdrop while the window is open (null = closed). */
  backdrop: HTMLElement | null;
  /** The view, built on first open and reused across opens. */
  view: TodoViewUI | null;
  stylesheets: ProcessingInstruction[];
  /** The element to return focus to on close. */
  previouslyFocused: Element | null;
  onKeyDown: (event: KeyboardEvent) => void;
}

const _windows = new Map<Window, WindowPanel>();

/** The deck store the window reads and writes (the production instance). */
function store(): typeof deckStore {
  return (addon.api.decks as typeof deckStore | undefined) ?? deckStore;
}

/**
 * Register the To-Do window in a main window: its stylesheets. The
 * first open builds the view. Multi-window safe.
 */
export function registerTodoPanel(win: _ZoteroTypes.MainWindow): void {
  if (_windows.has(win)) {
    return;
  }
  const doc = win.document;
  // Only the sheets this call inserts are ours to remove later.
  const stylesheets = [BASE_STYLESHEET_HREF, STYLESHEET_HREF]
    .map((href) => injectStylesheet(doc, href))
    .filter((sheet): sheet is ProcessingInstruction => sheet !== null);
  const record: WindowPanel = {
    win,
    backdrop: null,
    view: null,
    stylesheets,
    previouslyFocused: null,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !record.backdrop) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      // A menu, a dialog or an inline field inside the window closes
      // first; the window itself only when nothing is stacked.
      if (!consumeEscape()) {
        closeTodoPanel(win);
      }
    },
  };
  _windows.set(win, record);
}

/** Remove one window's surfaces (onMainWindowUnload). */
export function unregisterTodoPanel(win: Window): void {
  const record = _windows.get(win);
  if (!record) {
    return;
  }
  closeTodoPanel(win);
  record.view?.dispose();
  for (const sheet of record.stylesheets) {
    sheet.remove();
  }
  _windows.delete(win);
}

/** Every window's surfaces (the shutdown path). */
export function unregisterAllTodoPanels(): void {
  for (const win of [..._windows.keys()]) {
    unregisterTodoPanel(win);
  }
}

/** Whether the To-Do window is on screen in `win`. */
export function isTodoPanelOpen(win: Window): boolean {
  const record = _windows.get(win);
  return record !== undefined && record.backdrop !== null;
}

/** Open (or close) the To-Do window — the popover's button lands here. */
export function toggleTodoPanel(win: Window): void {
  if (isTodoPanelOpen(win)) {
    closeTodoPanel(win);
    return;
  }
  openTodoPanel(win);
}

function openTodoPanel(win: Window): void {
  const record = _windows.get(win);
  if (!record || record.backdrop) {
    return;
  }
  const doc = record.win.document;
  if (!record.view) {
    const dialogHost = record.win;
    record.view = createTodoView({
      doc,
      source: store(),
      onClose: () => closeTodoPanel(win),
      onExportDeck: (deck) => void exportDeck(dialogHost, deck),
      onExportAll: (decks) => void exportAll(dialogHost, decks),
      onImportCards: (deckId) => void importCards(dialogHost, deckId),
      onImportDecks: () => void importDecks(dialogHost),
    });
  }
  record.previouslyFocused = doc.activeElement;
  const backdrop = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  backdrop.className = "flow-todo-backdrop";
  backdrop.setAttribute("data-flow-todo-backdrop", "true");
  backdrop.append(record.view.view);
  // A click on the dimmed layer itself (not the dialog) closes — a
  // dialog's own layer inside the window stops the event first.
  backdrop.addEventListener("click", (event: Event) => {
    if (event.target === backdrop) {
      closeTodoPanel(win);
    }
  });
  doc.addEventListener("keydown", record.onKeyDown, true);
  doc.documentElement!.appendChild(backdrop);
  record.backdrop = backdrop;
  // The first render replaces the page: focus lands once it is there.
  void record.view.sync().then(() => {
    if (record.backdrop) {
      record.view?.focus();
    }
  });
}

function closeTodoPanel(win: Window): void {
  const record = _windows.get(win);
  if (!record || !record.backdrop) {
    return;
  }
  record.win.document.removeEventListener("keydown", record.onKeyDown, true);
  record.backdrop.remove();
  record.backdrop = null;
  const target = record.previouslyFocused;
  record.previouslyFocused = null;
  if (target && target.isConnected) {
    (target as HTMLElement).focus?.();
  }
}

/**
 * The host surface exposed as `Zotero.Flow.api.todo` (ARCHITECTURE
 * §3): the live suite drives the production instance through it, and
 * it is the console's way to open the window.
 */
export interface TodoPanelHost {
  /** Open or close the To-Do window in a window. */
  toggle(win: Window): void;
  /** Whether the window is on screen in a window. */
  isOpen(win: Window): boolean;
  /** Register a main window (the startup/unload path). */
  register(win: _ZoteroTypes.MainWindow): void;
  /** Tear every window down (the shutdown path). */
  unregisterAll(): void;
}

export const todoPanelHost: TodoPanelHost = {
  toggle: toggleTodoPanel,
  isOpen: isTodoPanelOpen,
  register: registerTodoPanel,
  unregisterAll: unregisterAllTodoPanels,
};

/**
 * Inject a plugin stylesheet ahead of the root element unless the
 * window already carries it (the statistics panel's rule).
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

/** A file's name alone — what the result toasts show. */
function fileName(path: string): string {
  return PathUtils.filename(path);
}

/** The file's stem, an import's fallback deck name. */
function fileStem(path: string): string {
  return fileName(path).replace(/\.csv$/i, "");
}

function toast(
  win: _ZoteroTypes.MainWindow,
  title: string,
  body: string,
): void {
  showFlowToast({ win, title, body });
}

/** Every card of a deck, archived ones included (the export's count). */
function cardCount(deck: Deck): number {
  return Object.keys(deck.cards).length;
}

/** "N cards added" with the skipped rows beside them when there are any. */
function importBody(cards: number, skipped: number): string {
  const added = getString("todo-import-cards-done", { args: { cards } });
  return skipped > 0
    ? `${added} · ${getString("todo-import-skipped", { args: { skipped } })}`
    : added;
}

/** The deck page's ⋯ menu: the open deck as a deck file. */
async function exportDeck(
  win: _ZoteroTypes.MainWindow,
  deck: Deck,
): Promise<void> {
  try {
    const path = await exportTodoCsv(
      deckToCsv(deck),
      zoteroFileDialogHost(win),
      {
        title: getString("todo-export-deck-title"),
        defaultName: todoCsvFileName(deck.name),
      },
    );
    if (path !== null) {
      toast(
        win,
        getString("todo-export-done-title"),
        getString("todo-export-done-body", {
          args: { cards: cardCount(deck), file: fileName(path) },
        }),
      );
    }
  } catch (error) {
    toast(
      win,
      getString("todo-export-failed-title"),
      getString("todo-export-failed-body", {
        args: {
          reason: error instanceof Error ? error.message : String(error),
        },
      }),
    );
  }
}

/** The decks page's ⋯ menu: every deck as one collection file. */
async function exportAll(
  win: _ZoteroTypes.MainWindow,
  decks: readonly Deck[],
): Promise<void> {
  if (decks.length === 0) {
    toast(
      win,
      getString("todo-export-done-title"),
      getString("todo-nothing-to-export"),
    );
    return;
  }
  try {
    const path = await exportTodoCsv(
      decksToCsv(decks),
      zoteroFileDialogHost(win),
      {
        title: getString("todo-export-decks-title"),
        defaultName: todoCsvFileName(),
      },
    );
    if (path !== null) {
      toast(
        win,
        getString("todo-export-done-title"),
        getString("todo-export-done-body", {
          args: {
            cards: decks.reduce((sum, deck) => sum + cardCount(deck), 0),
            file: fileName(path),
          },
        }),
      );
    }
  } catch (error) {
    toast(
      win,
      getString("todo-export-failed-title"),
      getString("todo-export-failed-body", {
        args: {
          reason: error instanceof Error ? error.message : String(error),
        },
      }),
    );
  }
}

/** The deck page's ⋯ menu: a deck file's rows land in the open deck. */
async function importCards(
  win: _ZoteroTypes.MainWindow,
  deckId: string,
): Promise<void> {
  const read = await readTodoCsv(zoteroFileDialogHost(win));
  if (!read.ok) {
    if (read.problem === "unreadable") {
      toast(
        win,
        getString("todo-import-failed-title"),
        getString("todo-import-failed-body", {
          args: { reason: read.problem },
        }),
      );
    }
    return;
  }
  const parsed = parseTodoCsv(read.text, fileStem(read.path));
  if (parsed === null) {
    toast(
      win,
      getString("todo-import-failed-title"),
      getString("todo-import-not-csv"),
    );
    return;
  }
  if (parsed.kind === "collection") {
    toast(
      win,
      getString("todo-import-failed-title"),
      getString("todo-import-refused-collection"),
    );
    return;
  }
  // Every adopted row is appended — the parser counted the skipped ones.
  const rows = parsed.groups[0]?.rows ?? [];
  await store().importRows(deckId, rows, getString("todo-inbox-column"));
  const added = rows.length;
  toast(
    win,
    getString("todo-import-done-title"),
    importBody(added, parsed.skipped),
  );
}

/** The decks page's ⋯ menu: every deck in the file becomes a new one. */
async function importDecks(win: _ZoteroTypes.MainWindow): Promise<void> {
  const read = await readTodoCsv(zoteroFileDialogHost(win));
  if (!read.ok) {
    if (read.problem === "unreadable") {
      toast(
        win,
        getString("todo-import-failed-title"),
        getString("todo-import-failed-body", {
          args: { reason: read.problem },
        }),
      );
    }
    return;
  }
  const parsed = parseTodoCsv(read.text, fileStem(read.path));
  if (parsed === null) {
    toast(
      win,
      getString("todo-import-failed-title"),
      getString("todo-import-not-csv"),
    );
    return;
  }
  const decks = await store().importDecks(
    parsed.groups,
    getString("todo-inbox-column"),
  );
  toast(
    win,
    getString("todo-import-done-title"),
    `${getString("todo-import-decks-done", { args: { decks: decks.length } })}${
      parsed.skipped > 0
        ? ` · ${getString("todo-import-skipped", { args: { skipped: parsed.skipped } })}`
        : ""
    }`,
  );
}

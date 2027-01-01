import { colorForTag, ensureTagColors, readTagColors } from "../store/tags";
import type { DeckEvent } from "../todo/deck-store";
import {
  archivedCards,
  columnOfCard,
  normalizeCardFields,
  summarizeDeck,
  type Card,
  type CardFields,
  type Column,
  type Deck,
} from "../todo/model";
import { getString } from "../utils/locale";
import { XHTML_NS, icon, type IconName } from "./dom";
import { pushEscapeHandler } from "./escape-stack";
import { openMenu, type MenuEntry } from "./todo-menu";
import { attachTodoDnd, takeSuppressedClick } from "./todo-dnd";

/**
 * The To-Do window's view (FR-17 / #85–#90, UI-UX-DESIGN §2.9): two
 * pages in one window-level overlay — the **decks page** (the
 * collection: create, rename, delete, and the `⋯` menu with the CSV
 * actions) and the **deck page** (the board: columns, compact cards,
 * the card form, the archived list, drag and drop). Pure DOM over an
 * injected `TodoSource`: the production adapter is the deck store, the
 * acceptance suite scripts one in memory. Every board rule lives in
 * `src/todo/model.ts` — the view only calls it and re-renders from
 * what the store returns.
 *
 * The view never owns its position or its window-level keyboard —
 * that is the panel's (`todo-panel.ts`); surfaces opened inside the
 * window (a menu, a dialog, an inline field) stack their Escape on
 * `escape-stack.ts` so the topmost one closes first. Styles live in
 * `addon/content/todo.css`, composing the `styles.css` tokens.
 */

/** What the view needs from the store (the production `DeckStore` satisfies it). */
export interface TodoSource {
  list(): Promise<Deck[]>;
  read(deckId: string): Promise<Deck | null>;
  create(name: string): Promise<Deck | null>;
  renameDeck(deckId: string, name: string): Promise<Deck | null>;
  remove(deckId: string): Promise<boolean>;
  addColumn(deckId: string, name: string): Promise<Deck | null>;
  renameColumn(
    deckId: string,
    columnId: string,
    name: string,
  ): Promise<Deck | null>;
  moveColumn(
    deckId: string,
    columnId: string,
    toIndex: number,
  ): Promise<Deck | null>;
  deleteColumn(deckId: string, columnId: string): Promise<Deck | null>;
  addCard(
    deckId: string,
    columnId: string,
    fields: Partial<CardFields>,
  ): Promise<Deck | null>;
  updateCard(
    deckId: string,
    cardId: string,
    fields: Partial<CardFields>,
  ): Promise<Deck | null>;
  moveCard(
    deckId: string,
    cardId: string,
    toColumnId: string,
    toIndex: number,
  ): Promise<Deck | null>;
  archiveCard(deckId: string, cardId: string): Promise<Deck | null>;
  restoreCard(
    deckId: string,
    cardId: string,
    toColumnId?: string,
  ): Promise<Deck | null>;
  deleteCard(deckId: string, cardId: string): Promise<Deck | null>;
  subscribe(listener: (event: DeckEvent) => void): () => void;
}

export interface TodoViewOptions {
  doc: Document;
  /** The deck store; null = the window explains it is unavailable. */
  source: TodoSource | null;
  /** The close button routes here (the panel closes itself). */
  onClose?: () => void;
  /** The deck page's ⋯ menu hands the CSV actions to the panel (the file dialogs). */
  onExportDeck?: (deck: Deck) => void;
  onExportAll?: (decks: readonly Deck[]) => void;
  onImportCards?: (deckId: string) => void;
  onImportDecks?: () => void;
}

export interface TodoViewUI {
  /** The window's root element (the panel appends it). */
  readonly view: HTMLElement;
  /** Re-read the page on screen and render it. */
  sync(): Promise<void>;
  /** Show the decks page. */
  showDecks(): Promise<void>;
  /** Open a deck's board. */
  openDeck(deckId: string): Promise<void>;
  /** Focus the page's first control (the panel's initial focus). */
  focus(): void;
  /** Stop following the store and tear every surface down. */
  dispose(): void;
}

type Page = { kind: "decks" } | { kind: "deck"; deckId: string };

const TITLE_ID = "flow-todo-title";
/** The index that means "the end" to the model (it clamps). */
const TO_END = Number.MAX_SAFE_INTEGER;

function make<T extends HTMLElement>(
  doc: Document,
  tag: string,
  attrs: Record<string, string> = {},
  ...children: (Node | string | null | undefined)[]
): T {
  const el = doc.createElementNS(XHTML_NS, tag) as T;
  for (const [name, value] of Object.entries(attrs)) {
    if (name === "class") {
      (el as unknown as HTMLElement).className = value;
    } else {
      el.setAttribute(name, value);
    }
  }
  for (const child of children) {
    if (child === null || child === undefined) {
      continue;
    }
    el.append(typeof child === "string" ? doc.createTextNode(child) : child);
  }
  return el;
}

/** Children without the nulls (`replaceChildren` is stricter than `append`). */
function kids(...nodes: (Node | null | undefined)[]): Node[] {
  return nodes.filter(
    (node): node is Node => node !== null && node !== undefined,
  );
}

function glyph(doc: Document, name: IconName, size = 16): SVGElement {
  return icon(doc, name, size);
}

/** The decks page's quiet count line: "12 cards · 3 columns". */
export function deckMetaLine(deck: Deck): string {
  const summary = summarizeDeck(deck);
  return `${getString("todo-card-count", {
    args: { count: summary.cardCount },
  })} · ${getString("todo-column-count", {
    args: { count: summary.columnCount },
  })}`;
}

export function createTodoView(options: TodoViewOptions): TodoViewUI {
  const { doc, source } = options;
  const text = (id: Parameters<typeof getString>[0]): string => getString(id);

  let page: Page = { kind: "decks" };
  let decks: Deck[] = [];
  let deck: Deck | null = null;
  let detachDnd: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;
  let inflight: Promise<void> | null = null;
  let again = false;
  /** The archived list, while open — re-rendered after every change. */
  let archivedList: { refresh: () => void } | null = null;
  /** The inline name field's close, while one is open. */
  let closeNameForm: (() => void) | null = null;

  // ---- root ----------------------------------------------------------
  const body = make(doc, "div", { class: "flow-todo-body" });
  const header = make(doc, "div", { class: "flow-todo-header" });
  const root = make(doc, "div", {
    class: "flow-todo",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": TITLE_ID,
    "data-flow-todo": "true",
  });
  root.append(header, body);

  // ---- focus bookkeeping ---------------------------------------------
  function captureFocus(): string | null {
    const active = doc.activeElement;
    if (active && root.contains(active)) {
      const key = (active as HTMLElement).dataset?.flowFocus;
      return key || null;
    }
    return null;
  }

  function restoreFocus(key: string | null): void {
    if (!key) {
      return;
    }
    const target = root.querySelector(`[data-flow-focus="${key}"]`);
    if (target) {
      (target as HTMLElement).focus();
    }
  }

  // ---- surfaces ------------------------------------------------------
  function closeModal(modal: HTMLElement, unstack: () => void): void {
    modal.remove();
    unstack();
  }

  /**
   * A dialog inside the window: a dimmed layer over the whole screen,
   * the card centered, Tab trapped inside it, Escape (through the
   * stack) closing it alone. `build` returns the dialog's content.
   */
  function openModal(options: {
    label: string;
    build: (dialog: HTMLElement) => HTMLElement;
    onClose?: () => void;
  }): { dialog: HTMLElement; close: () => void } {
    const dialog = make(doc, "div", {
      class: "flow-todo-modal",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": options.label,
    });
    const layer = make(doc, "div", { class: "flow-todo-modal-layer" });
    layer.append(dialog);
    layer.addEventListener("pointerdown", (event: Event) => {
      if (event.target === layer) {
        close();
      }
    });
    dialog.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key !== "Tab") {
        return;
      }
      const focusables = [
        ...dialog.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) {
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = doc.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    });
    let unstack = (): void => undefined;
    const close = (): void => {
      closeModal(layer, unstack);
      archivedList = null;
      options.onClose?.();
    };
    unstack = pushEscapeHandler(close);
    root.append(layer);
    options.build(dialog);
    return { dialog, close };
  }

  /** A calm yes/no question for a destructive step. */
  function confirmDialog(options: {
    title: string;
    body: string;
    confirmLabel: string;
  }): Promise<boolean> {
    return new Promise((resolve) => {
      // Resolve first: the close below runs `onClose`, which would
      // otherwise answer "false" a moment before the real answer.
      const answer = (value: boolean): void => {
        resolve(value);
        modal.close();
      };
      const modal = openModal({
        label: options.title,
        build: (dialog) => {
          const cancel = make(
            doc,
            "button",
            { class: "flow-todo-btn", type: "button" },
            text("todo-cancel"),
          );
          cancel.addEventListener("click", () => answer(false));
          const confirm = make(
            doc,
            "button",
            { class: "flow-todo-btn flow-todo-btn-danger", type: "button" },
            options.confirmLabel,
          );
          confirm.addEventListener("click", () => answer(true));
          dialog.append(
            make(doc, "h3", { class: "flow-todo-modal-title" }, options.title),
            make(doc, "p", { class: "flow-todo-modal-text" }, options.body),
            make(
              doc,
              "div",
              { class: "flow-todo-modal-actions" },
              cancel,
              confirm,
            ),
          );
          return dialog;
        },
        onClose: () => resolve(false),
      });
      modal.dialog.querySelector<HTMLElement>("button")?.focus();
    });
  }

  /**
   * The inline name field (a new deck, a renamed deck, a new or
   * renamed column): Enter saves, Escape cancels (the window stays),
   * a blank name keeps the field open with its save disabled.
   */
  function nameForm(options: {
    value?: string;
    placeholder: string;
    label: string;
    submitLabel: string;
    focusKey: string;
    onSubmit: (name: string) => Promise<void>;
    onCancel?: () => void;
  }): HTMLElement {
    const input = make<HTMLInputElement>(doc, "input", {
      class: "flow-todo-input",
      type: "text",
      value: options.value ?? "",
      placeholder: options.placeholder,
      "aria-label": options.label,
      "data-flow-focus": options.focusKey,
    });
    const submit = make<HTMLButtonElement>(
      doc,
      "button",
      { class: "flow-todo-btn flow-todo-btn-primary", type: "button" },
      options.submitLabel,
    );
    const cancel = make<HTMLButtonElement>(
      doc,
      "button",
      { class: "flow-todo-btn", type: "button" },
      text("todo-cancel"),
    );
    const form = make(
      doc,
      "div",
      {
        class: "flow-todo-inline-form",
        role: "group",
        "aria-label": options.label,
      },
      input,
      submit,
      cancel,
    );
    const unstack = pushEscapeHandler(() => close());
    const close = (): void => {
      unstack();
      closeNameForm = null;
      options.onCancel?.();
    };
    const refresh = (): void => {
      submit.disabled = input.value.trim() === "";
    };
    input.addEventListener("input", refresh);
    input.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void save();
      }
    });
    submit.addEventListener("click", () => void save());
    cancel.addEventListener("click", close);
    async function save(): Promise<void> {
      const name = input.value.trim();
      if (name === "") {
        return;
      }
      unstack();
      closeNameForm = null;
      await options.onSubmit(name);
    }
    refresh();
    closeNameForm = close;
    queueMicrotask(() => {
      input.focus();
      input.select();
    });
    return form;
  }

  // ---- the ⋯ menu ---------------------------------------------------
  function moreButton(options: {
    label: string;
    focusKey: string;
    entries: () => MenuEntry[];
    onSelect: (id: string) => void;
  }): HTMLButtonElement {
    const button = make<HTMLButtonElement>(doc, "button", {
      class: "flow-btn-ghost flow-todo-more",
      type: "button",
      title: options.label,
      "aria-label": options.label,
      "aria-haspopup": "menu",
      "data-flow-focus": options.focusKey,
    });
    button.append(glyph(doc, "more"));
    button.addEventListener("click", () => {
      openMenu({
        doc,
        anchor: button,
        entries: options.entries(),
        onSelect: options.onSelect,
        container: root,
      });
    });
    return button;
  }

  function buildHeader(spec: {
    leading?: Node;
    title: string;
    focusKey: string;
    entries: () => MenuEntry[];
    onSelect: (id: string) => void;
  }): void {
    const title = make(
      doc,
      "h2",
      { class: "flow-todo-title", id: TITLE_ID },
      spec.title,
    );
    const close = make<HTMLButtonElement>(doc, "button", {
      class: "flow-btn-ghost flow-todo-close",
      type: "button",
      title: text("control-close"),
      "aria-label": text("control-close"),
    });
    close.append(glyph(doc, "close"));
    close.addEventListener("click", () => options.onClose?.());
    header.replaceChildren(
      ...kids(spec.leading),
      title,
      moreButton({
        label: text("todo-menu"),
        focusKey: spec.focusKey,
        entries: spec.entries,
        onSelect: spec.onSelect,
      }),
      close,
    );
  }

  // ---- decks page ----------------------------------------------------
  function deckTile(deck: Deck): HTMLElement {
    const open = make<HTMLButtonElement>(doc, "button", {
      class: "flow-todo-deck-open",
      type: "button",
      "data-flow-deck": deck.id,
      "data-flow-focus": `deck:${deck.id}`,
    });
    open.append(
      make(doc, "span", { class: "flow-todo-deck-name" }, deck.name),
      make(doc, "span", { class: "flow-todo-deck-meta" }, deckMetaLine(deck)),
    );
    open.addEventListener("click", () => void openDeck(deck.id));
    const more = moreButton({
      label: text("todo-menu"),
      focusKey: `deck-menu:${deck.id}`,
      entries: () => [
        { id: "rename", label: text("todo-deck-menu-rename") },
        { id: "delete", label: text("todo-deck-menu-delete"), danger: true },
      ],
      onSelect: (id) => {
        if (id === "rename") {
          renameDeckInline(deck);
        } else if (id === "delete") {
          void deleteDeckFlow(deck);
        }
      },
    });
    return make(doc, "div", { class: "flow-todo-deck" }, open, more);
  }

  function renameDeckInline(target: Deck): void {
    const form = nameForm({
      value: target.name,
      placeholder: text("todo-name-placeholder"),
      label: text("todo-name-label"),
      submitLabel: text("todo-save"),
      focusKey:
        target.id === deck?.id ? "deck-rename" : `deck-rename:${target.id}`,
      onSubmit: async (name) => {
        await source?.renameDeck(target.id, name);
        await sync();
      },
      onCancel: () => void sync(),
    });
    const tile = body.querySelector(
      `[data-flow-deck="${target.id}"]`,
    )?.parentElement;
    if (page.kind === "decks" && tile) {
      tile.replaceWith(form);
    } else if (page.kind === "deck") {
      titleSlot().replaceChildren(form);
    }
  }

  /** The header's title slot (the deck name lives there on the deck page). */
  function titleSlot(): HTMLElement {
    return header.querySelector(".flow-todo-title") as HTMLElement;
  }

  async function deleteDeckFlow(target: Deck): Promise<void> {
    const count = summarizeDeck(target).cardCount;
    const ok = await confirmDialog({
      title: text("todo-delete-deck-title"),
      body: getString("todo-delete-deck-body", { args: { count } }),
      confirmLabel: text("todo-delete"),
    });
    if (!ok) {
      return;
    }
    await source?.remove(target.id);
    if (page.kind === "deck" && page.deckId === target.id) {
      page = { kind: "decks" };
    }
    await sync();
    restoreFocus("deck:new");
  }

  function renderDecks(): void {
    detachDnd?.();
    detachDnd = null;
    buildHeader({
      title: text("todo-title"),
      focusKey: "deck-menu",
      entries: () => [
        {
          id: "import",
          label: text("todo-menu-import-decks"),
          disabled: !options.onImportDecks,
        },
        {
          id: "export",
          label: text("todo-menu-export-decks"),
          disabled: decks.length === 0 || !options.onExportAll,
        },
      ],
      onSelect: (id) => {
        if (id === "import") {
          options.onImportDecks?.();
        } else if (id === "export" && decks.length > 0) {
          options.onExportAll?.(decks);
        }
      },
    });
    const tiles: (Node | null)[] = decks.map(deckTile);
    if (decks.length === 0) {
      body.replaceChildren(
        make(doc, "p", { class: "flow-todo-empty" }, text("todo-empty-decks")),
        newDeckTile(),
      );
      return;
    }
    body.replaceChildren(
      make(doc, "div", { class: "flow-todo-decks" }, ...tiles, newDeckTile()),
    );
  }

  function newDeckTile(): HTMLElement {
    const add = make(doc, "button", {
      class: "flow-todo-deck-add",
      type: "button",
      "data-flow-focus": "deck:new",
    });
    add.append(
      glyph(doc, "plus", 14),
      make(doc, "span", {}, text("todo-new-deck")),
    );
    add.addEventListener("click", () => {
      const form = nameForm({
        placeholder: text("todo-name-placeholder"),
        label: text("todo-name-label"),
        submitLabel: text("todo-create"),
        focusKey: "deck:new",
        onSubmit: async (name) => {
          const created = await source?.create(name);
          if (created) {
            await openDeck(created.id);
          } else {
            await sync();
          }
        },
        onCancel: () => void sync(),
      });
      add.replaceWith(form);
    });
    return add;
  }

  // ---- deck page -----------------------------------------------------
  function columnName(columnId: string): string {
    return deck?.columns.find((column) => column.id === columnId)?.name ?? "";
  }

  function renderDeck(): void {
    detachDnd?.();
    detachDnd = null;
    if (!deck) {
      page = { kind: "decks" };
      renderDecks();
      return;
    }
    const back = make<HTMLButtonElement>(doc, "button", {
      class: "flow-btn-ghost flow-todo-back",
      type: "button",
      title: text("todo-back"),
      "aria-label": text("todo-back"),
      "data-flow-focus": "back",
    });
    back.append(glyph(doc, "chevronLeft"));
    back.addEventListener("click", () => void showDecks());
    const archivedCount = archivedCards(deck).length;
    buildHeader({
      leading: back,
      title: deck.name,
      focusKey: "deck-menu",
      entries: () => [
        { id: "rename", label: text("todo-menu-rename-deck") },
        {
          id: "import-cards",
          label: text("todo-menu-import-cards"),
          disabled: !options.onImportCards,
        },
        {
          id: "export",
          label: text("todo-menu-export-deck"),
          disabled: !options.onExportDeck,
        },
        {
          id: "archived",
          label: `${text("todo-menu-archived")} (${archivedCount})`,
        },
        { id: "delete", label: text("todo-menu-delete-deck"), danger: true },
      ],
      onSelect: (id) => {
        if (id === "rename") {
          renameDeckInline(deck!);
        } else if (id === "import-cards") {
          options.onImportCards?.(deck!.id);
        } else if (id === "export") {
          options.onExportDeck?.(deck!);
        } else if (id === "archived") {
          openArchivedList();
        } else if (id === "delete") {
          void deleteDeckFlow(deck!);
        }
      },
    });
    const row = make(doc, "div", {
      class: "flow-todo-columns",
      role: "list",
    });
    const children: HTMLElement[] = deck.columns.map((column, index) =>
      columnEl(column, index),
    );
    if (deck.columns.length === 0) {
      body.replaceChildren(
        make(
          doc,
          "p",
          { class: "flow-todo-empty" },
          text("todo-empty-columns"),
        ),
        make(doc, "div", { class: "flow-todo-columns" }, addColumnTile()),
      );
      return;
    }
    row.append(...children, addColumnTile());
    body.replaceChildren(row);
    detachDnd = attachTodoDnd(row, doc, {
      onMoveCard: (cardId, columnId, index) => {
        void source?.moveCard(deck!.id, cardId, columnId, index);
      },
      onMoveColumn: (columnId, index) => {
        void source?.moveColumn(deck!.id, columnId, index);
      },
    });
  }

  function columnEl(column: Column, index: number): HTMLElement {
    const last = (deck?.columns.length ?? 1) - 1;
    const name = make(
      doc,
      "span",
      { class: "flow-todo-column-name" },
      column.name,
    );
    const count = make(
      doc,
      "span",
      { class: "flow-todo-column-count" },
      String(column.cardIds.length),
    );
    const more = moreButton({
      label: text("todo-menu"),
      focusKey: `column-menu:${column.id}`,
      entries: () => [
        { id: "rename", label: text("todo-column-menu-rename") },
        {
          id: "left",
          label: text("todo-column-menu-move-left"),
          disabled: index === 0,
        },
        {
          id: "right",
          label: text("todo-column-menu-move-right"),
          disabled: index === last,
        },
        { id: "delete", label: text("todo-column-menu-delete"), danger: true },
      ],
      onSelect: (id) => {
        if (id === "rename") {
          const form = nameForm({
            value: column.name,
            placeholder: text("todo-column-name-placeholder"),
            label: text("todo-name-label"),
            submitLabel: text("todo-save"),
            focusKey: `column-menu:${column.id}`,
            onSubmit: async (value) => {
              await source?.renameColumn(deck!.id, column.id, value);
              await sync();
            },
            onCancel: () => void sync(),
          });
          name.replaceWith(form);
        } else if (id === "left" || id === "right") {
          void source?.moveColumn(
            deck!.id,
            column.id,
            index + (id === "left" ? -1 : 1),
          );
        } else if (id === "delete") {
          void deleteColumnFlow(column);
        }
      },
    });
    const headerEl = make(
      doc,
      "div",
      {
        class: "flow-todo-column-header",
        "data-flow-column-header": column.id,
      },
      name,
      count,
      more,
    );
    const cards = make(doc, "div", {
      class: "flow-todo-cards",
      "data-flow-cards": column.id,
    });
    for (const cardId of column.cardIds) {
      const card = deck?.cards[cardId];
      if (card) {
        cards.append(compactCard(card));
      }
    }
    const addCard = make(doc, "button", {
      class: "flow-todo-add-card",
      type: "button",
      "data-flow-focus": `add-card:${column.id}`,
    });
    addCard.append(
      glyph(doc, "plus", 14),
      make(doc, "span", {}, text("todo-add-card")),
    );
    addCard.addEventListener("click", () =>
      openCardForm({ columnId: column.id }),
    );
    return make(
      doc,
      "section",
      {
        class: "flow-todo-column",
        "data-flow-column": column.id,
        role: "listitem",
      },
      headerEl,
      cards,
      addCard,
    );
  }

  function addColumnTile(): HTMLElement {
    const add = make(doc, "button", {
      class: "flow-todo-column-add",
      type: "button",
      "data-flow-focus": "column-add",
    });
    add.append(
      glyph(doc, "plus", 14),
      make(doc, "span", {}, text("todo-add-column")),
    );
    add.addEventListener("click", () => {
      const form = nameForm({
        placeholder: text("todo-column-name-placeholder"),
        label: text("todo-name-label"),
        submitLabel: text("todo-create"),
        focusKey: "column-add",
        onSubmit: async (name) => {
          await source?.addColumn(deck!.id, name);
          await sync();
        },
        onCancel: () => void sync(),
      });
      add.replaceWith(form);
    });
    return add;
  }

  async function deleteColumnFlow(column: Column): Promise<void> {
    const ok = await confirmDialog({
      title: text("todo-delete-column-title"),
      body: getString("todo-delete-column-body", {
        args: { count: column.cardIds.length },
      }),
      confirmLabel: text("todo-delete"),
    });
    if (!ok) {
      return;
    }
    await source?.deleteColumn(deck!.id, column.id);
    await sync();
  }

  /** The compact card: its title and its tag chip — nothing else (the rule). */
  function compactCard(card: Card): HTMLButtonElement {
    const button = make<HTMLButtonElement>(doc, "button", {
      class: "flow-todo-card",
      type: "button",
      title: card.title,
      "aria-label": card.title,
      "data-flow-card": card.id,
      "data-flow-focus": `card:${card.id}`,
    });
    button.append(
      make(doc, "span", { class: "flow-todo-card-title" }, card.title),
    );
    const colors = readTagColors();
    const tags = make(doc, "span", { class: "flow-todo-card-tags" });
    for (const tag of card.tags) {
      tags.append(
        make(
          doc,
          "span",
          {
            class: "flow-tag-chip",
            style: `--flow-tag-color: ${colorForTag(tag, colors)};`,
          },
          make(doc, "span", { class: "flow-tag-dot", "aria-hidden": "true" }),
          make(doc, "span", { class: "flow-tag-name" }, tag),
        ),
      );
    }
    button.append(tags);
    button.addEventListener("click", () => {
      // The click a finished drag raises on the card is not an open.
      if (takeSuppressedClick(card.id)) {
        return;
      }
      openCardForm({ card });
    });
    return button;
  }

  // ---- the card form --------------------------------------------------
  /**
   * One dialog for add and edit: title (required), tags, column,
   * deadline, description. Save is disabled while the title is blank;
   * an impossible date keeps the form open with one calm line. Archive
   * and the two-step Delete live here too.
   */
  function openCardForm(params: { columnId?: string; card?: Card }): void {
    if (!deck) {
      return;
    }
    const card = params.card ?? null;
    const editing = card !== null;
    const focusKey = card
      ? `card:${card.id}`
      : `add-card:${params.columnId ?? ""}`;
    const modal = openModal({
      label: text(editing ? "todo-card-edit" : "todo-card-new"),
      build: (dialog) => {
        const title = make<HTMLInputElement>(doc, "input", {
          class: "flow-todo-input",
          type: "text",
          value: card?.title ?? "",
          placeholder: text("todo-card-title-placeholder"),
          "aria-label": text("todo-card-title-label"),
          "data-flow-field": "title",
        });
        const column = make<HTMLSelectElement>(doc, "select", {
          class: "flow-todo-input",
          "aria-label": text("todo-card-column-label"),
          "data-flow-field": "column",
        });
        const currentColumnId =
          (card ? columnOfCard(deck!, card.id)?.id : params.columnId) ??
          deck!.columns[0]?.id ??
          "";
        for (const candidate of deck!.columns) {
          const option = make(
            doc,
            "option",
            { value: candidate.id },
            candidate.name,
          );
          if (candidate.id === currentColumnId) {
            option.setAttribute("selected", "selected");
          }
          column.append(option);
        }
        const dueOn = make<HTMLInputElement>(doc, "input", {
          class: "flow-todo-input",
          type: "date",
          value: card?.dueOn ?? "",
          "aria-label": text("todo-card-due-label"),
          "data-flow-field": "dueOn",
        });
        const dueTime = make<HTMLInputElement>(doc, "input", {
          class: "flow-todo-input",
          type: "time",
          value: card?.dueTime ?? "",
          "aria-label": text("todo-card-due-time-label"),
          "data-flow-field": "dueTime",
        });
        const description = make<HTMLTextAreaElement>(doc, "textarea", {
          class: "flow-todo-input flow-todo-textarea",
          rows: "4",
          "aria-label": text("todo-card-description-label"),
          placeholder: text("todo-card-description-placeholder"),
          "data-flow-field": "description",
        });
        description.value = card?.description ?? "";
        const tags = tagEditor(card?.tags ?? []);
        const error = make(doc, "p", {
          class: "flow-todo-form-error",
          role: "alert",
          hidden: "hidden",
        });
        const save = make<HTMLButtonElement>(
          doc,
          "button",
          { class: "flow-todo-btn flow-todo-btn-primary", type: "button" },
          text("todo-save"),
        );
        const cancel = make(
          doc,
          "button",
          { class: "flow-todo-btn", type: "button" },
          text("todo-cancel"),
        );
        const actions = make(doc, "div", { class: "flow-todo-modal-actions" });
        const refresh = (): void => {
          save.disabled = title.value.trim() === "";
        };
        const close = (): void => modal.close();
        cancel.addEventListener("click", close);
        title.addEventListener("input", refresh);
        title.addEventListener("keydown", (event: KeyboardEvent) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void submit();
          }
        });
        save.addEventListener("click", () => void submit());
        async function submit(): Promise<void> {
          const fields = normalizeCardFields({
            title: title.value,
            tags: tags.value(),
            description: description.value,
            dueOn: dueOn.value,
            dueTime: dueTime.value,
          });
          if (fields === null) {
            error.hidden = false;
            error.textContent = text("todo-card-invalid");
            return;
          }
          const targetColumnId = column.value;
          if (editing) {
            await source?.updateCard(deck!.id, card!.id, fields);
            if (targetColumnId !== currentColumnId) {
              await source?.moveCard(
                deck!.id,
                card!.id,
                targetColumnId,
                TO_END,
              );
            }
          } else {
            await source?.addCard(deck!.id, targetColumnId, fields);
          }
          close();
        }
        if (editing) {
          const archive = make(
            doc,
            "button",
            { class: "flow-todo-btn", type: "button" },
            text("todo-archive"),
          );
          archive.addEventListener("click", async () => {
            await source?.archiveCard(deck!.id, card!.id);
            close();
          });
          const remove = twoStepDelete(async () => {
            await source?.deleteCard(deck!.id, card!.id);
            close();
          });
          actions.append(archive, remove);
        }
        actions.append(cancel, save);
        dialog.append(
          make(
            doc,
            "h3",
            { class: "flow-todo-modal-title" },
            text(editing ? "todo-card-edit" : "todo-card-new"),
          ),
          fieldRow(text("todo-card-title-label"), title),
          fieldRow(text("todo-card-column-label"), column),
          tags.root,
          fieldRow(
            text("todo-card-due-label"),
            make(doc, "div", { class: "flow-todo-due" }, dueOn, dueTime),
          ),
          fieldRow(text("todo-card-description-label"), description),
          error,
          actions,
        );
        refresh();
        queueMicrotask(() => title.focus());
        return dialog;
      },
      onClose: () => restoreFocus(focusKey),
    });
    void modal;
  }

  /** "Delete" → "Delete for good?" — the log view's two-step button. */
  function twoStepDelete(onConfirmed: () => Promise<void>): HTMLButtonElement {
    const button = make<HTMLButtonElement>(
      doc,
      "button",
      { class: "flow-todo-btn flow-todo-btn-danger", type: "button" },
      getString("log-delete"),
    );
    let armed = false;
    button.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        button.textContent = getString("log-delete-confirm");
        return;
      }
      await onConfirmed();
    });
    return button;
  }

  function fieldRow(label: string, control: HTMLElement): HTMLElement {
    const caption = make(
      doc,
      "span",
      { class: "flow-todo-field-label" },
      label,
    );
    return make(doc, "label", { class: "flow-todo-field" }, caption, control);
  }

  /**
   * The tag chips editor (the popover's look, FR-9 / #14): the card's
   * tags as dot-and-name chips, an add field (Enter adds), and the
   * palette's tags not yet chosen as one-click suggestions. A new name
   * gets its automatic color through `ensureTagColors` (#65).
   */
  function tagEditor(initial: readonly string[]): {
    root: HTMLElement;
    value: () => string[];
  } {
    let tags = [...initial];
    const input = make<HTMLInputElement>(doc, "input", {
      class: "flow-tag-input",
      type: "text",
      "aria-label": getString("tag-add"),
      placeholder: getString("tag-add"),
    });
    const suggest = make(doc, "div", { class: "flow-tag-suggest-list" });
    const root = make(doc, "div", {
      class: "flow-task-tags flow-todo-tags",
      "data-flow-tag-edit": "true",
    });
    const value = (): string[] => [...tags];
    const render = (): void => {
      const colors = readTagColors();
      const chips = tags.map((tag) =>
        make(
          doc,
          "span",
          {
            class: "flow-tag-chip",
            style: `--flow-tag-color: ${colorForTag(tag, colors)};`,
          },
          make(doc, "span", { class: "flow-tag-dot", "aria-hidden": "true" }),
          make(doc, "span", { class: "flow-tag-name" }, tag),
          (() => {
            const remove = make<HTMLButtonElement>(doc, "button", {
              class: "flow-tag-remove",
              type: "button",
              title: getString("tag-remove"),
              "aria-label": getString("tag-remove"),
            });
            remove.addEventListener("click", () => {
              tags = tags.filter((t) => t !== tag);
              render();
            });
            return remove;
          })(),
        ),
      );
      const present = new Set(tags.map((tag) => tag.toLocaleLowerCase()));
      const suggestions = Object.keys(colors)
        .filter((tag) => !present.has(tag.toLocaleLowerCase()))
        .sort((a, b) => a.localeCompare(b));
      suggest.replaceChildren(
        ...kids(
          suggestions.length === 0
            ? null
            : make(
                doc,
                "span",
                { class: "flow-tag-suggest-label" },
                getString("tag-suggestions-label"),
              ),
        ),
        ...suggestions.map((tag) => {
          const pick = make<HTMLButtonElement>(doc, "button", {
            class: "flow-tag-suggest",
            type: "button",
          });
          pick.append(doc.createTextNode(tag));
          pick.addEventListener("click", () => addTag(tag));
          return pick;
        }),
      );
      root.replaceChildren(...chips, input, suggest);
    };
    const addTag = (raw: string): void => {
      const tag = raw.trim();
      if (tag === "") {
        return;
      }
      if (
        !tags.some((t) => t.toLocaleLowerCase() === tag.toLocaleLowerCase())
      ) {
        ensureTagColors([tag]);
        tags.push(tag);
      }
      input.value = "";
      render();
      input.focus();
    };
    input.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        addTag(input.value);
      }
    });
    render();
    return { root, value };
  }

  // ---- the archived list ---------------------------------------------
  function openArchivedList(): void {
    if (!deck) {
      return;
    }
    const modal = openModal({
      label: text("todo-archived-title"),
      build: (dialog) => {
        dialog.append(
          make(
            doc,
            "h3",
            { class: "flow-todo-modal-title" },
            text("todo-archived-title"),
          ),
        );
        const list = make(doc, "div", { class: "flow-todo-archived-list" });
        dialog.append(list);
        const close = make(
          doc,
          "button",
          { class: "flow-todo-btn", type: "button" },
          text("todo-cancel"),
        );
        close.addEventListener("click", () => modal.close());
        dialog.append(
          make(doc, "div", { class: "flow-todo-modal-actions" }, close),
        );
        const refresh = (): void => {
          if (!deck) {
            return;
          }
          const cards = archivedCards(deck);
          const rows: HTMLElement[] =
            cards.length === 0
              ? [
                  make(
                    doc,
                    "p",
                    { class: "flow-todo-empty" },
                    text("todo-archived-empty"),
                  ),
                ]
              : cards.map((card) => {
                  const from = card.archivedColumnId
                    ? columnName(card.archivedColumnId)
                    : "";
                  const restore = make(
                    doc,
                    "button",
                    { class: "flow-todo-btn", type: "button" },
                    text("todo-restore"),
                  );
                  restore.addEventListener("click", async () => {
                    await source?.restoreCard(deck!.id, card.id);
                  });
                  return make(
                    doc,
                    "div",
                    { class: "flow-todo-archived-row" },
                    make(
                      doc,
                      "span",
                      { class: "flow-todo-archived-name" },
                      make(
                        doc,
                        "span",
                        { class: "flow-todo-card-title" },
                        card.title,
                      ),
                      make(
                        doc,
                        "span",
                        { class: "flow-todo-archived-from" },
                        from
                          ? getString("todo-archived-column", {
                              args: { column: from },
                            })
                          : text("todo-archived-column-gone"),
                      ),
                    ),
                    restore,
                    twoStepDelete(async () => {
                      await source?.deleteCard(deck!.id, card.id);
                    }),
                  );
                });
          list.replaceChildren(...rows);
        };
        archivedList = { refresh };
        refresh();
        return dialog;
      },
    });
    modal.dialog.querySelector<HTMLElement>("button")?.focus();
  }

  // ---- pages & sync ----------------------------------------------------
  async function renderCurrent(): Promise<void> {
    const focusKey = captureFocus();
    if (page.kind === "decks") {
      decks = source ? await source.list() : [];
      renderDecks();
    } else {
      deck = (await source?.read(page.deckId)) ?? null;
      if (deck) {
        decks = source ? await source.list() : [];
        renderDeck();
      } else {
        page = { kind: "decks" };
        decks = source ? await source.list() : [];
        renderDecks();
      }
    }
    archivedList?.refresh();
    restoreFocus(focusKey);
  }

  function sync(): Promise<void> {
    if (inflight) {
      again = true;
      return inflight;
    }
    inflight = (async () => {
      do {
        again = false;
        await renderCurrent();
      } while (again);
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function showDecks(): Promise<void> {
    page = { kind: "decks" };
    await sync();
  }

  async function openDeck(deckId: string): Promise<void> {
    page = { kind: "deck", deckId };
    await sync();
  }

  if (source) {
    unsubscribe = source.subscribe(() => {
      void sync();
    });
  }

  return {
    view: root,
    sync,
    showDecks,
    openDeck,
    focus(): void {
      const first = root.querySelector<HTMLElement>("[data-flow-focus]");
      (first ?? root).focus();
    },
    dispose(): void {
      detachDnd?.();
      unsubscribe?.();
      closeNameForm?.();
      archivedList = null;
    },
  };
}

import { assert } from "chai";
import type { DeckEvent } from "../src/todo/deck-store";
import {
  addCard,
  addColumn,
  archiveCard,
  createDeck,
  deleteCard,
  deleteColumn,
  moveCard,
  moveColumn,
  renameColumn,
  renameDeck,
  restoreCard,
  updateCard,
  type CardFields,
  type Deck,
} from "../src/todo/model";
import type { TodoSource } from "../src/ui/todo-view";

/**
 * Shared scaffolding for the To-Do view suites (`todo-view` /
 * `todo-dnd`): a scripted source with every rule the model's, a seeded
 * deck, and the input synthesizers — against the live window's
 * document, the way the log-view and pill suites work.
 */

export const win = Zotero.getMainWindows()[0]!;
export const doc = win.document;
export const DEFAULTS = ["To do", "Doing", "Done"];

export function fields(
  title: string,
  extra: Partial<CardFields> = {},
): CardFields {
  return { title, tags: [], description: "", dueOn: "", dueTime: "", ...extra };
}

/** A source in memory, every rule the model's — the production store's shape. */
export function scriptedSource(initial: Deck[] = []): TodoSource & {
  decks: Map<string, Deck>;
} {
  const decks = new Map(initial.map((deck) => [deck.id, deck]));
  const listeners = new Set<(event: DeckEvent) => void>();
  let clock = Date.UTC(2026, 11, 30, 9);
  const now = (): number => (clock += 1);
  const emit = (type: DeckEvent["type"], deckId: string): void => {
    for (const listener of listeners) {
      listener({ type, deckId });
    }
  };
  const mutate = async (
    id: string,
    change: (deck: Deck) => Deck | null,
  ): Promise<Deck | null> => {
    const current = decks.get(id);
    if (!current) {
      return null;
    }
    const next = change(current);
    if (next) {
      decks.set(id, next);
      emit("update", id);
    }
    return next;
  };
  return {
    decks,
    list: async () =>
      [...decks.values()].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
    read: async (id) => decks.get(id) ?? null,
    create: async (name) => {
      const deck = createDeck({ name, columnNames: DEFAULTS, now: now() });
      if (deck) {
        decks.set(deck.id, deck);
        emit("create", deck.id);
      }
      return deck;
    },
    renameDeck: (id, name) =>
      mutate(id, (deck) => renameDeck(deck, name, now())),
    remove: async (id) => {
      const removed = decks.delete(id);
      if (removed) {
        emit("delete", id);
      }
      return removed;
    },
    addColumn: (id, name) =>
      mutate(id, (deck) => addColumn(deck, name, { now: now() })),
    renameColumn: (id, columnId, name) =>
      mutate(id, (deck) => renameColumn(deck, columnId, name, now())),
    moveColumn: (id, columnId, toIndex) =>
      mutate(id, (deck) => moveColumn(deck, columnId, toIndex, now())),
    deleteColumn: (id, columnId) =>
      mutate(id, (deck) => deleteColumn(deck, columnId, now())),
    addCard: (id, columnId, cardFields) =>
      mutate(id, (deck) => addCard(deck, columnId, cardFields, { now: now() })),
    updateCard: (id, cardId, cardFields) =>
      mutate(id, (deck) => updateCard(deck, cardId, cardFields, now())),
    moveCard: (id, cardId, toColumnId, toIndex) =>
      mutate(id, (deck) => moveCard(deck, cardId, toColumnId, toIndex, now())),
    archiveCard: (id, cardId) =>
      mutate(id, (deck) => archiveCard(deck, cardId, now())),
    restoreCard: (id, cardId, toColumnId) =>
      mutate(id, (deck) => restoreCard(deck, cardId, toColumnId, now())),
    deleteCard: (id, cardId) =>
      mutate(id, (deck) => deleteCard(deck, cardId, now())),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** A deck with one card in its first column, for the board cases. */
export function seeded(): Deck {
  let deck = createDeck({
    name: "PhD",
    columnNames: DEFAULTS,
    id: "deck_phd_0001",
    now: Date.UTC(2026, 11, 30, 9),
  })!;
  deck = addCard(
    deck,
    deck.columns[0]!.id,
    fields("Chapter 3", {
      tags: ["Reading"],
      description: "pages 12–40",
      dueOn: "2027-01-10",
      dueTime: "09:00",
    }),
    { id: "card_c3_0001", now: Date.UTC(2026, 11, 30, 10) },
  )!;
  return deck;
}

/** Await the view's async re-renders (mutations + syncs). */
export const settle = async (rounds = 3): Promise<void> => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

export function click(el: Element | null): void {
  assert.isNotNull(el, "an element to click");
  el!.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
}

export function key(target: Element | Document, value: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: value,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

export function type(input: Element | null, value: string): void {
  assert.include(
    ["input", "textarea"],
    input?.tagName?.toLowerCase(),
    "a text field",
  );
  (input as HTMLInputElement).value = value;
  input!.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Open a ⋯ menu and pick an entry by its id. */
export async function pickMenu(
  menuButton: Element | null,
  id: string,
): Promise<void> {
  click(menuButton);
  const item = doc.querySelector(`[data-flow-menu-id="${id}"]`);
  click(item);
  await settle();
}

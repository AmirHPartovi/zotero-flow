/**
 * The To-Do decks' pure board model (FR-17 / #86, ARCHITECTURE §4): the
 * types, the validation and every rule of the board — what a card may
 * be, where it can move, what deleting a column does. No DOM, no
 * Zotero, no file: a deck goes in, the next deck comes out, and nothing
 * is mutated in place. The store persists what these functions return
 * and the views only call them, so no board rule lives anywhere else.
 *
 * A deadline is a calendar date, not a moment (the #74 rule applied to
 * a date that must not shift with the time zone): `dueOn` is kept as
 * the `YYYY-MM-DD` the user typed and `dueTime` as a local `HH:MM` —
 * never built into a Date through a date-only string.
 */

/** Current deck schema. Bump + add a migration step when changing it. */
export const DECK_SCHEMA_VERSION = 1;

/** One column of a board: a name and its active cards in board order. */
export interface Column {
  id: string;
  name: string;
  /** The column's active cards, top to bottom. Archived cards leave it. */
  cardIds: string[];
}

/** What the detail form edits — everything but the bookkeeping. */
export interface CardFields {
  /** Required; everything else is optional. */
  title: string;
  tags: string[];
  description: string;
  /** `YYYY-MM-DD`, a local calendar date kept as typed; empty = none. */
  dueOn: string;
  /** `HH:MM` (24-hour local); empty = none. Only meaningful beside `dueOn`. */
  dueTime: string;
}

export interface Card extends CardFields {
  id: string;
  archived: boolean;
  /** The column an archived card left — where Restore puts it back. */
  archivedColumnId: string;
  /** ISO 8601 UTC instants; rendered in local time from their parts. */
  createdAt: string;
  updatedAt: string;
}

/** One deck file: a board. */
export interface Deck {
  id: string;
  schemaVersion: number;
  name: string;
  createdAt: string;
  updatedAt: string;
  columns: Column[];
  /** Every card of the deck, active and archived, by id. */
  cards: Record<string, Card>;
}

/** The decks page's one line about a deck. */
export interface DeckSummary {
  id: string;
  name: string;
  /** Active cards — archived ones are not counted. */
  cardCount: number;
  columnCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Ids in the `createSessionId` shape: `<prefix>_<base36 ms>_<4 hex>`. */
export function createId(prefix: string, now: number = Date.now()): string {
  const random = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  return `${prefix}_${now.toString(36)}_${random}`;
}

/** A deck / column / card id that is safe as a file name. */
export function isSafeId(id: string): boolean {
  return /^(deck|col|card)_[a-z0-9]+_[a-f0-9]{4}$/.test(id);
}

function iso(now: number): string {
  return new Date(now).toISOString();
}

/**
 * A title as the board keeps it: trimmed, and null when nothing is
 * left — an all-whitespace title is refused everywhere (the one
 * required field of a deck, a column and a card).
 */
export function cleanTitle(raw: string): string | null {
  const title = raw.trim();
  return title === "" ? null : title;
}

/** A real calendar date written as `YYYY-MM-DD` (2027-02-30 is not). */
export function isValidDueOn(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Built from its parts, like every local date in the plugin (#74) —
  // the round trip through the local calendar is what proves the day
  // exists.
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

/** A 24-hour local time written as `HH:MM`. */
export function isValidDueTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * Validate the detail form's fields: the title is required, the
 * deadline parts must be real when present, tags are trimmed and
 * de-duplicated. Returns null when a field is unusable — the caller
 * keeps the form open and says why.
 */
export function normalizeCardFields(
  raw: Partial<CardFields>,
): CardFields | null {
  const title = cleanTitle(raw.title ?? "");
  if (title === null) {
    return null;
  }
  const dueOn = (raw.dueOn ?? "").trim();
  const dueTime = (raw.dueTime ?? "").trim();
  if (
    (dueOn !== "" && !isValidDueOn(dueOn)) ||
    (dueTime !== "" && !isValidDueTime(dueTime))
  ) {
    return null;
  }
  const tags: string[] = [];
  for (const tag of raw.tags ?? []) {
    const name = typeof tag === "string" ? tag.trim() : "";
    if (name === "") {
      continue;
    }
    if (!tags.some((t) => t.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      tags.push(name);
    }
  }
  return {
    title,
    tags,
    description: typeof raw.description === "string" ? raw.description : "",
    dueOn,
    dueTime: dueOn === "" ? "" : dueTime,
  };
}

/** A deck's summary line for the decks page. */
export function summarizeDeck(deck: Deck): DeckSummary {
  let active = 0;
  for (const column of deck.columns) {
    active += column.cardIds.length;
  }
  return {
    id: deck.id,
    name: deck.name,
    cardCount: active,
    columnCount: deck.columns.length,
    createdAt: deck.createdAt,
    updatedAt: deck.updatedAt,
  };
}

/** The column a card sits in, or null (archived or unknown). */
export function columnOfCard(deck: Deck, cardId: string): Column | null {
  return deck.columns.find((column) => column.cardIds.includes(cardId)) ?? null;
}

/** The deck's archived cards, most recently archived first. */
export function archivedCards(deck: Deck): Card[] {
  return Object.values(deck.cards)
    .filter((card) => card.archived)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The names a deck's columns already carry. */
export function columnNames(deck: Deck): string[] {
  return deck.columns.map((column) => column.name);
}

/**
 * A name that does not collide with the existing ones: the wanted name
 * when it is free, otherwise "Name (2)", "Name (3)"… (case-insensitive,
 * so "reading" and "Reading" never sit side by side).
 */
export function uniqueName(
  existing: readonly string[],
  wanted: string,
): string {
  const taken = new Set(
    existing.map((name) => name.trim().toLocaleLowerCase()),
  );
  if (!taken.has(wanted.trim().toLocaleLowerCase())) {
    return wanted;
  }
  let n = 2;
  while (taken.has(`${wanted.trim()} (${n})`.toLocaleLowerCase())) {
    n += 1;
  }
  return `${wanted.trim()} (${n})`;
}

function touch(deck: Deck, now: number): Deck {
  return { ...deck, updatedAt: iso(now) };
}

function withColumn(
  deck: Deck,
  columnId: string,
  change: (column: Column) => Column,
): Deck {
  return {
    ...deck,
    columns: deck.columns.map((column) =>
      column.id === columnId ? change(column) : column,
    ),
  };
}

function newCard(fields: CardFields, id: string, now: number): Card {
  const stamp = iso(now);
  return {
    ...fields,
    tags: [...fields.tags],
    id,
    archived: false,
    archivedColumnId: "",
    createdAt: stamp,
    updatedAt: stamp,
  };
}

/**
 * A fresh deck. The caller names its starting columns — the service
 * passes the localized "To do · Doing · Done" (the model stays pure);
 * none means an empty board.
 */
export function createDeck(options: {
  name: string;
  columnNames?: readonly string[];
  id?: string;
  now?: number;
}): Deck | null {
  const name = cleanTitle(options.name);
  if (name === null) {
    return null;
  }
  const now = options.now ?? Date.now();
  const stamp = iso(now);
  const columns: Column[] = [];
  const taken = new Set<string>();
  for (const raw of options.columnNames ?? []) {
    const columnName = cleanTitle(raw);
    if (columnName === null) {
      continue;
    }
    let id = createId("col", now);
    while (taken.has(id)) {
      id = createId("col", now);
    }
    taken.add(id);
    columns.push({ id, name: columnName, cardIds: [] });
  }
  return {
    id: options.id ?? createId("deck", now),
    schemaVersion: DECK_SCHEMA_VERSION,
    name,
    createdAt: stamp,
    updatedAt: stamp,
    columns,
    cards: {},
  };
}

export function renameDeck(
  deck: Deck,
  name: string,
  now: number = Date.now(),
): Deck | null {
  const clean = cleanTitle(name);
  return clean === null ? null : touch({ ...deck, name: clean }, now);
}

/** A new column at the end of the row. */
export function addColumn(
  deck: Deck,
  name: string,
  options: { id?: string; now?: number } = {},
): Deck | null {
  const clean = cleanTitle(name);
  if (clean === null) {
    return null;
  }
  const now = options.now ?? Date.now();
  return touch(
    {
      ...deck,
      columns: [
        ...deck.columns,
        { id: options.id ?? createId("col", now), name: clean, cardIds: [] },
      ],
    },
    now,
  );
}

export function renameColumn(
  deck: Deck,
  columnId: string,
  name: string,
  now: number = Date.now(),
): Deck | null {
  const clean = cleanTitle(name);
  if (clean === null) {
    return null;
  }
  return touch(
    withColumn(deck, columnId, (column) => ({ ...column, name: clean })),
    now,
  );
}

/**
 * Move a column to `toIndex` (clamped into the row). A no-op that
 * returns null when the column is unknown or already there.
 */
export function moveColumn(
  deck: Deck,
  columnId: string,
  toIndex: number,
  now: number = Date.now(),
): Deck | null {
  const from = deck.columns.findIndex((column) => column.id === columnId);
  if (from < 0) {
    return null;
  }
  const target = Math.min(
    Math.max(0, Math.trunc(toIndex)),
    deck.columns.length - 1,
  );
  if (target === from) {
    return null;
  }
  const columns = [...deck.columns];
  const [moved] = columns.splice(from, 1);
  columns.splice(target, 0, moved!);
  return touch({ ...deck, columns }, now);
}

/**
 * Delete a column. Its cards are archived, never destroyed — each one
 * keeps the column it left, so Restore puts it back where it was.
 */
export function deleteColumn(
  deck: Deck,
  columnId: string,
  now: number = Date.now(),
): Deck | null {
  const column = deck.columns.find((c) => c.id === columnId);
  if (!column) {
    return null;
  }
  const cards = { ...deck.cards };
  for (const cardId of column.cardIds) {
    const card = cards[cardId];
    if (card) {
      cards[cardId] = {
        ...card,
        archived: true,
        archivedColumnId: columnId,
        updatedAt: iso(now),
      };
    }
  }
  return touch(
    { ...deck, columns: deck.columns.filter((c) => c.id !== columnId), cards },
    now,
  );
}

/** A new card at the bottom of a column. */
export function addCard(
  deck: Deck,
  columnId: string,
  raw: Partial<CardFields>,
  options: { id?: string; now?: number } = {},
): Deck | null {
  const fields = normalizeCardFields(raw);
  if (fields === null) {
    return null;
  }
  const column = deck.columns.find((c) => c.id === columnId);
  if (!column) {
    return null;
  }
  const now = options.now ?? Date.now();
  const card = newCard(fields, options.id ?? createId("card", now), now);
  return touch(
    {
      ...deck,
      cards: { ...deck.cards, [card.id]: card },
      columns: deck.columns.map((c) =>
        c.id === columnId ? { ...c, cardIds: [...c.cardIds, card.id] } : c,
      ),
    },
    now,
  );
}

/** Edit a card's fields (active or archived alike). */
export function updateCard(
  deck: Deck,
  cardId: string,
  raw: Partial<CardFields>,
  now: number = Date.now(),
): Deck | null {
  const card = deck.cards[cardId];
  const fields = normalizeCardFields(raw);
  if (!card || fields === null) {
    return null;
  }
  return touch(
    {
      ...deck,
      cards: {
        ...deck.cards,
        [cardId]: {
          ...card,
          ...fields,
          tags: [...fields.tags],
          updatedAt: iso(now),
        },
      },
    },
    now,
  );
}

/**
 * Move a card to `toIndex` of a column — the drag's drop and the
 * column picker both land here. `toIndex` is clamped into the target
 * after the card has left its column, so "the end" is always a valid
 * slot. Null when the card or the column is unknown, or the card is
 * archived (Restore is its way back).
 */
export function moveCard(
  deck: Deck,
  cardId: string,
  toColumnId: string,
  toIndex: number,
  now: number = Date.now(),
): Deck | null {
  const target = deck.columns.find((c) => c.id === toColumnId);
  const card = deck.cards[cardId];
  if (!target || !card || card.archived) {
    return null;
  }
  const from = columnOfCard(deck, cardId);
  const remaining =
    from?.id === toColumnId
      ? target.cardIds.filter((id) => id !== cardId)
      : target.cardIds;
  const index = Math.min(Math.max(0, Math.trunc(toIndex)), remaining.length);
  const columns = deck.columns.map((column) => {
    if (column.id === toColumnId) {
      const ids = [...remaining];
      ids.splice(index, 0, cardId);
      return { ...column, cardIds: ids };
    }
    return column.cardIds.includes(cardId)
      ? { ...column, cardIds: column.cardIds.filter((id) => id !== cardId) }
      : column;
  });
  return touch({ ...deck, columns }, now);
}

/** Take a card off the board and keep it. */
export function archiveCard(
  deck: Deck,
  cardId: string,
  now: number = Date.now(),
): Deck | null {
  const card = deck.cards[cardId];
  if (!card || card.archived) {
    return null;
  }
  const from = columnOfCard(deck, cardId);
  return touch(
    {
      ...deck,
      cards: {
        ...deck.cards,
        [cardId]: {
          ...card,
          archived: true,
          archivedColumnId: from?.id ?? "",
          updatedAt: iso(now),
        },
      },
      columns: deck.columns.map((column) =>
        column.cardIds.includes(cardId)
          ? { ...column, cardIds: column.cardIds.filter((id) => id !== cardId) }
          : column,
      ),
    },
    now,
  );
}

/**
 * Bring an archived card back, at the bottom of `toColumnId` — by
 * default the column it left, else the deck's first column. Null when
 * the card is not archived or the deck has no column to receive it.
 */
export function restoreCard(
  deck: Deck,
  cardId: string,
  toColumnId?: string,
  now: number = Date.now(),
): Deck | null {
  const card = deck.cards[cardId];
  if (!card || !card.archived) {
    return null;
  }
  const target =
    deck.columns.find(
      (column) => column.id === (toColumnId ?? card.archivedColumnId),
    ) ?? deck.columns[0];
  if (!target) {
    return null;
  }
  return touch(
    {
      ...deck,
      cards: {
        ...deck.cards,
        [cardId]: { ...card, archived: false, updatedAt: iso(now) },
      },
      columns: deck.columns.map((column) =>
        column.id === target.id
          ? { ...column, cardIds: [...column.cardIds, cardId] }
          : column,
      ),
    },
    now,
  );
}

/** Remove a card for good (active or archived). */
export function deleteCard(
  deck: Deck,
  cardId: string,
  now: number = Date.now(),
): Deck | null {
  if (!deck.cards[cardId]) {
    return null;
  }
  const cards = { ...deck.cards };
  delete cards[cardId];
  return touch(
    {
      ...deck,
      cards,
      columns: deck.columns.map((column) =>
        column.cardIds.includes(cardId)
          ? { ...column, cardIds: column.cardIds.filter((id) => id !== cardId) }
          : column,
      ),
    },
    now,
  );
}

/** One imported card: the column it names (by name), its fields, its state. */
export interface ImportedRow {
  column: string;
  fields: CardFields;
  archived: boolean;
}

/**
 * Build a deck from imported rows (the CSV import's new deck): columns
 * in first-use order, cards in row order — so the file reads like the
 * board. Rows naming a blank column land in an "Inbox" column (the
 * caller's name for it); nothing is refused once the fields are valid.
 */
export function deckFromRows(options: {
  name: string;
  rows: readonly ImportedRow[];
  inboxName: string;
  id?: string;
  now?: number;
}): Deck | null {
  const now = options.now ?? Date.now();
  const deck = createDeck({ name: options.name, id: options.id, now });
  if (deck === null) {
    return null;
  }
  return appendRowsToDeck(deck, options.rows, options.inboxName, now);
}

/**
 * Append imported rows to a deck (the CSV import into the open deck):
 * a column the deck lacks is created at the end of the row, a card
 * lands at the bottom of its column, and nothing existing is touched.
 */
export function appendRowsToDeck(
  deck: Deck,
  rows: readonly ImportedRow[],
  inboxName: string,
  now: number = Date.now(),
): Deck {
  let next = deck;
  for (const row of rows) {
    const wanted = cleanTitle(row.column) ?? inboxName;
    let column = next.columns.find(
      (c) => c.name.toLocaleLowerCase() === wanted.toLocaleLowerCase(),
    );
    if (!column) {
      const withColumn = addColumn(next, wanted, { now });
      if (withColumn === null) {
        continue;
      }
      next = withColumn;
      column = next.columns[next.columns.length - 1]!;
    }
    const cardId = createId("card", now);
    const stamp = iso(now);
    const fields = normalizeCardFields(row.fields);
    if (fields === null) {
      continue;
    }
    next = {
      ...next,
      updatedAt: stamp,
      cards: {
        ...next.cards,
        [cardId]: {
          ...fields,
          tags: [...fields.tags],
          id: cardId,
          archived: row.archived,
          archivedColumnId: row.archived ? column.id : "",
          createdAt: stamp,
          updatedAt: stamp,
        },
      },
      columns: row.archived
        ? next.columns
        : next.columns.map((c) =>
            c.id === column!.id ? { ...c, cardIds: [...c.cardIds, cardId] } : c,
          ),
    };
  }
  return next;
}

/**
 * Adopt a parsed deck into the current shape — the store's reader, the
 * backup's import path and the CSV import's. Missing optional fields
 * fall back to their defaults; a card id a column names but the deck
 * lacks is dropped from the column; a card no column holds and that is
 * not archived becomes archived (it was on its way out). Returns null
 * when the file is not a deck this build can read (no id, no name, or
 * a future schema).
 */
export function normalizeDeck(raw: unknown): Deck | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const candidate = raw as Partial<Deck>;
  if (
    typeof candidate.schemaVersion === "number" &&
    candidate.schemaVersion > DECK_SCHEMA_VERSION
  ) {
    return null;
  }
  const name = cleanTitle(
    typeof candidate.name === "string" ? candidate.name : "",
  );
  if (name === null || !Array.isArray(candidate.columns)) {
    return null;
  }
  const id =
    typeof candidate.id === "string" && isSafeId(candidate.id)
      ? candidate.id
      : createId("deck");
  const rawCards =
    typeof candidate.cards === "object" && candidate.cards !== null
      ? (candidate.cards as Record<string, unknown>)
      : {};
  const cards: Record<string, Card> = {};
  const stamp = iso(Date.now());
  for (const [key, value] of Object.entries(rawCards)) {
    const card = value as Partial<Card>;
    const fields = normalizeCardFields({
      title: card.title,
      tags: Array.isArray(card.tags) ? card.tags : [],
      description: card.description,
      dueOn: card.dueOn,
      dueTime: card.dueTime,
    });
    if (fields === null) {
      continue;
    }
    const cardId = isSafeId(key) ? key : createId("card");
    cards[cardId] = {
      ...fields,
      id: cardId,
      archived: Boolean(card.archived),
      archivedColumnId:
        typeof card.archivedColumnId === "string" ? card.archivedColumnId : "",
      createdAt: typeof card.createdAt === "string" ? card.createdAt : stamp,
      updatedAt: typeof card.updatedAt === "string" ? card.updatedAt : stamp,
    };
  }
  const columns: Column[] = [];
  const seenColumns = new Set<string>();
  for (const rawColumn of candidate.columns as unknown[]) {
    const column = rawColumn as Partial<Column>;
    const columnName = cleanTitle(
      typeof column?.name === "string" ? column.name : "",
    );
    if (columnName === null) {
      continue;
    }
    let columnId =
      typeof column.id === "string" &&
      isSafeId(column.id) &&
      !seenColumns.has(column.id)
        ? column.id
        : createId("col");
    while (seenColumns.has(columnId)) {
      columnId = createId("col");
    }
    seenColumns.add(columnId);
    const cardIds: string[] = [];
    for (const rawId of Array.isArray(column.cardIds) ? column.cardIds : []) {
      const cardId = String(rawId);
      if (
        cards[cardId] &&
        !cards[cardId]!.archived &&
        !cardIds.includes(cardId)
      ) {
        cardIds.push(cardId);
      }
    }
    columns.push({ id: columnId, name: columnName, cardIds });
  }
  // A card no column holds, not marked archived, is adopted as archived
  // — kept, never shown on the board.
  for (const [cardId, card] of Object.entries(cards)) {
    if (!card.archived && !columns.some((c) => c.cardIds.includes(cardId))) {
      cards[cardId] = { ...card, archived: true };
    }
  }
  return {
    id,
    schemaVersion: DECK_SCHEMA_VERSION,
    name,
    createdAt:
      typeof candidate.createdAt === "string" ? candidate.createdAt : stamp,
    updatedAt:
      typeof candidate.updatedAt === "string" ? candidate.updatedAt : stamp,
    columns,
    cards,
  };
}

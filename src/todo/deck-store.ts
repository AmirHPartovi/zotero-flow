import { getString } from "../utils/locale";
import { sessionDataDir } from "../store/session-store";
import {
  DECK_SCHEMA_VERSION,
  addCard,
  addColumn,
  appendRowsToDeck,
  archiveCard,
  createDeck,
  deleteCard,
  deleteColumn,
  deckFromRows,
  moveCard,
  moveColumn,
  normalizeDeck,
  renameColumn,
  renameDeck,
  restoreCard,
  uniqueName,
  updateCard,
  type CardFields,
  type Deck,
  type ImportedRow,
} from "./model";

/**
 * Deck persistence (FR-17 / #86, ARCHITECTURE §3–§4): one JSON file per
 * deck under `[profile]/zotero-flow/decks/<deckId>.json` — a deck is
 * the unit of delete, export and damage.
 *
 * Design notes (the session store's, applied to a document):
 * - Every write is an atomic rewrite: the text goes to a temp file
 *   next to the target and is moved over it (a rename on the same
 *   filesystem), so a crash at the worst moment leaves the old deck or
 *   the new one — never half of either.
 * - Every mutation runs inside `DeckStore`'s serialized write tail as
 *   a read-modify-write of the file's current content, so two windows
 *   never interleave and no view ever writes a stale copy back.
 * - A file that cannot be adopted (unreadable, not JSON, not a deck)
 *   is *quarantined* — renamed `….corrupt-<timestamp>`, never deleted —
 *   so one damaged deck cannot take the collection down. A deck from a
 *   future schema is not damage: it is left exactly as it is.
 * - The backup/restore path (FR-13 / #22) reuses the same reader:
 *   `readAllDecks` for the envelope, `normalizeDeck` to adopt on import,
 *   and "replace" moves the whole `decks/` folder into
 *   `replaced-<timestamp>` rather than deleting it.
 */

const DECKS_DIR = "decks";
const DECK_FILE = /^(deck_[a-z0-9]+_[a-f0-9]{4})\.json$/;

/** `[profile]/zotero-flow/decks` (or `dir/decks` when tests override). */
export function decksDir(dir?: string): string {
  return PathUtils.join(sessionDataDir(dir), DECKS_DIR);
}

function deckFilePath(deckId: string, dir?: string): string {
  return PathUtils.join(decksDir(dir), `${deckId}.json`);
}

/** The file text: compact JSON, one trailing newline (the canonical form). */
export function serializeDeck(deck: Deck): string {
  return `${JSON.stringify(deck)}\n`;
}

/** Quarantine a damaged deck file: renamed, never deleted. */
async function quarantine(path: string, reason: unknown): Promise<void> {
  ztoolkit.log(`Deck file unreadable, quarantining: ${String(reason)}`);
  try {
    await IOUtils.move(path, `${path}.corrupt-${Date.now()}`);
  } catch (error) {
    ztoolkit.log(`Quarantine failed: ${String(error)}`);
  }
}

/**
 * Read and adopt one deck file. Null when the file is missing, when it
 * was quarantined, or when it carries a future schema (left alone).
 */
export async function readDeckFile(
  deckId: string,
  dir?: string,
): Promise<Deck | null> {
  const path = deckFilePath(deckId, dir);
  if (!(await IOUtils.exists(path))) {
    return null;
  }
  let text: string;
  try {
    text = await IOUtils.readUTF8(path);
  } catch (error) {
    await quarantine(path, error);
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    await quarantine(path, error);
    return null;
  }
  const version = (parsed as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (typeof version === "number" && version > DECK_SCHEMA_VERSION) {
    ztoolkit.log(
      `Deck ${deckId} is from a newer schema (${version}); left as is`,
    );
    return null;
  }
  const deck = normalizeDeck(parsed);
  if (deck === null) {
    await quarantine(path, "not a deck");
    return null;
  }
  return deck;
}

/**
 * Atomically replace a deck's file with `deck` (the session store's
 * temp-file-and-rename: `IOUtils.writeAtomic` does not exist on the
 * oldest supported major). A leftover temp is inert — nothing reads
 * `*.tmp`.
 */
export async function writeDeckFile(deck: Deck, dir?: string): Promise<void> {
  await IOUtils.makeDirectory(decksDir(dir), { ignoreExisting: true });
  const path = deckFilePath(deck.id, dir);
  const tmpPath = `${path}.tmp`;
  await IOUtils.writeUTF8(tmpPath, serializeDeck(deck), { mode: "overwrite" });
  await IOUtils.move(tmpPath, path);
}

/** Remove a deck's file; false when there was none. */
export async function deleteDeckFile(
  deckId: string,
  dir?: string,
): Promise<boolean> {
  const path = deckFilePath(deckId, dir);
  if (!(await IOUtils.exists(path))) {
    return false;
  }
  await IOUtils.remove(path);
  return true;
}

/** The deck ids the folder holds (quarantine copies and temps excluded). */
async function listDeckIds(dir?: string): Promise<string[]> {
  const folder = decksDir(dir);
  if (!(await IOUtils.exists(folder))) {
    return [];
  }
  let children: string[];
  try {
    children = await IOUtils.getChildren(folder);
  } catch {
    return [];
  }
  return children
    .map((child) => DECK_FILE.exec(PathUtils.filename(child))?.[1] ?? "")
    .filter((id) => id !== "")
    .sort();
}

/** Every deck of the folder, newest first. */
export async function readAllDecks(dir?: string): Promise<Deck[]> {
  const decks: Deck[] = [];
  for (const id of await listDeckIds(dir)) {
    const deck = await readDeckFile(id, dir);
    if (deck) {
      decks.push(deck);
    }
  }
  return decks.sort(
    (a, b) =>
      b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
  );
}

/** Write several decks (the restore path), each atomically. */
export async function writeDecks(
  decks: readonly Deck[],
  dir?: string,
): Promise<void> {
  for (const deck of decks) {
    await writeDeckFile(deck, dir);
  }
}

/**
 * Move the whole `decks/` folder into `targetDir` (the restore-in-place
 * "replace" path): the previous decks stay recoverable by hand, nothing
 * is deleted. Returns whether anything was moved.
 */
export async function moveDecksAside(
  targetDir: string,
  dir?: string,
): Promise<boolean> {
  const folder = decksDir(dir);
  if (!(await IOUtils.exists(folder))) {
    return false;
  }
  await IOUtils.makeDirectory(targetDir, { ignoreExisting: true });
  await IOUtils.move(folder, PathUtils.join(targetDir, DECKS_DIR));
  return true;
}

/** Outcome of one startup migration pass over the deck folder. */
export interface DeckMigrationReport {
  scannedFiles: number;
  rewrittenFiles: number;
}

/**
 * Bring every deck file to the current schema (the session store's
 * startup pass, on decks): a file whose stored form is not the canonical
 * serialization of its adopted deck is rewritten atomically. Quarantine
 * copies, temps and future-schema files are left alone; the pass never
 * throws — a failed file is logged and skipped.
 */
export async function migrateDecks(dir?: string): Promise<DeckMigrationReport> {
  const report: DeckMigrationReport = { scannedFiles: 0, rewrittenFiles: 0 };
  for (const id of await listDeckIds(dir)) {
    report.scannedFiles += 1;
    const path = deckFilePath(id, dir);
    let text: string;
    try {
      text = await IOUtils.readUTF8(path);
    } catch {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const version = (parsed as { schemaVersion?: unknown } | null)
      ?.schemaVersion;
    if (typeof version === "number" && version > DECK_SCHEMA_VERSION) {
      continue;
    }
    const deck = normalizeDeck(parsed);
    if (deck === null || serializeDeck(deck) === text) {
      continue;
    }
    try {
      await writeDeckFile(deck, dir);
      report.rewrittenFiles += 1;
    } catch (error) {
      ztoolkit.log(`Deck migration rewrite failed for ${id}: ${String(error)}`);
    }
  }
  return report;
}

/** What the store tells its listeners after a change. */
export interface DeckEvent {
  type: "create" | "update" | "delete" | "restore";
  /** The deck that changed ("restore" names none — everything may have). */
  deckId: string | null;
}

export type DeckListener = (event: DeckEvent) => void;

/** The store's default column names — the localized To do · Doing · Done. */
export function defaultColumnNames(): string[] {
  return [
    getString("todo-default-column-todo"),
    getString("todo-default-column-doing"),
    getString("todo-default-column-done"),
  ];
}

/**
 * The deck service: the folder behind one serialized write tail, plus
 * a change notification every open To-Do window follows. The views call
 * these methods and never touch a file; `Zotero.Flow.api.decks` is the
 * production instance.
 */
export class DeckStore {
  private writes: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<DeckListener>();

  constructor(readonly options: { dir?: string; now?: () => number } = {}) {}

  /** Serialize a mutation behind every other one (the write tail). */
  exclusive<T>(op: () => Promise<T>): Promise<T> {
    const result = this.writes.then(op);
    this.writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private emit(event: DeckEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        ztoolkit.log(`Deck listener failed: ${String(error)}`);
      }
    }
  }

  /** Every deck, newest first. */
  list(): Promise<Deck[]> {
    return this.exclusive(() => readAllDecks(this.options.dir));
  }

  read(deckId: string): Promise<Deck | null> {
    return this.exclusive(() => readDeckFile(deckId, this.options.dir));
  }

  /** A new deck with the default columns; null when the name is blank. */
  create(name: string, columnNames?: readonly string[]): Promise<Deck | null> {
    return this.exclusive(async () => {
      const deck = createDeck({
        name,
        columnNames: columnNames ?? defaultColumnNames(),
        now: this.now(),
      });
      if (deck === null) {
        return null;
      }
      await writeDeckFile(deck, this.options.dir);
      this.emit({ type: "create", deckId: deck.id });
      return deck;
    });
  }

  /**
   * The one write path: read the file's current content, apply the
   * model's rule, write the result back — all inside the tail. Null
   * when the deck is gone or the rule refused (a stale view, a blank
   * name); the file is untouched then.
   */
  mutate(
    deckId: string,
    change: (deck: Deck) => Deck | null,
  ): Promise<Deck | null> {
    return this.exclusive(async () => {
      const current = await readDeckFile(deckId, this.options.dir);
      if (current === null) {
        return null;
      }
      const next = change(current);
      if (next === null) {
        return null;
      }
      await writeDeckFile(next, this.options.dir);
      this.emit({ type: "update", deckId });
      return next;
    });
  }

  /** Remove a deck for good; false when there was none. */
  remove(deckId: string): Promise<boolean> {
    return this.exclusive(async () => {
      const removed = await deleteDeckFile(deckId, this.options.dir);
      if (removed) {
        this.emit({ type: "delete", deckId });
      }
      return removed;
    });
  }

  renameDeck(deckId: string, name: string): Promise<Deck | null> {
    return this.mutate(deckId, (deck) => renameDeck(deck, name, this.now()));
  }

  addColumn(deckId: string, name: string): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      addColumn(deck, name, { now: this.now() }),
    );
  }

  renameColumn(
    deckId: string,
    columnId: string,
    name: string,
  ): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      renameColumn(deck, columnId, name, this.now()),
    );
  }

  moveColumn(
    deckId: string,
    columnId: string,
    toIndex: number,
  ): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      moveColumn(deck, columnId, toIndex, this.now()),
    );
  }

  deleteColumn(deckId: string, columnId: string): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      deleteColumn(deck, columnId, this.now()),
    );
  }

  addCard(
    deckId: string,
    columnId: string,
    fields: Partial<CardFields>,
  ): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      addCard(deck, columnId, fields, { now: this.now() }),
    );
  }

  updateCard(
    deckId: string,
    cardId: string,
    fields: Partial<CardFields>,
  ): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      updateCard(deck, cardId, fields, this.now()),
    );
  }

  moveCard(
    deckId: string,
    cardId: string,
    toColumnId: string,
    toIndex: number,
  ): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      moveCard(deck, cardId, toColumnId, toIndex, this.now()),
    );
  }

  archiveCard(deckId: string, cardId: string): Promise<Deck | null> {
    return this.mutate(deckId, (deck) => archiveCard(deck, cardId, this.now()));
  }

  restoreCard(
    deckId: string,
    cardId: string,
    toColumnId?: string,
  ): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      restoreCard(deck, cardId, toColumnId, this.now()),
    );
  }

  deleteCard(deckId: string, cardId: string): Promise<Deck | null> {
    return this.mutate(deckId, (deck) => deleteCard(deck, cardId, this.now()));
  }

  /** Append imported rows to a deck (the CSV import into the open deck). */
  importRows(
    deckId: string,
    rows: readonly ImportedRow[],
    inboxName: string,
  ): Promise<Deck | null> {
    return this.mutate(deckId, (deck) =>
      appendRowsToDeck(deck, rows, inboxName, this.now()),
    );
  }

  /**
   * Import new decks (the CSV import on the decks page): each group
   * becomes a deck of its own, its name kept clear of every existing
   * one. Returns the decks as written.
   */
  async importDecks(
    groups: readonly { name: string; rows: readonly ImportedRow[] }[],
    inboxName: string,
  ): Promise<Deck[]> {
    return this.exclusive(async () => {
      const existing = (await readAllDecks(this.options.dir)).map(
        (d) => d.name,
      );
      const written: Deck[] = [];
      for (const group of groups) {
        const name = uniqueName(existing, group.name.trim() || "Deck");
        const deck = deckFromRows({
          name,
          rows: group.rows,
          inboxName,
          now: this.now(),
        });
        if (deck === null) {
          continue;
        }
        await writeDeckFile(deck, this.options.dir);
        existing.push(deck.name);
        this.emit({ type: "create", deckId: deck.id });
        written.push(deck);
      }
      return written;
    });
  }

  /** Announce a restore: every open window re-reads everything. */
  announceRestore(): void {
    this.emit({ type: "restore", deckId: null });
  }

  /** Follow the store's changes; the returned function stops following. */
  subscribe(listener: DeckListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.listeners.clear();
  }
}

/** The production store (the data folder, the real clock). */
export const deckStore = new DeckStore();

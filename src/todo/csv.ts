import { CSV_BOM, CSV_TAG_SEPARATOR, csvLine } from "../stats/export";
import type { FileDialogHost } from "../ui/file-dialogs";
import { getString } from "../utils/locale";
import {
  archivedCards,
  normalizeCardFields,
  type Card,
  type Deck,
  type ImportedRow,
} from "./model";

/**
 * The To-Do CSV shapes (FR-17 / #91, ARCHITECTURE §4). Two shapes share
 * one row: a **deck file** is one row per card — `column, title, tags,
 * due date, due time, description, archived` — and a **collection file**
 * adds a leading `deck` column. Columns appear in first-use order and
 * cards in row order, so the file reads like the board.
 *
 * The session CSV's conventions apply (FR-13 / #22): RFC 4180 quoting
 * through the shared `csvField` / `csvLine`, a UTF-8 BOM, CRLF line
 * ends, tags joined with `; `, the deadline as typed (local calendar
 * values — #74), empty fields left empty. The CSV is the spreadsheet
 * copy; the JSON backup is the lossless one.
 */

/** The deck file's documented column order. */
export const DECK_CSV_COLUMNS = [
  "column",
  "title",
  "tags",
  "due date",
  "due time",
  "description",
  "archived",
] as const;

/** The collection file's leading column — its presence names the shape. */
export const COLLECTION_DECK_COLUMN = "deck";

const CSV_LINE_END = "\r\n";

/** The archived column's current name, or empty when it is gone. */
function columnNameOf(deck: Deck, columnId: string): string {
  return deck.columns.find((column) => column.id === columnId)?.name ?? "";
}

function cardRow(deck: Deck, card: Card, columnName: string): string[] {
  return [
    columnName,
    card.title,
    card.tags.join(CSV_TAG_SEPARATOR),
    card.dueOn,
    card.dueTime,
    card.description,
    card.archived ? "true" : "false",
  ];
}

/** One deck as a deck file (BOM, header, rows: columns in order, then archived). */
export function deckToCsv(deck: Deck): string {
  const lines = [csvLine(DECK_CSV_COLUMNS)];
  for (const column of deck.columns) {
    for (const cardId of column.cardIds) {
      const card = deck.cards[cardId];
      if (card) {
        lines.push(csvLine(cardRow(deck, card, column.name)));
      }
    }
  }
  for (const card of archivedCards(deck)) {
    lines.push(
      csvLine(cardRow(deck, card, columnNameOf(deck, card.archivedColumnId))),
    );
  }
  return `${CSV_BOM}${lines.join(CSV_LINE_END)}${CSV_LINE_END}`;
}

/** Every deck as one collection file, deck after deck. */
export function decksToCsv(decks: readonly Deck[]): string {
  const lines = [csvLine([COLLECTION_DECK_COLUMN, ...DECK_CSV_COLUMNS])];
  for (const deck of decks) {
    for (const column of deck.columns) {
      for (const cardId of column.cardIds) {
        const card = deck.cards[cardId];
        if (card) {
          lines.push(csvLine([deck.name, ...cardRow(deck, card, column.name)]));
        }
      }
    }
    for (const card of archivedCards(deck)) {
      lines.push(
        csvLine([
          deck.name,
          ...cardRow(deck, card, columnNameOf(deck, card.archivedColumnId)),
        ]),
      );
    }
  }
  return `${CSV_BOM}${lines.join(CSV_LINE_END)}${CSV_LINE_END}`;
}

/** A parsed CSV: its header and its rows (every row padded to the header). */
export interface ParsedCsv {
  header: string[];
  rows: string[][];
}

/**
 * An RFC 4180 reader: a leading BOM, CRLF or LF line ends, quoted
 * fields holding commas, quotes (doubled) and line breaks. The header
 * is required; rows are padded or trimmed to its width.
 */
export function parseCsvText(text: string): ParsedCsv | null {
  const source = text.startsWith(CSV_BOM) ? text.slice(1) : text;
  const records: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]!;
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") {
        i += 1;
      }
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim() !== "")) {
        records.push(row);
      }
      row = [];
    } else {
      field += char;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) {
    records.push(row);
  }
  const header = records.shift();
  if (!header) {
    return null;
  }
  const width = header.length;
  return {
    header: header.map((cell) => cell.trim()),
    rows: records.map((cells) => {
      const padded = cells.slice(0, width);
      while (padded.length < width) {
        padded.push("");
      }
      return padded;
    }),
  };
}

/** What a To-Do CSV holds: one deck's cards, or several decks'. */
export interface TodoImport {
  kind: "deck" | "collection";
  /** Deck after deck in file order; a deck file holds exactly one. */
  groups: { name: string; rows: ImportedRow[] }[];
  /** Rows that could not be adopted (no title, an impossible date). */
  skipped: number;
}

/** The column name a row with a blank column lands in. */
export const INBOX_COLUMN = "Inbox";

/**
 * Adopt a To-Do CSV's rows: the shape from the header (a leading `deck`
 * column names a collection file), one group per deck, every valid row
 * an imported card. Null when the header is not a To-Do shape.
 */
export function parseTodoCsv(
  text: string,
  fallbackName = "",
): TodoImport | null {
  const parsed = parseCsvText(text);
  if (!parsed) {
    return null;
  }
  const header = parsed.header.map((cell) => cell.toLocaleLowerCase());
  const collection = header[0] === COLLECTION_DECK_COLUMN;
  const expected = collection
    ? [COLLECTION_DECK_COLUMN, ...DECK_CSV_COLUMNS]
    : DECK_CSV_COLUMNS;
  if (header.join("|") !== expected.join("|")) {
    return null;
  }
  const offset = collection ? 1 : 0;
  const groups: { name: string; rows: ImportedRow[] }[] = [];
  const groupFor = (name: string): { name: string; rows: ImportedRow[] } => {
    const clean = name.trim() || fallbackName.trim() || "Deck";
    let group = groups.find((g) => g.name === clean);
    if (!group) {
      group = { name: clean, rows: [] };
      groups.push(group);
    }
    return group;
  };
  let skipped = 0;
  for (const cells of parsed.rows) {
    const fields = normalizeCardFields({
      title: cells[offset + 1] ?? "",
      tags: (cells[offset + 2] ?? "").split(";"),
      dueOn: cells[offset + 3] ?? "",
      dueTime: cells[offset + 4] ?? "",
      description: cells[offset + 5] ?? "",
    });
    if (fields === null) {
      skipped += 1;
      continue;
    }
    groupFor(collection ? (cells[0] ?? "") : "").rows.push({
      column: cells[offset] ?? "",
      fields,
      archived: (cells[offset + 6] ?? "").trim().toLocaleLowerCase() === "true",
    });
  }
  return { kind: collection ? "collection" : "deck", groups, skipped };
}

/** A deck name as a file-name-safe stem (`/`, `:` and friends become `_`). */
export function fileSafeName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned === "" ? "deck" : cleaned;
}

/** `zotero-flow-todo-<deck>.csv` / `zotero-flow-todo-all-decks.csv`. */
export function todoCsvFileName(deckName?: string): string {
  return deckName === undefined
    ? "zotero-flow-todo-all-decks.csv"
    : `zotero-flow-todo-${fileSafeName(deckName)}.csv`;
}

export interface TodoCsvExportOptions {
  readonly title: string;
  readonly defaultName: string;
}

/** Write a To-Do CSV through a save dialog; null when cancelled. */
export async function exportTodoCsv(
  text: string,
  host: FileDialogHost,
  options: TodoCsvExportOptions,
): Promise<string | null> {
  const path = await host.save({
    title: options.title,
    defaultName: options.defaultName,
    filterTitle: getString("export-filter-csv"),
    filterPattern: "*.csv",
  });
  if (path === null) {
    return null;
  }
  await IOUtils.writeUTF8(path, text, { mode: "overwrite" });
  return path;
}

export type TodoCsvRead =
  | { readonly ok: true; readonly path: string; readonly text: string }
  | { readonly ok: false; readonly problem: "cancelled" | "unreadable" };

/** Read a To-Do CSV through an open dialog. */
export async function readTodoCsv(host: FileDialogHost): Promise<TodoCsvRead> {
  const path = await host.open({
    title: getString("todo-import-title"),
    filterTitle: getString("export-filter-csv"),
    filterPattern: "*.csv",
  });
  if (path === null) {
    return { ok: false, problem: "cancelled" };
  }
  try {
    return { ok: true, path, text: await IOUtils.readUTF8(path) };
  } catch {
    return { ok: false, problem: "unreadable" };
  }
}

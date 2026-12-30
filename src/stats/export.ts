import type { SessionRecord } from "../store/session-store";
import { getString } from "../utils/locale";
import type { FileDialogHost } from "../ui/file-dialogs";
import type { StatsRange } from "./dashboard";

/**
 * CSV export (FR-13 / #22): Flow's column set plus the Zotero columns —
 * `date, start, end, planned min, actual min, type, item title,
 * collection, tags, interruptions min, completed` — one row per
 * session, focus and breaks alike, oldest first. The serialization is
 * pure (RFC 4180 quoting, a UTF-8 BOM so Excel opens the accents and
 * the em dashes cleanly, CRLF line ends); the only platform touch is
 * the `IOUtils` write. Dates and times are local, the way the log view
 * shows them — the JSON backup is the lossless copy, this one is for
 * spreadsheets.
 *
 * Reconciliation with the dashboard is by construction: the export
 * takes the same records the range shows, so Σ `actual min` over the
 * `focus` rows is the KPI's focus time (the Phase 4 exit criterion,
 * pinned by `test/export.test.ts`).
 */

/** `\uFEFF` — written first so spreadsheet apps read the file as UTF-8. */
export const CSV_BOM = "\uFEFF";

/** The documented column order (FEATURES FR-13). */
export const CSV_COLUMNS = [
  "date",
  "start",
  "end",
  "planned min",
  "actual min",
  "type",
  "item title",
  "collection",
  "tags",
  "interruptions min",
  "completed",
] as const;

/** Tag names are joined with `; ` inside their one cell. */
export const CSV_TAG_SEPARATOR = "; ";

const CSV_LINE_END = "\r\n";

/**
 * Quote one field when RFC 4180 requires it — a comma, a quote, a line
 * break, or surrounding whitespace (which a reader would otherwise
 * strip). Empty fields stay empty.
 */
export function csvField(value: string): string {
  if (/[",\r\n]/.test(value) || /^\s|\s$/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** One CSV line: fields joined with commas, no line end. */
export function csvLine(fields: readonly string[]): string {
  return fields.map(csvField).join(",");
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Local `YYYY-MM-DD` (the log view's day). */
export function csvDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate(),
  )}`;
}

/** Local `HH:MM`. */
export function csvTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** One decimal, no trailing zeros (`25`, `25.2`); `0` for garbage. */
function csvMinutes(value: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "0";
  }
  return String(Math.round(value * 10) / 10);
}

/** A local date + time pair, or two empty cells when unparseable. */
function csvStartEnd(record: SessionRecord): {
  date: string;
  start: string;
  end: string;
} {
  const startedAt = Date.parse(record.startedAt);
  const endedAt = Date.parse(record.endedAt);
  const start = Number.isFinite(startedAt) ? new Date(startedAt) : null;
  const end = Number.isFinite(endedAt) ? new Date(endedAt) : null;
  return {
    date: start ? csvDate(start) : "",
    start: start ? csvTime(start) : "",
    end: end ? csvTime(end) : "",
  };
}

/** The CSV text of a set of records (BOM, header, rows; oldest first). */
export function toCsv(records: readonly SessionRecord[]): string {
  const sorted = [...records].sort((a, b) =>
    a.startedAt.localeCompare(b.startedAt),
  );
  const lines = [csvLine(CSV_COLUMNS)];
  for (const record of sorted) {
    const { date, start, end } = csvStartEnd(record);
    lines.push(
      csvLine([
        date,
        start,
        end,
        csvMinutes(record.plannedMinutes),
        csvMinutes(record.actualMinutes),
        record.type,
        record.itemTitle,
        record.collectionName,
        record.tags.join(CSV_TAG_SEPARATOR),
        csvMinutes(record.interruptionsMinutes),
        record.completed ? "true" : "false",
      ]),
    );
  }
  return `${CSV_BOM}${lines.join(CSV_LINE_END)}${CSV_LINE_END}`;
}

/** The range's records as a CSV file (plain `IOUtils` write, UTF-8). */
export async function writeCsvFile(
  path: string,
  records: readonly SessionRecord[],
): Promise<void> {
  await IOUtils.writeUTF8(path, toCsv(records), { mode: "overwrite" });
}

/**
 * The suggested file name: `zotero-flow-<range>-<today>.csv` — the
 * range the dashboard showed, so a later look knows what the file holds.
 */
export function csvFileName(range: StatsRange, now: Date): string {
  return `zotero-flow-${range}-${csvDate(now)}.csv`;
}

export interface CsvExportOptions {
  /** Where the save dialog comes from (production: Zotero's picker). */
  readonly host: FileDialogHost;
  readonly range: StatsRange;
  /** The clock behind the file name (tests script it). */
  readonly now?: Date;
}

export interface CsvExportResult {
  /** The file written, or null when the dialog was cancelled. */
  readonly path: string | null;
  /** Rows written (0 when cancelled). */
  readonly count: number;
}

/**
 * Export a range's records through a save dialog: the suggested name
 * carries the range and today's date. A cancelled dialog writes
 * nothing and reports null.
 */
export async function exportSessionsCsv(
  records: readonly SessionRecord[],
  options: CsvExportOptions,
): Promise<CsvExportResult> {
  const now = options.now ?? new Date();
  const path = await options.host.save({
    title: getString("stats-export-title"),
    defaultName: csvFileName(options.range, now),
    filterTitle: getString("export-filter-csv"),
    filterPattern: "*.csv",
  });
  if (path === null) {
    return { path: null, count: 0 };
  }
  await writeCsvFile(path, records);
  return { path, count: records.length };
}

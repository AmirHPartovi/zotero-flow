import type { TimerPhase } from "../core/timer";

/**
 * Session log persistence (FR-1 "log the session" / FR-8 foundation,
 * docs/ARCHITECTURE.md §4): one JSONL file per local month under
 * `[profile]/zotero-flow/sessions-YYYY-MM.jsonl` — the same directory
 * the timer checkpoint uses.
 *
 * Design notes:
 * - Appends are pure line appends (`IOUtils.writeUTF8` in `appendOrCreate`
 *   mode), so a crash mid-append can at worst truncate the final line —
 *   never corrupt earlier ones. JSONL is chosen over a single JSON file
 *   for exactly this reason.
 * - A file that cannot be read at all is *quarantined* (renamed to
 *   `*.corrupt-<timestamp>`) — never deleted (ARCHITECTURE §3). A single
 *   malformed line is skipped without touching the rest of the month.
 * - Item/collection/title fields exist in the schema from day one; Phase 1
 *   writes them empty (item linking is FR-7 / Phase 2), so the log format
 *   never has to migrate.
 */

/** Current log schema. Bump + add a migration pass when changing records. */
export const SESSION_SCHEMA_VERSION = 1;

export type SessionType = TimerPhase;

/** One line of `sessions-YYYY-MM.jsonl` (ARCHITECTURE §4 data model). */
export interface SessionRecord {
  id: string;
  schemaVersion: number;
  type: SessionType;
  /** ISO 8601 timestamps, local timezone offset included. */
  startedAt: string;
  endedAt: string;
  /** One decimal, e.g. 25.2 (matches the documented example). */
  plannedMinutes: number;
  actualMinutes: number;
  completed: boolean;
  broken: boolean;
  interruptionsMinutes: number;
  /** Zotero item/collection snapshot — frozen at session time (FR-7). */
  itemId: string;
  itemTitle: string;
  collectionId: string;
  collectionName: string;
  tags: string[];
  note: string;
  commitmentMode: boolean;
}

const DATA_DIR = "zotero-flow";

/** `[profile]/zotero-flow` (or a test-provided override). */
export function sessionDataDir(dir?: string): string {
  return dir ?? PathUtils.join(PathUtils.profileDir, DATA_DIR);
}

/** `sessions-YYYY-MM.jsonl` for the month containing `date` (local time). */
export function sessionFilePath(date: Date, dir?: string): string {
  return PathUtils.join(
    sessionDataDir(dir),
    `sessions-${monthKeyOf(date)}.jsonl`,
  );
}

/** Local-time `YYYY-MM` key used for file names and range walks. */
export function monthKeyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function isSessionType(value: unknown): value is SessionType {
  return value === "focus" || value === "shortBreak" || value === "longBreak";
}

function toMinutes(ms: number): number {
  return Math.round((ms / 60_000) * 10) / 10;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Parse and validate one JSONL line. Returns null for blank lines,
 * malformed JSON and records that do not match schema version 1 — a bad
 * line must never take the whole month down with it.
 */
export function parseSessionLine(line: string): SessionRecord | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const record = raw as Partial<SessionRecord>;
  if (
    record.schemaVersion !== SESSION_SCHEMA_VERSION ||
    !isSessionType(record.type) ||
    typeof record.startedAt !== "string" ||
    Number.isNaN(Date.parse(record.startedAt)) ||
    typeof record.endedAt !== "string" ||
    Number.isNaN(Date.parse(record.endedAt))
  ) {
    return null;
  }
  return {
    id: typeof record.id === "string" && record.id ? record.id : "",
    schemaVersion: SESSION_SCHEMA_VERSION,
    type: record.type,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    plannedMinutes: finiteOr(record.plannedMinutes, 0),
    actualMinutes: finiteOr(record.actualMinutes, 0),
    completed: Boolean(record.completed),
    broken: Boolean(record.broken),
    interruptionsMinutes: finiteOr(record.interruptionsMinutes, 0),
    itemId: typeof record.itemId === "string" ? record.itemId : "",
    itemTitle: typeof record.itemTitle === "string" ? record.itemTitle : "",
    collectionId:
      typeof record.collectionId === "string" ? record.collectionId : "",
    collectionName:
      typeof record.collectionName === "string" ? record.collectionName : "",
    tags: Array.isArray(record.tags)
      ? record.tags.filter((tag): tag is string => typeof tag === "string")
      : [],
    note: typeof record.note === "string" ? record.note : "",
    commitmentMode: Boolean(record.commitmentMode),
  };
}

/** Monotonic-ish id: `s_<base36 time>_<random>`. */
export function createSessionId(now: number = Date.now()): string {
  const random = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  return `s_${now.toString(36)}_${random}`;
}

/** Milliseconds → the record's minute fields. */
export { toMinutes };

/** Append one session record to its monthly file. */
export async function appendSession(
  record: SessionRecord,
  dir?: string,
): Promise<void> {
  const path = sessionFilePath(new Date(record.startedAt), dir);
  await IOUtils.makeDirectory(sessionDataDir(dir), {
    ignoreExisting: true,
  });
  await IOUtils.writeUTF8(path, `${JSON.stringify(record)}\n`, {
    mode: "appendOrCreate",
  });
}

/**
 * Read one month's records. A missing file is an empty log; an unreadable
 * file is quarantined (renamed, never deleted) and reported as empty so a
 * corrupt month can't break the whole log.
 */
export async function readMonthSessions(
  monthKey: string,
  dir?: string,
): Promise<SessionRecord[]> {
  const path = PathUtils.join(
    sessionDataDir(dir),
    `sessions-${monthKey}.jsonl`,
  );
  if (!(await IOUtils.exists(path))) {
    return [];
  }
  let text: string;
  try {
    text = await IOUtils.readUTF8(path);
  } catch (error) {
    ztoolkit.log(`Session file unreadable, quarantining: ${String(error)}`);
    try {
      await IOUtils.move(path, `${path}.corrupt-${Date.now()}`);
    } catch (quarantineError) {
      // Quarantine is best-effort; the month reads as empty either way.
      ztoolkit.log(`Quarantine failed: ${String(quarantineError)}`);
    }
    return [];
  }
  const records: SessionRecord[] = [];
  for (const line of text.split("\n")) {
    const record = parseSessionLine(line);
    if (record) {
      records.push(record);
    }
  }
  return records;
}

/** All records whose `startedAt` falls in `[start, end)` — month by month. */
export async function getSessionsBetween(
  start: Date,
  end: Date,
  dir?: string,
): Promise<SessionRecord[]> {
  const records: SessionRecord[] = [];
  const startTime = start.getTime();
  const endTime = end.getTime();
  // Walk months from the first file that could contain `start`.
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  while (cursor.getTime() <= endTime) {
    const month = await readMonthSessions(monthKeyOf(cursor), dir);
    for (const record of month) {
      const at = Date.parse(record.startedAt);
      if (at >= startTime && at < endTime) {
        records.push(record);
      }
    }
    cursor.setMonth(cursor.getMonth() + 1);
  }
  records.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return records;
}

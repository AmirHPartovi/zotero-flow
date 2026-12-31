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
 * - Edits and deletes (#13 items 4–5) run on the atomic rewrite path:
 *   the month is re-serialized, written to a temp file next to the
 *   target and moved over it (a rename on the same filesystem), so a
 *   crash at the worst moment leaves either the old month or the new
 *   one — never a half-written file. Lines that cannot be adopted into
 *   the current schema (malformed JSON, future `schemaVersion`s) are
 *   carried through every rewrite verbatim: a rewrite must never be
 *   the thing that loses logged history.
 * - A `schemaVersion` migration pass (`migrateSessions`, #13 item 5)
 *   runs on startup: every monthly file is examined, records stored
 *   against an older shape are adopted into the current schema, and
 *   only files that actually changed are rewritten. While v1 is the
 *   only schema the pass is near-trivial by construction — the hook is
 *   what makes a future bump a one-PR affair.
 * - A file that cannot be read at all is *quarantined* (renamed to
 *   `*.corrupt-<timestamp>`) — never deleted (ARCHITECTURE §3). A single
 *   malformed line is skipped without touching the rest of the month.
 * - The backup/restore path (FR-13 / #22) reuses the same machinery:
 *   `listAllSessions` reads the whole log, a restore re-adopts every
 *   record through `parseSessionLine` (so an older backup migrates on
 *   import exactly like a startup), and "replace" moves the previous
 *   month files into a `replaced-<timestamp>` folder rather than
 *   deleting them.
 * - Item/collection/title fields exist in the schema from day one; Phase 1
 *   writes them empty (item linking is FR-7 / Phase 2), so the log format
 *   never has to migrate.
 */

/** Current log schema. Bump + add a migration step when changing records. */
export const SESSION_SCHEMA_VERSION = 1;

export type SessionType = TimerPhase;

/** One line of `sessions-YYYY-MM.jsonl` (ARCHITECTURE §4 data model). */
export interface SessionRecord {
  id: string;
  schemaVersion: number;
  type: SessionType;
  /**
   * ISO 8601 timestamps in UTC (`…Z`). Every surface renders them in
   * the computer's local time, building dates from their parts — never
   * from a date-only string (ARCHITECTURE §4, #74).
   */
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

/** Outcome of one startup migration pass (see `migrateSessions`). */
export interface MigrationReport {
  /** Monthly log files examined (anything matching `sessions-*.jsonl`). */
  scannedFiles: number;
  /** Files rewritten because at least one line changed shape. */
  rewrittenFiles: number;
  /** Records adopted from a pre-current schema shape into the current one. */
  migratedRecords: number;
}

const DATA_DIR = "zotero-flow";

/** `[profile]/zotero-flow` (or a test-provided override). */
export function sessionDataDir(dir?: string): string {
  return dir ?? PathUtils.join(PathUtils.profileDir, DATA_DIR);
}

/** `sessions-YYYY-MM.jsonl` for the month containing `date` (local time). */
export function sessionFilePath(date: Date, dir?: string): string {
  return monthFilePath(monthKeyOf(date), dir);
}

/** `sessions-<monthKey>.jsonl` inside the data directory. */
function monthFilePath(monthKey: string, dir?: string): string {
  return PathUtils.join(sessionDataDir(dir), `sessions-${monthKey}.jsonl`);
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
 * One physical line of a monthly file as the rewrite path sees it.
 * A session line carries its record plus two facts: `canonical` — the
 * stored line is byte-identical to the record's current-schema
 * serialization, so nothing in it needs touching — and `legacy` — the
 * stored line predates the current schema, so rewriting it counts as a
 * migration. Raw lines are anything the current schema cannot adopt
 * (blank text, malformed JSON, records from a future version); they
 * travel through every rewrite verbatim.
 */
type LogLine =
  | {
      kind: "session";
      record: SessionRecord;
      canonical: boolean;
      legacy: boolean;
    }
  | { kind: "raw"; text: string };

/**
 * Normalize a parsed JSON object into the current record shape.
 * Missing optional fields fall back to their documented defaults; an
 * id-less record (a pre-id legacy line) gets one derived from its
 * start time — stable per record, so two passes agree. Returns null
 * when the line does not carry the minimum a session record needs
 * (known type, parseable timestamps) — the caller then keeps the raw
 * line verbatim instead.
 */
function normalizeSessionRecord(
  record: Partial<SessionRecord>,
): SessionRecord | null {
  if (
    !isSessionType(record.type) ||
    typeof record.startedAt !== "string" ||
    Number.isNaN(Date.parse(record.startedAt)) ||
    typeof record.endedAt !== "string" ||
    Number.isNaN(Date.parse(record.endedAt))
  ) {
    return null;
  }
  return {
    id:
      typeof record.id === "string" && record.id
        ? record.id
        : createSessionId(Date.parse(record.startedAt)),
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

/** Adopt one raw file line for the rewrite/migration path. */
function adoptSessionLine(line: string): LogLine {
  const trimmed = line.trim();
  if (!trimmed) {
    // Blank lines carry nothing — dropped by a rewrite that happens for
    // other reasons, never a reason for one.
    return { kind: "raw", text: "" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: "raw", text: trimmed };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { kind: "raw", text: trimmed };
  }
  const candidate = parsed as Partial<SessionRecord>;
  const version = candidate.schemaVersion;
  // A future version's records are beyond this build — keep the line
  // verbatim (the strict reader skips it) rather than mangling it.
  if (typeof version === "number" && version > SESSION_SCHEMA_VERSION) {
    return { kind: "raw", text: trimmed };
  }
  const record = normalizeSessionRecord(candidate);
  if (!record) {
    return { kind: "raw", text: trimmed };
  }
  return {
    kind: "session",
    record,
    canonical: JSON.stringify(record) === trimmed,
    legacy: version !== SESSION_SCHEMA_VERSION,
  };
}

/**
 * Parse and validate one JSONL line for reads. Strict by design: only
 * records in the current schema shape parse — the startup migration
 * pass brings files up to it — and anything else reads as null, so a
 * bad line can never take the whole month down with it.
 */
export function parseSessionLine(line: string): SessionRecord | null {
  const adopted = adoptSessionLine(line);
  return adopted.kind === "session" ? adopted.record : null;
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
 * Read one month's raw text. `null` when the file is missing — or,
 * with `quarantine`, when it cannot be read (the unreadable file is
 * renamed to `*.corrupt-<timestamp>`, never deleted, so a corrupt
 * month cannot break the whole log). The rewrite path reads with
 * quarantine off: a file it cannot read is left exactly as it is.
 */
async function readMonthText(
  monthKey: string,
  dir?: string,
  quarantine = true,
): Promise<string | null> {
  const path = monthFilePath(monthKey, dir);
  if (!(await IOUtils.exists(path))) {
    return null;
  }
  try {
    return await IOUtils.readUTF8(path);
  } catch (error) {
    if (!quarantine) {
      return null;
    }
    ztoolkit.log(`Session file unreadable, quarantining: ${String(error)}`);
    try {
      await IOUtils.move(path, `${path}.corrupt-${Date.now()}`);
    } catch (quarantineError) {
      // Quarantine is best-effort; the month reads as empty either way.
      ztoolkit.log(`Quarantine failed: ${String(quarantineError)}`);
    }
    return null;
  }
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
  const text = await readMonthText(monthKey, dir);
  if (text === null) {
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

/** Serialize adopted lines back to file text (trailing newline, like appends). */
function serializeLines(lines: LogLine[]): string {
  const parts: string[] = [];
  for (const line of lines) {
    if (line.kind === "session") {
      parts.push(JSON.stringify(line.record));
    } else if (line.text) {
      parts.push(line.text);
    }
  }
  return parts.length > 0 ? `${parts.join("\n")}\n` : "";
}

/**
 * Atomically replace one month's file with the given lines: the text is
 * written to a temp file *next to the target* (same directory → same
 * filesystem → the move is a rename), and `IOUtils.move` renames it into
 * place — a crash leaves the old month or the new one, never a
 * half-written file. A leftover temp (a crash between write and move)
 * is inert: no read path looks at `*.tmp`, and the migration's
 * month-file match does not pick it up. (Written against the plain
 * `writeUTF8` + `move` pair — `IOUtils.writeAtomic` does not exist on
 * Zotero 7 / Firefox 115, the oldest supported major.)
 */
async function writeMonthLines(
  monthKey: string,
  lines: LogLine[],
  dir?: string,
): Promise<void> {
  const path = monthFilePath(monthKey, dir);
  await IOUtils.makeDirectory(sessionDataDir(dir), {
    ignoreExisting: true,
  });
  const tmpPath = `${path}.tmp`;
  await IOUtils.writeUTF8(tmpPath, serializeLines(lines), {
    mode: "overwrite",
  });
  await IOUtils.move(tmpPath, path);
}

/**
 * Replace one stored record (the edit path, #13 item 4's groundwork).
 * `previous` is the record as it was read — the two months are compared
 * through it, so an edit that moves a session across a month boundary
 * appends it to the new month first, then removes it from the old one
 * (a crash inside that window leaves a duplicate the reader tolerates —
 * never a loss). Returns false when the id is not in the month being
 * edited (a stale view); the file is left untouched in that case.
 */
export async function updateSession(
  previous: SessionRecord,
  next: SessionRecord,
  dir?: string,
): Promise<boolean> {
  const fromMonth = monthKeyOf(new Date(previous.startedAt));
  const toMonth = monthKeyOf(new Date(next.startedAt));
  if (fromMonth !== toMonth) {
    // The append goes first (see above); the id not being in the old
    // month anymore means someone else already moved it — done.
    await appendSession(next, dir);
    await deleteSession(previous, dir);
    return true;
  }
  const text = await readMonthText(fromMonth, dir, false);
  if (text === null) {
    return false;
  }
  const lines = text.split("\n").map(adoptSessionLine);
  const found = lines.some(
    (line) => line.kind === "session" && line.record.id === previous.id,
  );
  if (!found) {
    return false;
  }
  const updated: LogLine[] = lines.map((line): LogLine =>
    line.kind === "session" && line.record.id === previous.id
      ? { kind: "session", record: next, canonical: false, legacy: false }
      : line,
  );
  await writeMonthLines(fromMonth, updated, dir);
  return true;
}

/**
 * Remove one stored record (the delete path). Identified by id within
 * the record's own month. Returns false when the id is not there (the
 * file is untouched); deleting the last record leaves an empty file
 * that reads as an empty log.
 */
export async function deleteSession(
  record: SessionRecord,
  dir?: string,
): Promise<boolean> {
  const monthKey = monthKeyOf(new Date(record.startedAt));
  const text = await readMonthText(monthKey, dir, false);
  if (text === null) {
    return false;
  }
  const lines = text.split("\n").map(adoptSessionLine);
  const kept = lines.filter(
    (line) => !(line.kind === "session" && line.record.id === record.id),
  );
  if (kept.length === lines.length) {
    return false;
  }
  await writeMonthLines(monthKey, kept, dir);
  return true;
}

/**
 * Bring every monthly log up to the current schema (#13 item 5, runs
 * on startup): each `sessions-*.jsonl` is examined line by line —
 * records stored in an older shape are adopted into the current schema
 * (gaining `schemaVersion` and, when missing, an id); current-schema
 * records whose stored form is not canonical (leftover fields, foreign
 * whitespace) are re-serialized — and the file is rewritten atomically
 * only when something actually changed. Quarantine copies, rewrite
 * temps and anything else in the directory are ignored (the month-file
 * match is anchored on the `.jsonl` tail); the pass never throws — a
 * failed file is logged and skipped — and a missing data directory is
 * a no-op.
 */
export async function migrateSessions(dir?: string): Promise<MigrationReport> {
  const report: MigrationReport = {
    scannedFiles: 0,
    rewrittenFiles: 0,
    migratedRecords: 0,
  };
  const dataDir = sessionDataDir(dir);
  if (!(await IOUtils.exists(dataDir))) {
    return report;
  }
  // Definite after the try/catch: the catch path returns above.
  let children: string[];
  try {
    children = await IOUtils.getChildren(dataDir);
  } catch (error) {
    ztoolkit.log(
      `Cannot list session directory, skipping migration: ${String(error)}`,
    );
    return report;
  }
  for (const child of children) {
    // Month files only — `sessions-YYYY-MM.jsonl` — matched on the
    // full path tail, which leaves quarantine copies (`….corrupt-*`)
    // and rewrite temps (`….tmp`) out by construction.
    const match = /sessions-(\d{4}-\d{2})\.jsonl$/.exec(child);
    if (!match) {
      continue;
    }
    const monthKey = match[1] ?? "";
    report.scannedFiles += 1;
    const text = await readMonthText(monthKey, dir, false);
    if (text === null) {
      continue;
    }
    const lines = text.split("\n").map(adoptSessionLine);
    let changed = false;
    for (const line of lines) {
      if (line.kind === "session" && !line.canonical) {
        changed = true;
        if (line.legacy) {
          report.migratedRecords += 1;
        }
      }
    }
    if (!changed) {
      continue;
    }
    try {
      await writeMonthLines(monthKey, lines, dir);
      report.rewrittenFiles += 1;
    } catch (error) {
      ztoolkit.log(
        `Migration rewrite failed for ${monthKey}: ${String(error)}`,
      );
    }
  }
  return report;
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

/** `sessions-YYYY-MM.jsonl` files of the data directory, in name order. */
async function listMonthFiles(dir?: string): Promise<string[]> {
  const dataDir = sessionDataDir(dir);
  if (!(await IOUtils.exists(dataDir))) {
    return [];
  }
  let children: string[];
  try {
    children = await IOUtils.getChildren(dataDir);
  } catch {
    return [];
  }
  return children
    .filter((child) => /sessions-\d{4}-\d{2}\.jsonl$/.test(child))
    .sort();
}

/** Every record of the whole log, oldest first (FR-13 backup). */
export async function listAllSessions(dir?: string): Promise<SessionRecord[]> {
  const records: SessionRecord[] = [];
  for (const file of await listMonthFiles(dir)) {
    const monthKey = /sessions-(\d{4}-\d{2})\.jsonl$/.exec(file)?.[1] ?? "";
    records.push(...(await readMonthSessions(monthKey, dir)));
  }
  records.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return records;
}

/**
 * Replace one month's file with exactly these records, atomically
 * (the restore path, FR-13): the current-schema serialization of each
 * record, written through the same temp-file-and-rename the edits use.
 * A restore that moves a record into a month rewrites only that month.
 */
export async function replaceMonthSessions(
  monthKey: string,
  records: readonly SessionRecord[],
  dir?: string,
): Promise<void> {
  const lines: LogLine[] = records.map((record) => ({
    kind: "session",
    record,
    canonical: true,
    legacy: false,
  }));
  lines.sort((a, b) =>
    a.kind === "session" && b.kind === "session"
      ? a.record.startedAt.localeCompare(b.record.startedAt)
      : 0,
  );
  await writeMonthLines(monthKey, lines, dir);
}

/**
 * Move every monthly log file into `targetDir` (created if needed) —
 * the restore-in-place path's way of setting the current log aside
 * without deleting anything (FR-13 "replace": the previous log stays
 * recoverable by hand). Returns how many files were moved; a missing
 * data directory or an empty log is a no-op.
 */
export async function moveMonthFilesAside(
  targetDir: string,
  dir?: string,
): Promise<number> {
  const files = await listMonthFiles(dir);
  if (files.length === 0) {
    return 0;
  }
  await IOUtils.makeDirectory(targetDir, { ignoreExisting: true });
  for (const file of files) {
    const name = PathUtils.filename(file);
    await IOUtils.move(file, PathUtils.join(targetDir, name));
  }
  return files.length;
}

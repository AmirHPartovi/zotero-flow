import {
  appendSession,
  listAllSessions,
  monthKeyOf,
  moveMonthFilesAside,
  parseSessionLine,
  replaceMonthSessions,
  sessionDataDir,
  type SessionRecord,
} from "./session-store";
import { getString } from "../utils/locale";
import type { FileDialogHost } from "../ui/file-dialogs";
import type { PrefSnapshot } from "./prefs";
import {
  deckStore,
  moveDecksAside,
  readAllDecks,
  writeDecks,
} from "../todo/deck-store";
import { normalizeDeck, type Deck } from "../todo/model";

/**
 * JSON backup / restore (FR-13 / #22): one file carrying every
 * preference and the whole session log, `schemaVersion`-ed, for moving
 * between machines and profiles. The record shape inside the file is
 * the log's own (`SessionRecord`, one JSON object per entry), so a
 * restore re-adopts every record through the store's
 * `parseSessionLine` — the same path the startup migration takes — and
 * an older backup migrates on import exactly like an older log does on
 * launch.
 *
 * Two restore policies, chosen by the user:
 * - **merge** adds the backup's sessions the log does not have yet
 *   (by id) and leaves everything else alone — two machines' logs
 *   become one, nothing already here is touched;
 * - **replace** moves the current monthly files into a
 *   `replaced-<timestamp>` folder (nothing deleted — the previous log
 *   stays recoverable by hand), writes the backup's months fresh and
 *   applies the backup's preferences.
 *
 * File operations are plain IOUtils calls; the caller serializes them
 * behind the engine's write tail (`SessionService.exclusive`).
 */

/** The `format` marker every backup carries. */
export const BACKUP_FORMAT = "zotero-flow-backup";
/**
 * The backup envelope's schema (the records and decks carry their own).
 * 2: the envelope gained the To-Do decks (FR-17 / #86) — an older
 * plugin refuses a newer file instead of silently dropping them.
 */
export const BACKUP_SCHEMA_VERSION = 2;

export interface SessionBackup {
  readonly format: typeof BACKUP_FORMAT;
  readonly schemaVersion: number;
  /** ISO 8601, the moment the backup was written. */
  readonly exportedAt: string;
  readonly preferences: PrefSnapshot;
  readonly sessions: readonly SessionRecord[];
  /** The To-Do decks (FR-17 / #86); empty in an envelope written before them. */
  readonly decks: readonly Deck[];
}

export interface BackupOptions {
  /** The clock (tests script it so `exportedAt` is deterministic). */
  readonly now?: () => Date;
  /** The To-Do decks to carry (FR-17 / #86); none = an envelope without them. */
  readonly decks?: readonly Deck[];
}

/** Build the backup envelope over a log, a preference snapshot and the decks. */
export function createBackup(
  sessions: readonly SessionRecord[],
  preferences: PrefSnapshot,
  options: BackupOptions = {},
): SessionBackup {
  const now = (options.now ?? (() => new Date()))();
  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    preferences: { ...preferences },
    sessions: [...sessions].sort((a, b) =>
      a.startedAt.localeCompare(b.startedAt),
    ),
    decks: [...(options.decks ?? [])].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    ),
  };
}

/** The file text: pretty JSON, one line per record-friendly field group. */
export function serializeBackup(backup: SessionBackup): string {
  return `${JSON.stringify(backup, null, 2)}\n`;
}

/** Why a file is not a backup this build can restore. */
export type BackupProblem =
  | "unreadable"
  | "invalid-json"
  | "not-a-backup"
  | "unsupported-version"
  | "invalid-shape";

export class BackupError extends Error {
  constructor(
    public readonly problem: BackupProblem,
    detail?: string,
  ) {
    super(detail ?? problem);
    this.name = "BackupError";
  }
}

/**
 * Parse and validate a backup file. Every session entry is adopted
 * through the store's own reader — a record from an older shape comes
 * back in the current one, an entry the store cannot adopt is dropped
 * (counted in `dropped`, never a reason to refuse the file). The
 * envelope itself must be a backup of this format at a schema this
 * build understands; anything else throws `BackupError`.
 */
export function parseBackup(
  text: string,
): SessionBackup & { readonly dropped: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new BackupError("invalid-json", String(error));
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BackupError("not-a-backup");
  }
  const candidate = parsed as Partial<SessionBackup>;
  if (candidate.format !== BACKUP_FORMAT) {
    throw new BackupError("not-a-backup");
  }
  if (
    typeof candidate.schemaVersion !== "number" ||
    !Number.isInteger(candidate.schemaVersion) ||
    candidate.schemaVersion < 1
  ) {
    throw new BackupError("invalid-shape", "schemaVersion");
  }
  if (candidate.schemaVersion > BACKUP_SCHEMA_VERSION) {
    throw new BackupError(
      "unsupported-version",
      String(candidate.schemaVersion),
    );
  }
  if (
    typeof candidate.preferences !== "object" ||
    candidate.preferences === null ||
    Array.isArray(candidate.preferences)
  ) {
    throw new BackupError("invalid-shape", "preferences");
  }
  if (!Array.isArray(candidate.sessions)) {
    throw new BackupError("invalid-shape", "sessions");
  }
  // The decks are optional (a schema-1 envelope predates them); present,
  // they must be an array.
  if (
    candidate.decks !== undefined &&
    candidate.decks !== null &&
    !Array.isArray(candidate.decks)
  ) {
    throw new BackupError("invalid-shape", "decks");
  }
  const preferences: PrefSnapshot = {};
  for (const [key, value] of Object.entries(candidate.preferences)) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      preferences[key] = value;
    }
  }
  const sessions: SessionRecord[] = [];
  let dropped = 0;
  for (const entry of candidate.sessions) {
    // The adoption path: serialize the entry the way a log line would
    // look and let the store's reader normalize (or reject) it.
    let record: SessionRecord | null;
    try {
      record = parseSessionLine(JSON.stringify(entry));
    } catch {
      record = null;
    }
    if (record) {
      sessions.push(record);
    } else {
      dropped += 1;
    }
  }
  return {
    format: BACKUP_FORMAT,
    schemaVersion: candidate.schemaVersion,
    exportedAt:
      typeof candidate.exportedAt === "string" ? candidate.exportedAt : "",
    preferences,
    sessions,
    decks: parseDecks(candidate.decks, (count) => {
      dropped += count;
    }),
    dropped,
  };
}

/**
 * Adopt every deck entry through the model's reader — the deck
 * counterpart of the session adoption above: an older deck comes back
 * in the current shape, an entry the model cannot adopt is dropped
 * (counted, never a reason to refuse the file).
 */
function parseDecks(
  entries: unknown,
  onDropped: (count: number) => void,
): Deck[] {
  const decks: Deck[] = [];
  if (!Array.isArray(entries)) {
    return decks;
  }
  let dropped = 0;
  for (const entry of entries) {
    const deck = normalizeDeck(entry);
    if (deck) {
      decks.push(deck);
    } else {
      dropped += 1;
    }
  }
  onDropped(dropped);
  return decks;
}

/** How a restore treats what the log already holds. */
export type RestoreMode = "merge" | "replace";

export interface RestoreOptions {
  /** The data directory (tests: a throwaway one). */
  readonly dir?: string;
  /** Applies the backup's preferences (replace only); tests stub it. */
  readonly applyPreferences?: (prefs: PrefSnapshot) => number;
  /** The clock behind the `replaced-<timestamp>` folder name. */
  readonly now?: () => number;
}

export interface RestoreReport {
  readonly mode: RestoreMode;
  /** Sessions written to the log (merge: the new ones; replace: all). */
  readonly added: number;
  /** Sessions the log already had (merge only). */
  readonly skipped: number;
  /** Preferences written (replace only; 0 without an applier). */
  readonly preferencesApplied: number;
  /** Where the previous monthly files were moved (replace only). */
  readonly previousLogDir: string | null;
  /** Decks written (merge: the new ones; replace: all of a schema-2 envelope). */
  readonly decksAdded: number;
  /** Decks the folder already had (merge only). */
  readonly decksSkipped: number;
}

/**
 * Restore a parsed backup into the log under the chosen policy. Must
 * run behind the engine's write tail (`SessionService.exclusive`).
 */
export async function restoreBackup(
  backup: SessionBackup,
  mode: RestoreMode,
  options: RestoreOptions = {},
): Promise<RestoreReport> {
  const dir = options.dir;
  if (mode === "merge") {
    const existing = new Set(
      (await listAllSessions(dir)).map((record) => record.id),
    );
    let added = 0;
    let skipped = 0;
    for (const record of backup.sessions) {
      if (existing.has(record.id)) {
        skipped += 1;
        continue;
      }
      await appendSession(record, dir);
      existing.add(record.id);
      added += 1;
    }
    // The decks merge the same way, by id (FR-17 / #86), behind the
    // deck store's own tail so a drag in another window cannot interleave.
    const decksAdded = await deckStore.exclusive(async () => {
      const existingDecks = new Set(
        (await readAllDecks(dir)).map((deck) => deck.id),
      );
      const newDecks: Deck[] = [];
      for (const deck of backup.decks) {
        if (existingDecks.has(deck.id)) {
          continue;
        }
        newDecks.push(deck);
        existingDecks.add(deck.id);
      }
      await writeDecks(newDecks, dir);
      return newDecks.length;
    });
    deckStore.announceRestore();
    return {
      mode,
      added,
      skipped,
      preferencesApplied: 0,
      previousLogDir: null,
      decksAdded,
      decksSkipped: backup.decks.length - decksAdded,
    };
  }
  // Replace: set the current log aside whole, then write the backup's
  // months fresh. A crash between the two leaves the previous log in
  // the aside folder — recoverable by hand, never lost.
  const stamp = (options.now ?? (() => Date.now()))();
  const previousDir = PathUtils.join(
    sessionDataDir(dir),
    `replaced-${new Date(stamp).toISOString().replace(/[:.]/g, "-")}`,
  );
  const moved = await moveMonthFilesAside(previousDir, dir);
  const byMonth = new Map<string, SessionRecord[]>();
  for (const record of backup.sessions) {
    const month = monthKeyOf(new Date(record.startedAt));
    const bucket = byMonth.get(month) ?? [];
    bucket.push(record);
    byMonth.set(month, bucket);
  }
  for (const [month, records] of byMonth) {
    await replaceMonthSessions(month, records, dir);
  }
  // The decks follow the envelope's schema (FR-17 / #86): a schema-2
  // envelope sets the current decks aside beside the log and writes
  // its own; an envelope written before the decks leaves them untouched.
  let decksAdded = 0;
  if (backup.schemaVersion >= 2) {
    decksAdded = await deckStore.exclusive(async () => {
      await moveDecksAside(previousDir, dir);
      await writeDecks(backup.decks, dir);
      return backup.decks.length;
    });
  }
  deckStore.announceRestore();
  const preferencesApplied =
    options.applyPreferences?.(backup.preferences) ?? 0;
  return {
    mode,
    added: backup.sessions.length,
    skipped: 0,
    preferencesApplied,
    previousLogDir: moved > 0 ? previousDir : null,
    decksAdded,
    decksSkipped: 0,
  };
}

export interface BackupFileResult {
  /** The file written, or null when the dialog was cancelled. */
  readonly path: string | null;
}

export interface BackupFileOptions {
  /** The clock behind the file name's date (tests script it). */
  readonly now?: () => Date;
}

/**
 * The backup's suggested name: `zotero-flow-backup-<date>.json`, the
 * date built from the computer's local calendar — never a slice of the
 * UTC `exportedAt`, which reads as the previous day in a zone ahead of
 * UTC around local midnight (the #74 rule).
 */
export function backupFileName(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `zotero-flow-backup-${now.getFullYear()}-${pad(
    now.getMonth() + 1,
  )}-${pad(now.getDate())}.json`;
}

/** Write a backup through a save dialog (`.json`, pretty-printed). */
export async function writeBackupFile(
  backup: SessionBackup,
  host: FileDialogHost,
  options: BackupFileOptions = {},
): Promise<BackupFileResult> {
  const now = (options.now ?? (() => new Date()))();
  const path = await host.save({
    title: getString("backup-save-title"),
    defaultName: backupFileName(now),
    filterTitle: getString("export-filter-json"),
    filterPattern: "*.json",
  });
  if (path === null) {
    return { path: null };
  }
  await IOUtils.writeUTF8(path, serializeBackup(backup), { mode: "overwrite" });
  return { path };
}

export type ReadBackupResult =
  | { readonly ok: true; readonly backup: SessionBackup & { dropped: number } }
  | { readonly ok: false; readonly problem: BackupProblem };

/** Read and validate a backup through an open dialog. */
export async function readBackupFile(
  host: FileDialogHost,
): Promise<ReadBackupResult | null> {
  const path = await host.open({
    title: getString("backup-open-title"),
    filterTitle: getString("export-filter-json"),
    filterPattern: "*.json",
  });
  if (path === null) {
    return null;
  }
  let text: string;
  try {
    text = await IOUtils.readUTF8(path);
  } catch {
    return { ok: false, problem: "unreadable" };
  }
  try {
    return { ok: true, backup: parseBackup(text) };
  } catch (error) {
    return {
      ok: false,
      problem: error instanceof BackupError ? error.problem : "invalid-json",
    };
  }
}

import { type GoalConfig } from "./aggregate";
import { getPref } from "../store/prefs";
import {
  monthKeyOf,
  sessionDataDir,
  type SessionRecord,
} from "../store/session-store";
import type { GoalSnapshot, SessionService } from "../store/session-service";

/**
 * The statistics view's data source (FR-12 / #20): the production
 * `SessionService` satisfies it through this adapter. Every read
 * goes through `listMonth`, which waits for the engine's queued
 * writes first, so the dashboard never races a session still being
 * appended — the same honesty rule the log view reads under.
 */
export interface StatsSource {
  /**
   * Records started in `[start, end)` — `start` null = the whole
   * log (the All range). Sorted by start time.
   */
  listRange(start: Date | null, end: Date): Promise<SessionRecord[]>;
  /** The goal/streak snapshot (FR-6): the streak card reads it. */
  getGoalSnapshot(): Promise<GoalSnapshot>;
  /** The configured daily goal, in the goal's own unit. */
  getGoalConfig(): GoalConfig;
}

/** The session surface the adapter reads (the service satisfies it). */
export type StatsSession = Pick<
  SessionService,
  "listMonth" | "getGoalSnapshot"
>;

/**
 * The goal as configured in prefs (FR-6), clamped exactly like the
 * session service's own reader — the dashboard's "sessions vs goal"
 * card must scale the same goal the popover footer shows.
 */
export function readGoalConfig(): GoalConfig {
  const minutes = Number(getPref("goalMinutes"));
  const sessions = Number(getPref("goalSessions"));
  return {
    mode: getPref("goalMode") === "sessions" ? "sessions" : "minutes",
    minutes: Number.isFinite(minutes) && minutes >= 1 ? minutes : 120,
    sessions: Number.isFinite(sessions) && sessions >= 1 ? sessions : 8,
  };
}

/** The month keys of every `sessions-YYYY-MM.jsonl` in the data dir. */
async function listAllMonthKeys(dir?: string): Promise<string[]> {
  const dataDir = sessionDataDir(dir);
  try {
    if (!(await IOUtils.exists(dataDir))) {
      return [];
    }
    const children: string[] = await IOUtils.getChildren(dataDir);
    const keys: string[] = [];
    for (const child of children) {
      // Month files only — the migration's own match, so a stray
      // `*.tmp` or quarantined file never reads as a month.
      const match = /sessions-(\d{4}-\d{2})\.jsonl$/.exec(child);
      if (match?.[1]) {
        keys.push(match[1]);
      }
    }
    return keys.sort();
  } catch {
    // Unreadable data dir: an empty log, never a throw.
    return [];
  }
}

/** Every month key that could hold a record in `[start, end]`. */
function monthKeysBetween(start: Date, end: Date): string[] {
  const keys: string[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  while (cursor.getTime() <= end.getTime()) {
    keys.push(monthKeyOf(cursor));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return keys;
}

/** Build the production source over the session service. */
export function createStatsSource(
  session: StatsSession,
  dir?: string,
): StatsSource {
  return {
    async listRange(start, end) {
      const keys =
        start === null
          ? await listAllMonthKeys(dir)
          : monthKeysBetween(start, end);
      const startTime = start?.getTime() ?? Number.NEGATIVE_INFINITY;
      const endTime = end.getTime();
      const records: SessionRecord[] = [];
      for (const key of keys) {
        for (const record of await session.listMonth(key)) {
          const at = Date.parse(record.startedAt);
          if (at >= startTime && at < endTime) {
            records.push(record);
          }
        }
      }
      records.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      return records;
    },
    getGoalSnapshot: () => session.getGoalSnapshot(),
    getGoalConfig: readGoalConfig,
  };
}

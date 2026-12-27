import { computeDayWindow } from "../store/session-service";
import type { SessionRecord } from "../store/session-store";

/**
 * Daily goal & streak math (FR-6 / #11) — pure, no Zotero APIs, no
 * timers: everything here derives from session records, so a streak can
 * never drift from the truth (the issue's "always recalculated from
 * the session log" — there is no stored counter anywhere).
 *
 * The day boundary is the session service's `computeDayWindow` — the
 * one definition (local midnight shifted by `dayStartHour`, 00:00–06:00
 * per FR-6) — so the goal window and every other day-scoped
 * calculation agree by construction.
 *
 * A session counts for the local day its `startedAt` falls in: a
 * 23:50 focus belongs to that day at `dayStartHour` 0, and to the
 * previous day at `dayStartHour` 2 (the night-owl boundary).
 */

/** The goal's shape (docs/ARCHITECTURE.md §4 — `goalMode` & friends). */
export interface GoalConfig {
  mode: "minutes" | "sessions";
  minutes: number;
  sessions: number;
}

/** One local day's focus facts, bucketed from records. */
export interface DayBucket {
  /** The day-window's local start (`dayStartHour` o'clock). */
  readonly start: Date;
  /** Σ `actualMinutes` over the day's focus records — honest total. */
  readonly focusMinutes: number;
  /** Focus records with `completed: true` — the "pomodoro" count. */
  readonly completedFocusSessions: number;
}

/** The goal/streak summary a surface renders. */
export interface StreakInfo {
  /**
   * Consecutive goal-met days ending today (the moment today's goal is
   * met it joins the run) or — while today is still open — ending
   * yesterday: the run exists, today keeps its chance.
   */
  readonly current: number;
  /** The longest run of goal-met days in the scanned records. */
  readonly best: number;
  /** Whether today's goal is already met. */
  readonly goalMetToday: boolean;
}

/** What the day bucketing is fed — anything record-shaped. */
type FocusRecord = Pick<
  SessionRecord,
  "type" | "startedAt" | "actualMinutes" | "completed"
>;

/**
 * The local day key of a moment under a day-start offset — `y-m-d` of
 * the day-window's start (not zero-padded: it is a comparison key,
 * never a file name).
 */
export function dayKey(date: Date, dayStartHour: number): string {
  const { start } = computeDayWindow(date, dayStartHour);
  return `${start.getFullYear()}-${start.getMonth()}-${start.getDate()}`;
}

/**
 * Bucket focus records into local days. Non-focus records are ignored
 * (FR-6: the goal is about focus); each focus record lands in the day
 * containing its start, carrying its honest `actualMinutes` and its
 * completed flag.
 */
export function computeDailyBuckets(
  records: readonly FocusRecord[],
  dayStartHour: number,
): Map<string, DayBucket> {
  const buckets = new Map<string, DayBucket>();
  for (const record of records) {
    if (record.type !== "focus") {
      continue;
    }
    const startedAt = new Date(record.startedAt);
    if (Number.isNaN(startedAt.getTime())) {
      continue;
    }
    const key = dayKey(startedAt, dayStartHour);
    const { start } = computeDayWindow(startedAt, dayStartHour);
    const bucket = buckets.get(key);
    if (bucket) {
      buckets.set(key, {
        ...bucket,
        focusMinutes: bucket.focusMinutes + record.actualMinutes,
        completedFocusSessions:
          bucket.completedFocusSessions + (record.completed ? 1 : 0),
      });
    } else {
      buckets.set(
        key,
        Object.freeze({
          start,
          focusMinutes: record.actualMinutes,
          completedFocusSessions: record.completed ? 1 : 0,
        }),
      );
    }
  }
  return buckets;
}

/** Whether a day met the goal (minutes mode: honest total of focus time). */
export function bucketGoalMet(bucket: DayBucket, goal: GoalConfig): boolean {
  return goal.mode === "minutes"
    ? bucket.focusMinutes >= goal.minutes
    : bucket.completedFocusSessions >= goal.sessions;
}

/** Reconstruct a day-window start from a `y-m-d` key. */
function windowStartForKey(key: string): Date {
  const [year, month, date] = key.split("-").map(Number);
  return new Date(year, month, date);
}

/** The key a window-start date carries (its own local day). */
function keyForDate(start: Date): string {
  return `${start.getFullYear()}-${start.getMonth()}-${start.getDate()}`;
}

/**
 * Count the consecutive goal-met days ending at `lastKey` — a bucket
 * key or an open day's key — stepping local days backward and stopping
 * at the first miss.
 */
function runLengthEndingAt(
  buckets: ReadonlyMap<string, DayBucket>,
  goal: GoalConfig,
  lastKey: string,
): number {
  let count = 0;
  let start = buckets.get(lastKey)?.start ?? windowStartForKey(lastKey);
  for (;;) {
    const bucket = buckets.get(keyForDate(start));
    if (!bucket || !bucketGoalMet(bucket, goal)) {
      return count;
    }
    count += 1;
    // Step one local calendar day back (DST-safe: through the
    // local-time constructor, the same trick computeDayWindow uses).
    start = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() - 1,
    );
  }
}

/**
 * The streak summary: current (ending today, or yesterday while today
 * is open), best (the longest run anywhere in the buckets), and
 * whether today's goal is already met.
 */
export function computeStreaks(
  buckets: ReadonlyMap<string, DayBucket>,
  goal: GoalConfig,
  now: Date,
  dayStartHour: number,
): StreakInfo {
  const todayKey = dayKey(now, dayStartHour);
  const todayBucket = buckets.get(todayKey);
  const goalMetToday = Boolean(todayBucket && bucketGoalMet(todayBucket, goal));
  // While today's goal is still open the current run ends yesterday —
  // today joins the moment it is met ("today counts the moment the
  // goal is met").
  const yesterdayKey = previousDayKey(todayKey);
  const current = goalMetToday
    ? runLengthEndingAt(buckets, goal, todayKey)
    : runLengthEndingAt(buckets, goal, yesterdayKey);

  // Best: walk the buckets oldest→newest, counting consecutive runs.
  const ordered = [...buckets.entries()].sort(
    (a, b) => a[1].start.getTime() - b[1].start.getTime(),
  );
  let best = 0;
  let run = 0;
  let previousStart: Date | null = null;
  for (const [, bucket] of ordered) {
    const met = bucketGoalMet(bucket, goal);
    const consecutive =
      previousStart !== null &&
      Math.round(
        (bucket.start.getTime() - previousStart.getTime()) / 86_400_000,
      ) === 1;
    if (met) {
      run = consecutive ? run + 1 : 1;
      best = Math.max(best, run);
    } else {
      run = 0;
    }
    previousStart = bucket.start;
  }
  return { current, best, goalMetToday };
}

/** The key of the local day before `key`'s day. */
function previousDayKey(key: string): string {
  const start = windowStartForKey(key);
  const previous = new Date(
    start.getFullYear(),
    start.getMonth(),
    start.getDate() - 1,
  );
  return keyForDate(previous);
}

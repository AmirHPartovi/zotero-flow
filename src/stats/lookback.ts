import { computeDailyBuckets, dayKey, type GoalConfig } from "./aggregate";
import { computeDayWindow } from "../store/session-service";
import type { SessionRecord } from "../store/session-store";
import type { StatsWindow } from "./dashboard";

/**
 * The dashboard's look-back surfaces (FR-12 / #21) — pure, like
 * `dashboard.ts`: the 12-week reading heatmap and the per-collection /
 * per-item breakdown tables. The heatmap buckets through the very
 * `computeDailyBuckets` the goal and the streaks use, so its day totals
 * are the dashboard's daily aggregates by construction (the issue's
 * first acceptance criterion); the tables group the same focus records
 * by their frozen link fields, so Σ rows = the range's focus time.
 *
 * Nothing here touches Zotero: records in, numbers out. A year of data
 * (1000+ sessions) is a few milliseconds of arithmetic.
 */

/** The heatmap's horizon in weeks (GitHub-style). */
export const HEATMAP_WEEKS = 12;
/** Filled levels above "no focus" (1–4). */
export const HEATMAP_LEVELS = 4;

/** One day-cell of the heatmap. */
export interface HeatCell {
  /** The day-window key (`y-m-d`, the aggregate's own). */
  readonly key: string;
  /** The day-window's local start. */
  readonly start: Date;
  /** Σ focus minutes of the day (one decimal). */
  readonly focusMinutes: number;
  /** Completed focus sessions of the day. */
  readonly sessions: number;
  /** 0 = no focus; 1–4 = quarters of the daily goal, 4 = met. */
  readonly level: 0 | 1 | 2 | 3 | 4;
}

export interface Heatmap {
  readonly weeks: number;
  /** Column-major: week by week, Monday → Sunday, today last. */
  readonly cells: readonly HeatCell[];
  /** Σ focus minutes over the grid. */
  readonly totalMinutes: number;
  /** Days with any focus. */
  readonly activeDays: number;
  /** Days the goal was met. */
  readonly goalMetDays: number;
}

export interface HeatmapOptions {
  readonly now: Date;
  readonly dayStartHour: number;
  readonly goal: GoalConfig;
  readonly weeks?: number;
}

/** The level of a day against the goal (quarters; 4 = met or beyond). */
function levelOf(fraction: number): HeatCell["level"] {
  if (fraction <= 0) {
    return 0;
  }
  if (fraction >= 1) {
    return 4;
  }
  if (fraction >= 0.5) {
    return 3;
  }
  return fraction >= 0.25 ? 2 : 1;
}

/** The fraction of the daily goal one day achieved (0 without a goal). */
function goalFraction(
  focusMinutes: number,
  sessions: number,
  goal: GoalConfig,
): number {
  if (goal.mode === "minutes") {
    return goal.minutes > 0 ? focusMinutes / goal.minutes : 0;
  }
  return goal.sessions > 0 ? sessions / goal.sessions : 0;
}

/**
 * The 12-week grid ending today: Monday-first columns, the current
 * week partial. Every cell of the horizon is present (empty days
 * included) so the grid is the calendar; cells beyond today are not.
 */
export function computeHeatmap(
  records: readonly SessionRecord[],
  options: HeatmapOptions,
): Heatmap {
  const { now, dayStartHour, goal } = options;
  const weeks = options.weeks ?? HEATMAP_WEEKS;
  const buckets = computeDailyBuckets(records, dayStartHour);
  const today = computeDayWindow(now, dayStartHour).start;
  // Monday-first rows: (getDay() + 6) % 7 maps Monday → 0.
  const rowOf = (date: Date): number => (date.getDay() + 6) % 7;
  const thisMonday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - rowOf(today),
    today.getHours(),
  );
  const firstMonday = new Date(
    thisMonday.getFullYear(),
    thisMonday.getMonth(),
    thisMonday.getDate() - 7 * (weeks - 1),
  );
  const cells: HeatCell[] = [];
  let totalMinutes = 0;
  let activeDays = 0;
  let goalMetDays = 0;
  for (let day = 0; day < weeks * 7; day += 1) {
    const start = new Date(
      firstMonday.getFullYear(),
      firstMonday.getMonth(),
      firstMonday.getDate() + day,
      today.getHours(),
    );
    if (start.getTime() > today.getTime()) {
      break; // the current week beyond today — not rendered
    }
    const key = dayKey(start, dayStartHour);
    const bucket = buckets.get(key);
    const focusMinutes = bucket ? Math.round(bucket.focusMinutes * 10) / 10 : 0;
    const sessions = bucket?.completedFocusSessions ?? 0;
    const level = levelOf(goalFraction(focusMinutes, sessions, goal));
    if (focusMinutes > 0) {
      activeDays += 1;
      totalMinutes += focusMinutes;
    }
    if (level >= HEATMAP_LEVELS) {
      goalMetDays += 1;
    }
    cells.push({ key, start, focusMinutes, sessions, level });
  }
  return {
    weeks,
    cells,
    totalMinutes: Math.round(totalMinutes * 10) / 10,
    activeDays,
    goalMetDays,
  };
}

/** Which table a breakdown groups by. */
export type BreakdownKind = "collection" | "item";

/** One row of a breakdown table. */
export interface BreakdownRow {
  /** The collection / item key ("" for the not-linked row). */
  readonly key: string;
  /** The frozen name (first seen); "" = not linked. */
  readonly name: string;
  /** Σ focus minutes (one decimal). */
  readonly focusMinutes: number;
  /** Completed focus sessions. */
  readonly sessions: number;
  /** Share of the table's whole focus time (0–1), not-linked included. */
  readonly share: number;
  /** Items in a collection row (collection tables only). */
  readonly items: number;
}

export interface Breakdown {
  readonly kind: BreakdownKind;
  /** Linked rows, most focus first, ties by name. */
  readonly rows: readonly BreakdownRow[];
  /** The not-linked remainder (null when every record is linked). */
  readonly unlinked: BreakdownRow | null;
  /** Σ focus minutes of every record in the table (linked or not). */
  readonly totalMinutes: number;
  /** The widest spark bar's minutes (the first row's, or the remainder's). */
  readonly maxMinutes: number;
}

interface RowAccumulator {
  name: string;
  minutes: number;
  sessions: number;
  items: Set<string>;
}

/**
 * Group focus records by their frozen collection or item: focus time,
 * completed sessions, the share of the whole, and (for collections)
 * how many distinct items were read. Records without that link land in
 * the `unlinked` remainder so the shares always add up to 1.
 */
export function computeBreakdown(
  records: readonly SessionRecord[],
  kind: BreakdownKind,
): Breakdown {
  const groups = new Map<string, RowAccumulator>();
  const remainder: RowAccumulator = {
    name: "",
    minutes: 0,
    sessions: 0,
    items: new Set(),
  };
  let totalMinutes = 0;
  for (const record of records) {
    if (record.type !== "focus") {
      continue;
    }
    const minutes = Number.isFinite(record.actualMinutes)
      ? Math.max(0, record.actualMinutes)
      : 0;
    totalMinutes += minutes;
    const key = kind === "collection" ? record.collectionId : record.itemId;
    const name =
      kind === "collection" ? record.collectionName : record.itemTitle;
    const target = key
      ? (groups.get(key) ?? makeGroup(groups, key, name))
      : remainder;
    target.minutes += minutes;
    target.sessions += record.completed ? 1 : 0;
    if (record.itemId) {
      target.items.add(record.itemId);
    }
    if (target !== remainder && !target.name && name) {
      target.name = name;
    }
  }
  const share = (minutes: number): number =>
    totalMinutes > 0 ? minutes / totalMinutes : 0;
  const rows: BreakdownRow[] = [...groups.entries()]
    .map(([key, group]) => ({
      key,
      name: group.name,
      focusMinutes: Math.round(group.minutes * 10) / 10,
      sessions: group.sessions,
      share: share(group.minutes),
      items: group.items.size,
    }))
    .sort(
      (a, b) => b.focusMinutes - a.focusMinutes || a.name.localeCompare(b.name),
    );
  const unlinked =
    remainder.minutes > 0
      ? {
          key: "",
          name: "",
          focusMinutes: Math.round(remainder.minutes * 10) / 10,
          sessions: remainder.sessions,
          share: share(remainder.minutes),
          items: remainder.items.size,
        }
      : null;
  return {
    kind,
    rows,
    unlinked,
    totalMinutes: Math.round(totalMinutes * 10) / 10,
    maxMinutes: Math.max(
      rows[0]?.focusMinutes ?? 0,
      unlinked?.focusMinutes ?? 0,
    ),
  };
}

/** Create a group on first sight (its first spelling of the name wins). */
function makeGroup(
  groups: Map<string, RowAccumulator>,
  key: string,
  name: string,
): RowAccumulator {
  const group: RowAccumulator = {
    name: name.trim(),
    minutes: 0,
    sessions: 0,
    items: new Set(),
  };
  groups.set(key, group);
  return group;
}

/** The records started inside a dashboard window (`start` null = all). */
export function recordsInWindow(
  records: readonly SessionRecord[],
  window: StatsWindow,
): SessionRecord[] {
  const startTime = window.start?.getTime() ?? Number.NEGATIVE_INFINITY;
  const endTime = window.end.getTime();
  return records.filter((record) => {
    const at = Date.parse(record.startedAt);
    return Number.isFinite(at) && at >= startTime && at < endTime;
  });
}

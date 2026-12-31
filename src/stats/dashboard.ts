import { dayKey, type GoalConfig } from "./aggregate";
import { computeDayWindow } from "../store/session-service";
import { colorForTag, normalizeTags } from "../store/tags";
import type { SessionRecord } from "../store/session-store";

/**
 * The statistics dashboard's data (FR-12 / #20) — pure, like
 * `aggregate.ts` beside it: every number the view renders derives
 * from session records here, so the dashboard reconciles with the
 * session log by construction (Phase 4's exit criterion).
 *
 * Ranges are trailing day-windows ending now — Today (the one FR-6
 * day window), Week (the last 7), Month (the last 30) and All (the
 * whole log) — bucketed on the `dayStartHour` boundary the goal and
 * the streaks use, so a 01:00 session at `dayStartHour` 2 counts
 * where the streak counts it. The trend badge compares a range with
 * the equally long window right before it (All has no previous
 * period: no badge).
 *
 * The bar chart stacks each bar's focus minutes by session tag. A
 * session with several tags splits its minutes evenly between them
 * and an untagged session lands in the neutral "untagged" segment —
 * so a bar's segments always add up to the bucket's honest total,
 * which is what makes the chart reconcile with the log (and the CSV,
 * #22).
 */

export type StatsRange = "today" | "week" | "month" | "all";

/** The range control's order (UI-UX-DESIGN §2.6). */
export const STATS_RANGES: readonly StatsRange[] = [
  "today",
  "week",
  "month",
  "all",
];

/** What one bar of the chart spans — derived from the range. */
export type StatsGranularity = "hour" | "day" | "month";

/** The window a range covers; `start` null = the whole log (All). */
export interface StatsWindow {
  readonly start: Date | null;
  /** Exclusive end (now). */
  readonly end: Date;
}

/** One colored slice of a stacked bar. */
export interface TagSegment {
  /** The display spelling (first seen); "" = untagged. */
  readonly tag: string;
  /** The tag's color — every named tag has one; null only for untagged (the neutral). */
  readonly color: string | null;
  readonly minutes: number;
}

/** One stacked bar of the chart (an hour, a day or a month). */
export interface StatsBar {
  /** Stable per bucket within the chart: `h`, `y-m-d` or `y-m`. */
  readonly key: string;
  /** The bucket's local start. */
  readonly start: Date;
  /** Σ segments — the bucket's honest focus total. */
  readonly focusMinutes: number;
  readonly segments: readonly TagSegment[];
}

export interface LegendEntry {
  readonly tag: string;
  readonly color: string | null;
  readonly minutes: number;
}

export interface StatsDashboard {
  readonly range: StatsRange;
  readonly window: StatsWindow;
  /** The equally long window right before (null for All). */
  readonly previousWindow: StatsWindow | null;
  readonly granularity: StatsGranularity;
  /** Σ focus minutes in the window (one decimal, the record convention). */
  readonly focusMinutes: number;
  /** Focus records with `completed: true` — the "pomodoro" count. */
  readonly completedFocusSessions: number;
  /** Every focus record in the window, completed or not. */
  readonly focusRecords: number;
  /** Distinct local days with focus in the window. */
  readonly activeDays: number;
  /** The previous window's focus minutes (null for All). */
  readonly previousFocusMinutes: number | null;
  /**
   * Focus-time change vs the previous window, in whole percent; null
   * for All and whenever the previous window holds nothing (a
   * percentage of zero would be a made-up number).
   */
  readonly trendPercent: number | null;
  /**
   * The range's goal in the goal's unit (the daily goal × the
   * range's days); null for All (no period to scale a daily goal to).
   */
  readonly goalTarget: number | null;
  /** The goal's unit (`goalTarget` is in it); null for All. */
  readonly goalMode: GoalConfig["mode"] | null;
  /** Whether the range met its goal; null for All. */
  readonly goalMet: boolean | null;
  readonly bars: readonly StatsBar[];
  readonly legend: readonly LegendEntry[];
  /** No focus record in the window (the view's empty state). */
  readonly empty: boolean;
}

/** Day count of each trailing window (null = the whole log). */
const RANGE_DAYS: Record<StatsRange, number | null> = {
  today: 1,
  week: 7,
  month: 30,
  all: null,
};

/** All's chart shows monthly bars; this many at most (the most recent). */
export const ALL_MONTH_BARS = 24;

const GRANULARITY: Record<StatsRange, StatsGranularity> = {
  today: "hour",
  week: "day",
  month: "day",
  all: "month",
};

/** A tag slice under construction (keyed by the lower-cased tag). */
interface TagAccumulator {
  spelling: string;
  color: string | null;
  minutes: number;
}

/** One bar under construction: the running total and its tag slices. */
interface BarAccumulator {
  minutes: number;
  readonly byTag: Map<string, TagAccumulator>;
}

/** A chart bar's domain entry: its bucket key and local start. */
interface Bucket {
  readonly key: string;
  readonly start: Date;
}

/** One decimal (the record convention). */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * The local start of the day-window `daysBack` days before the one
 * `now` falls in — DST-safe through the local-time constructor (the
 * same trick `computeDayWindow` uses).
 */
function dayWindowStartsBefore(
  now: Date,
  dayStartHour: number,
  daysBack: number,
): Date {
  const today = computeDayWindow(now, dayStartHour).start;
  return new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - daysBack,
    today.getHours(),
    0,
    0,
    0,
  );
}

/** The window a range covers at `now`. */
export function resolveStatsWindow(
  range: StatsRange,
  now: Date,
  dayStartHour: number,
): StatsWindow {
  const days = RANGE_DAYS[range];
  if (days === null) {
    return { start: null, end: now };
  }
  return {
    start: dayWindowStartsBefore(now, dayStartHour, days - 1),
    end: now,
  };
}

/** The equally long window right before `window` (null for All). */
export function previousStatsWindow(
  range: StatsRange,
  window: StatsWindow,
  dayStartHour: number,
): StatsWindow | null {
  const days = RANGE_DAYS[range];
  if (days === null || window.start === null) {
    return null;
  }
  return {
    start: dayWindowStartsBefore(window.start, dayStartHour, days),
    end: window.start,
  };
}

/**
 * The chart bucket a focus record lands in (per granularity). Hours
 * key on the clock hour alone — a Today window that starts at
 * `dayStartHour` 2 spans two calendar dates, and the window filter
 * has already decided membership.
 */
function bucketKey(
  date: Date,
  granularity: StatsGranularity,
  dayStartHour: number,
): string {
  if (granularity === "hour") {
    return String(date.getHours());
  }
  // Day and month bars bucket on the day-window (not the calendar
  // date), so the chart agrees with the goal and the streaks.
  const day = computeDayWindow(date, dayStartHour).start;
  if (granularity === "day") {
    return dayKey(date, dayStartHour);
  }
  return `${day.getFullYear()}-${day.getMonth()}`;
}

/** The first of the month `months` months after `month`'s first. */
function monthPlus(month: Date, months: number): Date {
  return new Date(month.getFullYear(), month.getMonth() + months, 1);
}

/** Whole months between two month-starts (`to` not before `from`). */
function monthsBetween(from: Date, to: Date): number {
  return (
    (to.getFullYear() - from.getFullYear()) * 12 +
    (to.getMonth() - from.getMonth())
  );
}

/**
 * The full bar domain of a window — every bucket from the window's
 * start to now, empty ones included, so the chart's axis is the
 * calendar, not "days that happened to have a session".
 */
function barDomain(
  window: StatsWindow,
  granularity: StatsGranularity,
  dayStartHour: number,
  earliestBucket: Date | null,
): Bucket[] {
  const out: Bucket[] = [];
  const { end } = window;
  if (granularity === "hour") {
    for (let hour = 0; hour < 24; hour += 1) {
      out.push({
        key: String(hour),
        start: new Date(end.getFullYear(), end.getMonth(), end.getDate(), hour),
      });
    }
    return out;
  }
  if (granularity === "day") {
    const { start } = window;
    if (!start) {
      return out;
    }
    for (
      let cursor = new Date(start.getTime());
      cursor.getTime() < end.getTime();
      cursor = new Date(
        cursor.getFullYear(),
        cursor.getMonth(),
        cursor.getDate() + 1,
        cursor.getHours(),
      )
    ) {
      out.push({
        key: dayKey(cursor, dayStartHour),
        start: new Date(cursor.getTime()),
      });
    }
    return out;
  }
  // Monthly: from the earliest record's month (else the current one)
  // to now, the most recent ALL_MONTH_BARS at most.
  const nowMonth = new Date(end.getFullYear(), end.getMonth(), 1);
  const first = earliestBucket ?? nowMonth;
  const span = Math.min(monthsBetween(first, nowMonth) + 1, ALL_MONTH_BARS);
  for (
    let at = monthPlus(nowMonth, -(span - 1));
    at.getTime() <= nowMonth.getTime();
    at = monthPlus(at, 1)
  ) {
    out.push({
      key: `${at.getFullYear()}-${at.getMonth()}`,
      start: at,
    });
  }
  return out;
}

/** Add `minutes` to a tag slice (creating it with its first spelling). */
function addSlice(
  map: Map<string, TagAccumulator>,
  key: string,
  spelling: string,
  color: string | null,
  minutes: number,
): void {
  const slice = map.get(key);
  if (slice) {
    slice.minutes += minutes;
    return;
  }
  map.set(key, { spelling, color, minutes });
}

/**
 * The slices of a bar (or the legend) as segments: biggest first,
 * ties by name, untagged last — the same order everywhere, so the
 * legend and every bar read consistently.
 */
function slicesOf(map: ReadonlyMap<string, TagAccumulator>): TagSegment[] {
  return [...map.values()]
    .sort(
      (a, b) =>
        b.minutes - a.minutes ||
        Number(a.spelling === "") - Number(b.spelling === "") ||
        a.spelling.localeCompare(b.spelling),
    )
    .map((slice) => ({
      tag: slice.spelling,
      color: slice.color,
      minutes: round1(slice.minutes),
    }));
}

export interface DashboardOptions {
  readonly range: StatsRange;
  readonly now: Date;
  readonly dayStartHour: number;
  readonly goal: GoalConfig;
  /** The `tagColors` mapping (FR-9) — the chart's palette. */
  readonly colors: Record<string, string>;
}

/**
 * The dashboard of one range over the given records — pass the
 * records of the window *and* its predecessor (the source reads both
 * in one range); everything outside both is ignored. Breaks never
 * count: the dashboard, like the goal, is about focus.
 */
export function computeDashboard(
  records: readonly SessionRecord[],
  options: DashboardOptions,
): StatsDashboard {
  const { range, now, dayStartHour, goal, colors } = options;
  const window = resolveStatsWindow(range, now, dayStartHour);
  const previousWindow = previousStatsWindow(range, window, dayStartHour);
  const granularity = GRANULARITY[range];
  const startTime = window.start?.getTime() ?? Number.NEGATIVE_INFINITY;
  const endTime = window.end.getTime();
  const prevStartTime =
    previousWindow?.start?.getTime() ?? Number.POSITIVE_INFINITY;
  const prevEndTime = previousWindow?.end?.getTime() ?? Number.NEGATIVE_INFINITY;

  let focusMinutes = 0;
  let completedFocusSessions = 0;
  let focusRecords = 0;
  let previousMinutes = 0;
  const bars = new Map<string, BarAccumulator>();
  const legend = new Map<string, TagAccumulator>();
  const activeDays = new Set<string>();
  let earliestBucket: Date | null = null;

  for (const record of records) {
    if (record.type !== "focus") {
      continue;
    }
    const date = new Date(record.startedAt);
    const at = date.getTime();
    if (!Number.isFinite(at)) {
      continue;
    }
    const minutes = Number.isFinite(record.actualMinutes)
      ? Math.max(0, record.actualMinutes)
      : 0;
    if (at >= prevStartTime && at < prevEndTime) {
      previousMinutes += minutes;
    }
    if (!(at >= startTime && at < endTime)) {
      continue;
    }
    focusMinutes += minutes;
    focusRecords += 1;
    if (record.completed) {
      completedFocusSessions += 1;
    }
    activeDays.add(dayKey(date, dayStartHour));
    const key = bucketKey(date, granularity, dayStartHour);
    let bar = bars.get(key);
    if (!bar) {
      bar = { minutes: 0, byTag: new Map() };
      bars.set(key, bar);
      const bucketStart = computeDayWindow(date, dayStartHour).start;
      if (
        earliestBucket === null ||
        bucketStart.getTime() < earliestBucket.getTime()
      ) {
        earliestBucket = bucketStart;
      }
    }
    bar.minutes += minutes;
    // Even split between the session's tags; untagged → the neutral.
    // Every named tag has a color (#65 / #68): its palette entry, else
    // the automatic one — the same `colorForTag` the popover's chips and
    // the log's dots resolve through, so the surfaces can't disagree.
    const tags = normalizeTags(record.tags);
    const targets = tags.length > 0 ? tags : [""];
    const share = minutes / targets.length;
    for (const tag of targets) {
      const color = tag === "" ? null : colorForTag(tag, colors);
      addSlice(bar.byTag, tag.toLocaleLowerCase(), tag, color, share);
      addSlice(legend, tag.toLocaleLowerCase(), tag, color, share);
    }
  }

  const outBars: StatsBar[] = barDomain(
    window,
    granularity,
    dayStartHour,
    earliestBucket,
  ).map(({ key, start }) => {
    const bar = bars.get(key);
    return {
      key,
      start,
      focusMinutes: round1(bar?.minutes ?? 0),
      segments: bar ? slicesOf(bar.byTag) : [],
    };
  });

  const days = RANGE_DAYS[range];
  const goalTarget =
    days === null
      ? null
      : goal.mode === "minutes"
        ? goal.minutes * days
        : goal.sessions * days;
  const goalMet =
    goalTarget === null
      ? null
      : goal.mode === "minutes"
        ? focusMinutes >= goalTarget
        : completedFocusSessions >= goalTarget;

  return {
    range,
    window,
    previousWindow,
    granularity,
    focusMinutes: round1(focusMinutes),
    completedFocusSessions,
    focusRecords,
    activeDays: activeDays.size,
    previousFocusMinutes:
      previousWindow === null ? null : round1(previousMinutes),
    trendPercent:
      previousWindow === null || previousMinutes <= 0
        ? null
        : Math.round(
            ((focusMinutes - previousMinutes) / previousMinutes) * 100,
          ),
    goalTarget,
    goalMode: days === null ? null : goal.mode,
    goalMet,
    bars: outBars,
    legend: slicesOf(legend),
    empty: focusRecords === 0,
  };
}

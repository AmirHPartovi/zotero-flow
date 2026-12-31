import "./globals";
import { assert } from "chai";
import { DEFAULT_TAG_COLORS, colorForTag } from "../src/store/tags";
import type { SessionRecord } from "../src/store/session-store";
import {
  ALL_MONTH_BARS,
  computeDashboard,
  previousStatsWindow,
  resolveStatsWindow,
  STATS_RANGES,
  type StatsRange,
} from "../src/stats/dashboard";

/**
 * The statistics dashboard's math (FR-12 / #20): the trailing ranges
 * on the FR-6 day boundary, the tag-colored stacked bars that always
 * add up to the honest totals (Phase 4's exit criterion), the trend
 * against the previous period and the goal scaled to the range.
 */

const MIN = 60_000;

/** Local date helper (the tests run in Zotero's local time). */
function at(
  year: number,
  month: number,
  day: number,
  hours = 10,
  minutes = 0,
): Date {
  return new Date(year, month, day, hours, minutes, 0, 0);
}

/** A fixed "now": Sunday 2026-03-15, 10:00 local. */
const NOW = at(2026, 2, 15, 10, 0);

/** A focus record with the given minutes, start, tags and outcome. */
function focus(
  minutes: number,
  start: Date,
  tags: string[] = [],
  completed = true,
): SessionRecord {
  return {
    id: `s_${start.getTime()}_${Math.random().toString(36).slice(2, 8)}`,
    schemaVersion: 1,
    type: "focus",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + minutes * MIN).toISOString(),
    plannedMinutes: minutes,
    actualMinutes: minutes,
    completed,
    broken: false,
    interruptionsMinutes: 0,
    itemId: "",
    itemTitle: "",
    collectionId: "",
    collectionName: "",
    tags,
    note: "",
    commitmentMode: false,
  };
}

/** A break record — never counted by the dashboard. */
function breakRecord(start: Date): SessionRecord {
  return { ...focus(5, start), type: "shortBreak" };
}

const GOAL_120 = { mode: "minutes", minutes: 120, sessions: 8 } as const;
const COLORS = DEFAULT_TAG_COLORS;

function dash(records: SessionRecord[], range: StatsRange, dayStartHour = 0) {
  return computeDashboard(records, {
    range,
    now: NOW,
    dayStartHour,
    goal: GOAL_120,
    colors: COLORS,
  });
}

/** Σ a bar's segments (one decimal, the record convention). */
function segmentsOf(bar: { segments: readonly { minutes: number }[] }): number {
  return (
    Math.round(bar.segments.reduce((sum, s) => sum + s.minutes, 0) * 10) / 10
  );
}

/** A week of records: today twice, two earlier days, one last week. */
const WEEK_RECORDS = [
  focus(50, at(2026, 2, 15, 9), ["Reading"]),
  focus(30, at(2026, 2, 15, 9, 30), ["Review"]),
  focus(40, at(2026, 2, 13, 14), ["Reading", "Review"]),
  focus(25, at(2026, 2, 10, 16), []),
  focus(90, at(2026, 2, 3, 8), ["Writing"], false),
  breakRecord(at(2026, 2, 15, 10)),
];

/** The night-owl case: 01:30 at a 02:00 day start. */
const NIGHT_OWL = at(2026, 2, 15, 1, 30);
const NIGHT_SESSION = focus(20, at(2026, 2, 15, 1));

/** One focus this week and one last week, for the trend. */
const THIS_WEEK = focus(60, at(2026, 2, 14));
const LAST_WEEK = focus(40, at(2026, 2, 5));

describe("statistics dashboard (FR-12 / #20)", function () {
  describe("the trailing ranges", function () {
    it("Today is the one FR-6 day window", function () {
      const window = resolveStatsWindow("today", NOW, 0);
      assert.equal(window.start!.getTime(), at(2026, 2, 15, 0).getTime());
      assert.equal(window.end.getTime(), NOW.getTime());
    });

    it("Week and Month are the last 7 and 30 day-windows", function () {
      const week = resolveStatsWindow("week", NOW, 0);
      assert.equal(week.start!.getTime(), at(2026, 2, 9, 0).getTime());
      const month = resolveStatsWindow("month", NOW, 0);
      assert.equal(month.start!.getTime(), at(2026, 1, 14, 0).getTime());
    });

    it("honors dayStartHour — a 01:30 session at hour 2 belongs to yesterday's window", function () {
      const now = at(2026, 2, 15, 1, 30);
      const window = resolveStatsWindow("today", now, 2);
      assert.equal(window.start!.getTime(), at(2026, 2, 14, 2).getTime());
      const week = resolveStatsWindow("week", now, 2);
      assert.equal(week.start!.getTime(), at(2026, 2, 8, 2).getTime());
    });

    it("All covers the whole log (no start)", function () {
      const window = resolveStatsWindow("all", NOW, 0);
      assert.isNull(window.start);
      assert.equal(window.end.getTime(), NOW.getTime());
      assert.deepEqual([...STATS_RANGES], ["today", "week", "month", "all"]);
    });

    it("the previous period is the equally long window right before", function () {
      const week = resolveStatsWindow("week", NOW, 0);
      const previous = previousStatsWindow("week", week, 0)!;
      assert.equal(previous.start!.getTime(), at(2026, 2, 2, 0).getTime());
      assert.equal(previous.end.getTime(), week.start!.getTime());
      const today = resolveStatsWindow("today", NOW, 0);
      assert.equal(
        previousStatsWindow("today", today, 0)!.start!.getTime(),
        at(2026, 2, 14, 0).getTime(),
      );
      assert.isNull(
        previousStatsWindow("all", resolveStatsWindow("all", NOW, 0), 0),
      );
    });
  });

  describe("the stacked bars reconcile with the log", function () {
    it("every bar's segments add up to the bar's total", function () {
      const dashboard = dash(WEEK_RECORDS, "week");
      assert.isFalse(dashboard.empty);
      for (const bar of dashboard.bars) {
        assert.equal(segmentsOf(bar), bar.focusMinutes, bar.key);
      }
    });

    it("the bars add up to the KPI, and the KPI to the records", function () {
      const dashboard = dash(WEEK_RECORDS, "week");
      const barTotal =
        Math.round(
          dashboard.bars.reduce((sum, bar) => sum + bar.focusMinutes, 0) * 10,
        ) / 10;
      assert.equal(barTotal, dashboard.focusMinutes);
      assert.equal(dashboard.focusMinutes, 145);
      assert.equal(dashboard.focusRecords, 4);
      assert.equal(dashboard.completedFocusSessions, 4);
      assert.equal(dashboard.activeDays, 3);
    });

    it("the week chart has seven day bars, today last", function () {
      const dashboard = dash(WEEK_RECORDS, "week");
      assert.equal(dashboard.bars.length, 7);
      assert.equal(dashboard.granularity, "day");
      assert.equal(
        dashboard.bars[0]!.start.getTime(),
        at(2026, 2, 9, 0).getTime(),
      );
      assert.equal(
        dashboard.bars[6]!.start.getTime(),
        at(2026, 2, 15, 0).getTime(),
      );
      assert.equal(dashboard.bars[6]!.focusMinutes, 80);
      assert.equal(dashboard.bars[0]!.focusMinutes, 0);
      assert.deepEqual(dashboard.bars[0]!.segments, []);
    });

    it("a Review session contributes a teal segment (the FR-9 acceptance)", function () {
      const dashboard = dash(WEEK_RECORDS, "week");
      const today = dashboard.bars[6]!;
      const review = today.segments.find((s) => s.tag === "Review")!;
      assert.equal(review.color, DEFAULT_TAG_COLORS.Review);
      assert.equal(review.minutes, 30);
      const reading = today.segments.find((s) => s.tag === "Reading")!;
      assert.equal(reading.color, DEFAULT_TAG_COLORS.Reading);
      assert.equal(reading.minutes, 50);
    });

    it("a multi-tag session splits its minutes evenly between the tags", function () {
      const dashboard = dash(WEEK_RECORDS, "week");
      const thursday = dashboard.bars[4]!;
      assert.equal(thursday.focusMinutes, 40);
      assert.deepEqual(
        thursday.segments.map((s) => [s.tag, s.minutes]),
        [
          ["Reading", 20],
          ["Review", 20],
        ],
      );
    });

    it("untagged lands in the neutral; an unknown tag gets its automatic color (#68)", function () {
      const dashboard = dash(WEEK_RECORDS, "week");
      const untagged = dashboard.bars[1]!.segments.find((s) => s.tag === "")!;
      assert.isNull(untagged.color);
      assert.equal(untagged.minutes, 25);
      const unknown = dash(
        [focus(15, at(2026, 2, 15, 9, 30), ["Deep work"])],
        "today",
      );
      assert.equal(unknown.bars[9]!.focusMinutes, 15);
      const segment = unknown.bars[9]!.segments[0]!;
      assert.equal(segment.tag, "Deep work");
      // The same resolver the popover's chips and the log's dots use.
      assert.equal(segment.color, colorForTag("Deep work", COLORS));
      assert.isNotNull(segment.color, "a named tag is never neutral");
      assert.equal(unknown.legend[0]!.color, segment.color);
      assert.equal(unknown.legend[0]!.tag, "Deep work");
    });

    it("case variants of one tag resolve to one color and one segment (#68)", function () {
      const dashboard = dash(
        [
          focus(20, at(2026, 2, 15, 9), ["review"]),
          focus(10, at(2026, 2, 15, 9, 30), ["Review"]),
        ],
        "today",
      );
      assert.lengthOf(dashboard.legend, 1);
      assert.equal(dashboard.legend[0]!.minutes, 30);
      assert.equal(dashboard.legend[0]!.color, DEFAULT_TAG_COLORS.Review);
      // Both sit in the 9 o'clock bar: one segment, one color, 30 minutes.
      const nine = dashboard.bars[9]!.segments;
      assert.lengthOf(nine, 1);
      assert.equal(nine[0]!.minutes, 30);
      assert.equal(nine[0]!.color, DEFAULT_TAG_COLORS.Review);
    });

    it("a recolored palette shows in the chart on the next computation (#68)", function () {
      const recolored = { ...COLORS, Review: "#123456" };
      const dashboard = computeDashboard(WEEK_RECORDS, {
        range: "week",
        now: NOW,
        dayStartHour: 0,
        goal: GOAL_120,
        colors: recolored,
      });
      const review = dashboard.legend.find((entry) => entry.tag === "Review")!;
      assert.equal(review.color, "#123456");
      assert.equal(
        dashboard.bars[6]!.segments.find((s) => s.tag === "Review")!.color,
        "#123456",
      );
      // Reading, untouched in the palette, keeps its color.
      assert.equal(
        dashboard.legend.find((entry) => entry.tag === "Reading")!.color,
        DEFAULT_TAG_COLORS.Reading,
      );
    });

    it("the legend totals the range, biggest tag first, untagged last", function () {
      const legend = dash(WEEK_RECORDS, "week").legend;
      assert.deepEqual(
        legend.map((e) => [e.tag, e.minutes]),
        [
          ["Reading", 70],
          ["Review", 50],
          ["", 25],
        ],
      );
    });

    it("breaks and unparseable records never count", function () {
      const broken = { ...focus(99, NOW), startedAt: "not a date" };
      const dashboard = dash([breakRecord(NOW), broken], "week");
      assert.isTrue(dashboard.empty);
      assert.equal(dashboard.focusMinutes, 0);
    });
  });

  describe("the day boundary", function () {
    function atNight(
      records: SessionRecord[],
      range: StatsRange,
      hour: number,
    ) {
      return computeDashboard(records, {
        range,
        now: NIGHT_OWL,
        dayStartHour: hour,
        goal: GOAL_120,
        colors: COLORS,
      });
    }

    it("a 01:00 session at dayStartHour 2 counts in yesterday's bar and window", function () {
      const today = atNight([NIGHT_SESSION], "today", 2);
      assert.equal(today.focusMinutes, 20);
      const week = atNight([NIGHT_SESSION], "week", 2);
      const yesterdayBar = week.bars.find(
        (bar) => bar.start.getTime() === at(2026, 2, 14, 2).getTime(),
      )!;
      assert.equal(yesterdayBar.focusMinutes, 20);
      assert.equal(week.focusMinutes, 20);
      assert.equal(week.activeDays, 1);
    });

    it("the same session is today's at dayStartHour 0 — the day's first hour bar", function () {
      const today = atNight([NIGHT_SESSION], "today", 0);
      assert.equal(today.focusMinutes, 20);
      assert.equal(today.bars[1]!.focusMinutes, 20);
    });
  });

  describe("the Today chart is the day's hours", function () {
    it("spans 24 hour bars keyed on the clock hour", function () {
      const dashboard = dash(
        [focus(30, at(2026, 2, 15, 9)), focus(10, at(2026, 2, 14, 14))],
        "today",
      );
      assert.equal(dashboard.granularity, "hour");
      assert.equal(dashboard.bars.length, 24);
      assert.equal(dashboard.bars[0]!.key, "0");
      assert.equal(dashboard.bars[9]!.focusMinutes, 30);
      assert.equal(dashboard.bars[9]!.start.getHours(), 9);
      assert.equal(dashboard.focusMinutes, 30);
    });
  });

  describe("the All chart is monthly", function () {
    it("one bar per month spanned by the log, at most 24", function () {
      const records = [
        focus(60, at(2025, 9, 3)),
        focus(60, at(2026, 0, 20)),
        focus(60, at(2026, 2, 1)),
      ];
      const dashboard = dash(records, "all");
      assert.equal(dashboard.granularity, "month");
      assert.deepEqual(
        dashboard.bars.map((bar) => bar.key),
        ["2025-9", "2025-10", "2025-11", "2026-0", "2026-1", "2026-2"],
      );
      assert.equal(dashboard.bars[0]!.focusMinutes, 60);
      assert.equal(dashboard.bars[3]!.focusMinutes, 60);
      assert.equal(dashboard.bars[5]!.focusMinutes, 60);
      assert.equal(dashboard.focusMinutes, 180);
      assert.equal(dashboard.activeDays, 3);

      const long = Array.from({ length: 40 }, (_, i) =>
        focus(10, at(2023, 0 + i, 5)),
      );
      assert.equal(dash(long, "all").bars.length, ALL_MONTH_BARS);
    });
  });

  describe("the trend badge and the goal", function () {
    it("compares focus time with the previous period", function () {
      const up = dash([THIS_WEEK, LAST_WEEK], "week");
      assert.equal(up.previousFocusMinutes, 40);
      assert.equal(up.trendPercent, 50);
      const down = dash([focus(20, at(2026, 2, 14)), LAST_WEEK], "week");
      assert.equal(down.trendPercent, -50);
      const flat = dash([LAST_WEEK, focus(40, at(2026, 2, 14))], "week");
      assert.equal(flat.trendPercent, 0);
    });

    it("has no trend against an empty previous period or for All", function () {
      assert.isNull(dash([THIS_WEEK], "week").trendPercent);
      const all = dash([THIS_WEEK, LAST_WEEK], "all");
      assert.isNull(all.trendPercent);
      assert.isNull(all.previousFocusMinutes);
      assert.isNull(all.goalTarget);
      assert.isNull(all.goalMet);
    });

    it("Today compares with yesterday", function () {
      const today = dash(
        [focus(60, at(2026, 2, 15, 8)), focus(30, at(2026, 2, 14, 20))],
        "today",
      );
      assert.equal(today.focusMinutes, 60);
      assert.equal(today.previousFocusMinutes, 30);
      assert.equal(today.trendPercent, 100);
    });

    it("scales the daily goal to the range and reports whether it was met", function () {
      const met = dash([focus(130, at(2026, 2, 14))], "week");
      assert.equal(met.goalTarget, 840);
      assert.equal(met.goalMode, "minutes");
      assert.isFalse(met.goalMet);
      const done = dash(
        Array.from({ length: 7 }, (_, i) => focus(120, at(2026, 2, 9 + i, 9))),
        "week",
      );
      assert.isTrue(done.goalMet);
      const sessions = computeDashboard(
        Array.from({ length: 9 }, (_, i) =>
          focus(25, at(2026, 2, 9 + (i % 7))),
        ),
        {
          range: "week",
          now: NOW,
          dayStartHour: 0,
          goal: { mode: "sessions", minutes: 120, sessions: 8 },
          colors: COLORS,
        },
      );
      assert.equal(sessions.goalTarget, 56);
      assert.equal(sessions.goalMode, "sessions");
      assert.isFalse(sessions.goalMet);
      const todayGoal = dash([focus(120, at(2026, 2, 15, 8))], "today");
      assert.equal(todayGoal.goalTarget, 120);
      assert.isTrue(todayGoal.goalMet);
    });
  });
});

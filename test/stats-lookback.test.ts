import "./globals";
import { assert } from "chai";
import { computeDailyBuckets } from "../src/stats/aggregate";
import { computeDashboard } from "../src/stats/dashboard";
import {
  computeBreakdown,
  computeHeatmap,
  HEATMAP_WEEKS,
  recordsInWindow,
} from "../src/stats/lookback";
import type { SessionRecord } from "../src/store/session-store";

/**
 * The look-back surfaces' math (FR-12 / #21): the 12-week heatmap on
 * the FR-6 day boundary — its day totals are the dashboard's own daily
 * aggregates (the issue's first acceptance) — the per-collection and
 * per-item breakdowns whose shares add up to the whole, and the cost
 * of a full year of data (its second acceptance).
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

/** A focus record with the given minutes, start, link and outcome. */
function focus(
  minutes: number,
  start: Date,
  link: { item?: string; collection?: string } = {},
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
    itemId: link.item ?? "",
    itemTitle: link.item ? `Item ${link.item}` : "",
    collectionId: link.collection ?? "",
    collectionName: link.collection ? `Collection ${link.collection}` : "",
    tags: [],
    note: "",
    commitmentMode: false,
  };
}

const GOAL_120 = { mode: "minutes", minutes: 120, sessions: 8 } as const;
const COLORS = { Reading: "#FF5A36" } as const;

/** A week of linked and unlinked focus, plus one January record. */
const HEAT_RECORDS = [
  focus(60, at(2026, 2, 15, 9), { item: "A", collection: "G" }),
  focus(130, at(2026, 2, 13, 14), { item: "B", collection: "G" }),
  focus(30, at(2026, 2, 12, 8)),
  focus(20, at(2026, 2, 15, 1)),
  focus(200, at(2026, 0, 5, 9)), // January — inside the 12 weeks, outside the month
];

/** Six records across three items and two collections, one break. */
const TABLE_RECORDS = [
  focus(60, at(2026, 2, 15, 9), { item: "A", collection: "G" }),
  focus(40, at(2026, 2, 14, 9), { item: "B", collection: "G" }),
  focus(25, at(2026, 2, 13, 9), { item: "A", collection: "H" }),
  focus(30, at(2026, 2, 12, 9)),
  { ...focus(5, at(2026, 2, 12, 10)), type: "shortBreak" as const },
  focus(20, at(2026, 2, 11, 9), { item: "C", collection: "G" }, false),
];

describe("look-back surfaces (FR-12 / #21)", function () {
  describe("reading heatmap", function () {
    it("is a Monday-first grid of 12 weeks ending today, none beyond", function () {
      const heat = computeHeatmap(HEAT_RECORDS, {
        now: NOW,
        dayStartHour: 0,
        goal: GOAL_120,
      });
      assert.equal(heat.weeks, HEATMAP_WEEKS);
      // 12 full weeks would be 84 cells; the current week is partial
      // (Sunday = its 7th day), so the grid is exactly 84 here.
      assert.equal(heat.cells.length, 84);
      const first = heat.cells[0]!;
      assert.equal((first.start.getDay() + 6) % 7, 0, "starts on a Monday");
      const last = heat.cells[heat.cells.length - 1]!;
      assert.equal(last.start.getTime(), at(2026, 2, 15, 0).getTime());
      for (const cell of heat.cells) {
        assert.isAtMost(cell.start.getTime(), last.start.getTime());
      }
      // Column-major: each week runs Monday → Sunday.
      heat.cells.forEach((cell, index) => {
        assert.equal((cell.start.getDay() + 6) % 7, index % 7);
      });
    });

    it("its day totals are the dashboard's daily aggregates (the acceptance)", function () {
      const heat = computeHeatmap(HEAT_RECORDS, {
        now: NOW,
        dayStartHour: 0,
        goal: GOAL_120,
      });
      const buckets = computeDailyBuckets(HEAT_RECORDS, 0);
      for (const cell of heat.cells) {
        const bucket = buckets.get(cell.key);
        assert.equal(
          cell.focusMinutes,
          bucket ? Math.round(bucket.focusMinutes * 10) / 10 : 0,
          cell.key,
        );
        assert.equal(cell.sessions, bucket?.completedFocusSessions ?? 0);
      }
      // And the day bars of a Month dashboard agree with the cells.
      const dashboard = computeDashboard(HEAT_RECORDS, {
        range: "month",
        now: NOW,
        dayStartHour: 0,
        goal: GOAL_120,
        colors: COLORS,
      });
      for (const bar of dashboard.bars) {
        const cell = heat.cells.find(
          (c) => c.start.getTime() === bar.start.getTime(),
        );
        if (cell) {
          assert.equal(cell.focusMinutes, bar.focusMinutes, bar.key);
        }
      }
    });

    it("honors the day-start offset — a 01:00 session at hour 2 is the window that started yesterday", function () {
      const night = [focus(20, at(2026, 2, 15, 1))];
      const heat = computeHeatmap(night, {
        now: NOW,
        dayStartHour: 2,
        goal: GOAL_120,
      });
      // At 02:00 the window "today" belongs to started yesterday, so the
      // cell keyed by that window start carries the night session.
      const todaysWindow = heat.cells.find(
        (cell) => cell.start.getTime() === at(2026, 2, 14, 2).getTime(),
      )!;
      assert.equal(todaysWindow.focusMinutes, 20);
      const before = heat.cells.find(
        (cell) => cell.start.getTime() === at(2026, 2, 13, 2).getTime(),
      )!;
      assert.equal(before.focusMinutes, 0);
    });

    it("levels the days against the goal and summarizes the grid", function () {
      const heat = computeHeatmap(HEAT_RECORDS, {
        now: NOW,
        dayStartHour: 0,
        goal: GOAL_120,
      });
      const byDay = (date: Date) =>
        heat.cells.find((cell) => cell.start.getTime() === date.getTime())!;
      assert.equal(
        byDay(at(2026, 2, 15, 0)).level,
        3,
        "60 + 20 min on the 15th = two thirds of 120",
      );
      assert.equal(byDay(at(2026, 2, 14, 0)).level, 0, "no focus on the 14th");
      assert.equal(byDay(at(2026, 2, 12, 0)).level, 2, "30 min = a quarter");
      assert.equal(
        byDay(at(2026, 2, 13, 0)).level,
        4,
        "130 min meets the goal",
      );
      assert.equal(heat.activeDays, 4);
      assert.equal(heat.goalMetDays, 2, "the 130-min and the 200-min days");
      assert.equal(heat.totalMinutes, 440);
      assert.equal(
        heat.cells[0]!.start.getTime(),
        at(2025, 11, 22, 0).getTime(),
      );
    });

    it("counts sessions in sessions mode and reads an empty log calmly", function () {
      const heat = computeHeatmap(
        [focus(25, at(2026, 2, 14, 9)), focus(25, at(2026, 2, 14, 10))],
        {
          now: NOW,
          dayStartHour: 0,
          goal: { mode: "sessions", minutes: 120, sessions: 4 },
        },
      );
      const day = heat.cells.find(
        (cell) => cell.start.getTime() === at(2026, 2, 14, 0).getTime(),
      )!;
      assert.equal(day.sessions, 2);
      assert.equal(
        day.level,
        3,
        "2 of 4 sessions = half (the third quarter band)",
      );
      const empty = computeHeatmap([], {
        now: NOW,
        dayStartHour: 0,
        goal: GOAL_120,
      });
      assert.equal(empty.activeDays, 0);
      assert.equal(empty.totalMinutes, 0);
      assert.isTrue(empty.cells.every((cell) => cell.level === 0));
    });
  });

  describe("breakdown tables", function () {
    it("groups by collection, most focus first, with the item count", function () {
      const table = computeBreakdown(TABLE_RECORDS, "collection");
      assert.deepEqual(
        table.rows.map((row) => [
          row.key,
          row.name,
          row.focusMinutes,
          row.sessions,
          row.items,
        ]),
        [
          ["G", "Collection G", 120, 2, 3],
          ["H", "Collection H", 25, 1, 1],
        ],
      );
      assert.equal(table.totalMinutes, 175);
      assert.equal(table.unlinked!.focusMinutes, 30);
      assert.equal(table.maxMinutes, 120);
    });

    it("groups by item with the shares adding up to the whole", function () {
      const table = computeBreakdown(TABLE_RECORDS, "item");
      assert.deepEqual(
        table.rows.map((row) => [row.key, row.focusMinutes, row.share]),
        [
          ["A", 85, 85 / 175],
          ["B", 40, 40 / 175],
          ["C", 20, 20 / 175],
        ],
      );
      const shares = [...table.rows, table.unlinked!].reduce(
        (sum, row) => sum + row.share,
        0,
      );
      assert.equal(Math.round(shares * 1e9) / 1e9, 1);
    });

    it("has no not-linked row when every record is linked", function () {
      const table = computeBreakdown(
        TABLE_RECORDS.filter((r) => r.itemId !== ""),
        "item",
      );
      assert.isNull(table.unlinked);
      assert.equal(table.rows.length, 3);
      const empty = computeBreakdown([], "collection");
      assert.deepEqual(empty.rows, []);
      assert.isNull(empty.unlinked);
      assert.equal(empty.maxMinutes, 0);
    });

    it("recordsInWindow keeps only the window's records", function () {
      const window = { start: at(2026, 2, 13, 0), end: NOW };
      const inside = recordsInWindow(TABLE_RECORDS, window);
      assert.equal(inside.length, 3);
      // The window filter is type-blind (the breakdowns skip breaks).
      assert.equal(
        recordsInWindow(TABLE_RECORDS, { start: null, end: NOW }).length,
        6,
      );
    });
  });

  describe("a full year of data (the second acceptance)", function () {
    it("stays fast with 1000+ sessions", function () {
      const many: SessionRecord[] = [];
      for (let i = 0; i < 1200; i += 1) {
        const daysAgo = 365 - Math.floor(i / 4);
        many.push(
          focus(
            10 + (i % 25),
            new Date(at(2026, 2, 15, 8, 0).getTime() - daysAgo * 86_400_000),
            { item: `I${i % 300}`, collection: `C${i % 40}` },
          ),
        );
      }
      const started = Date.now();
      computeDashboard(many, {
        range: "month",
        now: NOW,
        dayStartHour: 0,
        goal: GOAL_120,
        colors: COLORS,
      });
      const heat = computeHeatmap(many, {
        now: NOW,
        dayStartHour: 0,
        goal: GOAL_120,
      });
      const collections = computeBreakdown(many, "collection");
      const items = computeBreakdown(many, "item");
      const elapsed = Date.now() - started;
      assert.isBelow(elapsed, 1000, "a year of data in well under a second");
      // Days 66–83 before today sit inside the 84-day grid (18 days);
      // the rest of the year lies beyond it.
      assert.equal(heat.activeDays, 18);
      assert.equal(collections.rows.length, 40);
      assert.equal(items.rows.length, 300);
    });
  });
});

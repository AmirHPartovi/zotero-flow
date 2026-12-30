import "./globals";
import { assert } from "chai";
import type { GoalConfig } from "../src/stats/aggregate";
import type { StatsSource } from "../src/stats/source";
import type { GoalSnapshot } from "../src/store/session-service";
import type { SessionRecord } from "../src/store/session-store";
import { getString } from "../src/utils/locale";
import {
  createStatsView,
  formatFocusDuration,
  type StatsViewUI,
} from "../src/ui/stats-view";

/**
 * The statistics dashboard's view (FR-12 / #20, UI-UX-DESIGN §2.6):
 * the three KPI cards, the tag-colored chart with its legend, the
 * range control, the two empty states and the close button — over an
 * in-memory source, in the live Zotero window's document.
 */

const MIN = 60_000;

/** A focus record `hoursAgo` before the real now (date-edge safe). */
function focus(
  minutes: number,
  hoursAgo: number,
  tags: string[] = [],
): SessionRecord {
  const start = new Date(Date.now() - hoursAgo * 60 * MIN);
  return {
    id: `s_${start.getTime()}_${minutes}`,
    schemaVersion: 1,
    type: "focus",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + minutes * MIN).toISOString(),
    plannedMinutes: minutes,
    actualMinutes: minutes,
    completed: true,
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

/** A scripted source: records in memory, a fixed streak and goal. */
function scriptedSource(
  records: SessionRecord[],
  goal: GoalConfig = { mode: "sessions", minutes: 120, sessions: 8 },
): StatsSource & { listed: (Date | null)[] } {
  const listed: (Date | null)[] = [];
  return {
    listed,
    async listRange(start, end) {
      listed.push(start);
      const startTime = start?.getTime() ?? Number.NEGATIVE_INFINITY;
      return records
        .filter((record) => {
          const at = Date.parse(record.startedAt);
          return at >= startTime && at < end.getTime();
        })
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    },
    async getGoalSnapshot(): Promise<GoalSnapshot> {
      return {
        focusMinutes: 80,
        completedFocusSessions: 2,
        streak: { current: 12, best: 20, goalMetToday: true },
      };
    },
    getGoalConfig: () => goal,
  };
}

/** Build the view in the live window's document and attach it. */
function mount(source: StatsSource | null, onClose?: () => void): StatsViewUI {
  const win = Zotero.getMainWindows()[0]!;
  const view = createStatsView({ doc: win.document, source, onClose });
  win.document.documentElement!.appendChild(view.view);
  return view;
}

function text(view: StatsViewUI, selector: string): string {
  return view.view.querySelector(selector)?.textContent?.trim() ?? "";
}

/** A week of records: three today, one yesterday, one last week. */
const WEEK_RECORDS = [
  focus(50, 1, ["Reading"]),
  focus(30, 3, ["Review"]),
  focus(25, 26, []),
  focus(40, 50, ["Writing"]),
  focus(90, 8 * 24, ["Reading"]),
];

describe("statistics view (FR-12 / #20)", function () {
  let view: StatsViewUI | null = null;

  afterEach(function () {
    view?.view.remove();
    view = null;
  });

  describe("formatFocusDuration", function () {
    it("reads like the wireframe", function () {
      assert.equal(formatFocusDuration(682), "11h 22m");
      assert.equal(formatFocusDuration(45), "45m");
      assert.equal(formatFocusDuration(120), "2h");
      assert.equal(formatFocusDuration(0.4), "<1m");
      assert.equal(formatFocusDuration(0), "0m");
    });
  });

  describe("a week of records", function () {
    it("renders the three KPI cards", async function () {
      view = mount(scriptedSource(WEEK_RECORDS));
      await view.sync();
      assert.equal(
        text(view, '[data-flow-kpi="focus"] .flow-stats-kpi-label'),
        getString("stats-focus-week"),
      );
      assert.equal(
        text(view, '[data-flow-kpi="focus"] .flow-stats-kpi-number'),
        "2h 25m",
      );
      assert.equal(
        text(view, '[data-flow-kpi="sessions"] .flow-stats-kpi-number'),
        "4",
      );
      assert.equal(
        text(view, '[data-flow-kpi="sessions"] .flow-stats-kpi-sub'),
        getString("stats-sessions-of-goal", { args: { target: 56 } }),
      );
      assert.equal(
        view.view
          .querySelector('[data-flow-kpi="sessions"] [role="progressbar"]')
          ?.getAttribute("aria-valuenow"),
        "7",
      );
      assert.equal(
        text(view, '[data-flow-kpi="streak"] .flow-stats-kpi-number'),
        getString("stats-streak-days", { args: { count: 12 } }),
      );
      assert.equal(
        text(view, '[data-flow-kpi="streak"] .flow-stats-kpi-sub'),
        getString("stats-streak-best", { args: { count: 20 } }),
      );
    });

    it("shows the trend badge against the previous week", async function () {
      view = mount(scriptedSource(WEEK_RECORDS));
      await view.sync();
      const badge = view.view.querySelector(".flow-stats-trend")!;
      assert.equal(badge.getAttribute("data-flow-trend"), "up");
      assert.equal(
        badge.textContent?.trim(),
        getString("stats-trend-up", { args: { percent: 61 } }),
      );
      assert.equal(
        badge.getAttribute("title"),
        getString("stats-trend-up", "hint"),
      );
      assert.equal(
        text(view, '[data-flow-kpi="focus"] .flow-stats-kpi-sub'),
        getString("stats-focus-previous", { args: { duration: "1h 30m" } }),
      );
    });

    it("colors the chart's segments by tag — Review teal", async function () {
      view = mount(scriptedSource(WEEK_RECORDS));
      await view.sync();
      const bars = view.view.querySelectorAll(".flow-stats-bar");
      assert.equal(bars.length, 7);
      assert.equal(
        view.view
          .querySelector(".flow-stats-svg")
          ?.getAttribute("data-flow-granularity"),
        "day",
      );
      const review = view.view.querySelector(
        '.flow-stats-seg[data-flow-tag="Review"]',
      )!;
      assert.include(
        review.getAttribute("style") ?? "",
        DEFAULT_TAG_COLORS_HEX.Review,
      );
      const untagged = view.view.querySelector(
        '.flow-stats-seg[data-flow-tag=""]',
      )!;
      assert.isTrue(untagged.classList.contains("flow-stats-seg-neutral"));
      const legend = [
        ...view.view.querySelectorAll(".flow-stats-legend-item"),
      ].map(
        (item) => item.querySelector(".flow-stats-legend-name")?.textContent,
      );
      assert.deepEqual(legend, [
        "Reading",
        "Writing",
        "Review",
        getString("stats-untagged"),
      ]);
      assert.equal(
        view.view.querySelectorAll(".flow-stats-bar[data-flow-current]").length,
        1,
      );
      assert.equal(bars[6]!.getAttribute("data-flow-current"), "true");
      assert.equal(
        text(view, ".flow-stats-caption"),
        getString("stats-chart-day"),
      );
    });

    it("switches ranges on click — the month chart has 30 day bars", async function () {
      view = mount(scriptedSource(WEEK_RECORDS));
      await view.sync();
      const month = view.view.querySelector(
        '[data-flow-range="month"]',
      ) as HTMLElement;
      month.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(view.range, "month");
      assert.equal(view.view.getAttribute("data-flow-range"), "month");
      assert.equal(month.getAttribute("aria-pressed"), "true");
      assert.equal(
        view.view
          .querySelector('[data-flow-range="week"]')
          ?.getAttribute("aria-pressed"),
        "false",
      );
      assert.equal(view.view.querySelectorAll(".flow-stats-bar").length, 30);
      assert.equal(
        text(view, '[data-flow-kpi="focus"] .flow-stats-kpi-label'),
        getString("stats-focus-month"),
      );
    });
  });

  describe("the goal card follows the goal mode", function () {
    it("minutes mode reads the minutes against the scaled goal", async function () {
      view = mount(
        scriptedSource([focus(130, 2)], {
          mode: "minutes",
          minutes: 120,
          sessions: 8,
        }),
      );
      await view.sync();
      assert.equal(
        text(view, '[data-flow-kpi="sessions"] .flow-stats-kpi-sub'),
        getString("stats-minutes-of-goal", { args: { target: 840 } }),
      );
      assert.equal(
        view.view
          .querySelector('[data-flow-kpi="sessions"] [role="progressbar"]')
          ?.getAttribute("data-flow-goal-met"),
        "false",
      );
    });

    it("All drops the goal for the day spread", async function () {
      view = mount(scriptedSource([focus(60, 2), focus(30, 70)]));
      await view.setRange("all");
      assert.equal(
        text(view, '[data-flow-kpi="sessions"] .flow-stats-kpi-sub'),
        getString("stats-active-days", { args: { count: 2 } }),
      );
      assert.equal(
        view.view.querySelectorAll('[role="progressbar"]').length,
        0,
      );
      assert.equal(view.view.querySelector(".flow-stats-trend"), null);
      assert.equal(
        view.view
          .querySelector(".flow-stats-svg")
          ?.getAttribute("data-flow-granularity"),
        "month",
      );
    });
  });

  describe("empty states", function () {
    it("a first-run log is one calm line, no cards", async function () {
      view = mount(scriptedSource([]));
      await view.sync();
      const empty = view.view.querySelector(".flow-stats-empty")!;
      assert.equal(empty.getAttribute("data-flow-empty"), "first-run");
      assert.equal(
        empty.textContent?.trim(),
        getString("stats-empty-first-run"),
      );
      assert.equal(view.view.querySelector("[data-flow-kpi]"), null);
      assert.equal(view.view.querySelector(".flow-stats-svg"), null);
    });

    it("an empty range keeps the cards and names the range", async function () {
      view = mount(scriptedSource([focus(60, 10 * 24)]));
      await view.setRange("today");
      const empty = view.view.querySelector(".flow-stats-empty")!;
      assert.equal(empty.getAttribute("data-flow-empty"), "range");
      assert.equal(view.view.querySelectorAll("[data-flow-kpi]").length, 3);
      assert.equal(view.view.querySelector(".flow-stats-svg"), null);
    });

    it("a missing source and a failing read both explain themselves", async function () {
      view = mount(null);
      await view.sync();
      assert.equal(
        text(view, ".flow-stats-empty"),
        getString("stats-unavailable"),
      );
      view.view.remove();
      view = mount({
        listRange: async () => {
          throw new Error("disk on fire");
        },
        getGoalSnapshot: async () => {
          throw new Error("disk on fire");
        },
        getGoalConfig: () => ({ mode: "minutes", minutes: 120, sessions: 8 }),
      });
      await view.sync();
      assert.equal(
        text(view, ".flow-stats-empty"),
        getString("stats-load-failed"),
      );
    });
  });

  describe("the close button", function () {
    it("routes to the host", async function () {
      let closed = 0;
      view = mount(scriptedSource([]), () => {
        closed += 1;
      });
      await view.sync();
      (
        view.view.querySelector('[data-flow-action="close"]') as HTMLElement
      ).click();
      assert.equal(closed, 1);
    });
  });
});

/** The default palette's hex values (the chart's colors). */
const DEFAULT_TAG_COLORS_HEX = {
  Reading: "#FF5A36",
  Writing: "#7C6BFF",
  Review: "#2FB8A8",
  Admin: "#F5A623",
} as const;

import "./globals";
import { assert } from "chai";
import type { GoalConfig } from "../src/stats/aggregate";
import type { StatsSource } from "../src/stats/source";
import type { GoalSnapshot } from "../src/store/session-service";
import type { SessionRecord } from "../src/store/session-store";
import { DEFAULT_TAG_COLORS, colorForTag } from "../src/store/tags";
import { getString } from "../src/utils/locale";
import {
  createStatsView,
  formatFocusDuration,
  type StatsViewOptions,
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
  link: { item?: string; collection?: string } = {},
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
    itemId: link.item ?? "",
    itemTitle: link.item ? `Item ${link.item}` : "",
    collectionId: link.collection ?? "",
    collectionName: link.collection ? `Collection ${link.collection}` : "",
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
function mount(
  source: StatsSource | null,
  onClose?: () => void,
  onOpenItem?: (itemId: string) => void,
  onExportCsv?: (records: readonly SessionRecord[], range: string) => void,
  onBackup?: () => void,
): StatsViewUI {
  const win = Zotero.getMainWindows()[0]!;
  const view = createStatsView({
    doc: win.document,
    source,
    onClose,
    onOpenItem,
    onExportCsv: onExportCsv as StatsViewOptions["onExportCsv"],
    onBackup,
  });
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

/** Twelve items across two collections plus an unlinked session. */
const TABLE_RECORDS: SessionRecord[] = [
  ...Array.from({ length: 12 }, (_, i) =>
    focus(60 - i, 2 + i, [], {
      item: `I${i}`,
      collection: i % 2 ? "C1" : "C2",
    }),
  ),
  focus(25, 30, []),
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

    it("renders a tag outside the palette in its automatic color, never neutral (#68)", async function () {
      view = mount(
        scriptedSource([
          focus(15, 1, ["Deep work"]),
          focus(30, 3, ["Reading"]),
        ]),
      );
      await view.sync();
      const deep = view.view.querySelector(
        '.flow-stats-seg[data-flow-tag="Deep work"]',
      )!;
      assert.isOk(deep, "the unknown tag's segment");
      assert.notInclude(
        deep.getAttribute("class") ?? "",
        "flow-stats-seg-neutral",
      );
      const expected = colorForTag("Deep work", DEFAULT_TAG_COLORS);
      assert.match(expected, /^#[0-9A-F]{6}$/i);
      assert.include(deep.getAttribute("style") ?? "", expected);
      const legend = [
        ...view.view.querySelectorAll(".flow-stats-legend-item"),
      ].find((item) => item.getAttribute("data-flow-tag") === "Deep work")!;
      assert.isOk(legend, "the unknown tag is in the legend");
      assert.include(
        legend.querySelector(".flow-stats-dot")?.getAttribute("style") ?? "",
        expected,
        "the legend's dot matches the segment",
      );
      assert.isNull(
        view.view.querySelector('[data-flow-legend="none"]'),
        "a tagged range keeps its legend",
      );
    });

    it("shows a recolored tag on the next sync — no reopen (#68)", async function () {
      const palette: Record<string, string> = { ...DEFAULT_TAG_COLORS };
      const win = Zotero.getMainWindows()[0]!;
      view = createStatsView({
        doc: win.document,
        source: scriptedSource([focus(30, 1, ["Review"])]),
        colors: () => palette,
      });
      win.document.documentElement!.appendChild(view.view);
      await view.sync();
      const segment = (): string =>
        view!.view
          .querySelector('.flow-stats-seg[data-flow-tag="Review"]')
          ?.getAttribute("style") ?? "";
      assert.include(segment(), DEFAULT_TAG_COLORS.Review);
      palette.Review = "#123456";
      await view.sync();
      assert.include(segment(), "#123456");
      assert.notInclude(segment(), DEFAULT_TAG_COLORS.Review);
    });

    it("a range without a tagged session says so in one line instead of a legend (#68)", async function () {
      view = mount(scriptedSource([focus(40, 1, []), focus(25, 30, [])]));
      await view.sync();
      const note = view.view.querySelector('[data-flow-legend="none"]')!;
      assert.isOk(note, "the calm line");
      assert.equal(note.textContent?.trim(), getString("stats-legend-no-tags"));
      assert.equal(
        view.view.querySelectorAll(".flow-stats-legend-item").length,
        0,
      );
      // The chart itself still shows the honest totals, in the neutral.
      assert.isOk(view.view.querySelector(".flow-stats-seg-neutral"));
      assert.equal(view.view.querySelectorAll(".flow-stats-bar").length, 7);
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

  describe("the look-back surfaces (#21)", function () {
    it("renders the heatmap grid and both tables", async function () {
      view = mount(
        scriptedSource([
          ...WEEK_RECORDS,
          focus(45, 5, [], { item: "A", collection: "G" }),
          focus(15, 7, [], { item: "B", collection: "G" }),
        ]),
      );
      await view.sync();
      const cells = view.view.querySelectorAll(".flow-stats-heat-cell");
      assert.isAtLeast(cells.length, 78, "twelve weeks of day cells");
      for (const cell of cells) {
        assert.match(cell.getAttribute("data-flow-level") ?? "", /^[0-4]$/);
      }
      assert.ok(
        [...cells].some((cell) => cell.getAttribute("data-flow-level") !== "0"),
        "a focused day is lit",
      );
      const title = [...cells]
        .find((cell) => cell.getAttribute("data-flow-level") !== "0")
        ?.querySelector("title")?.textContent;
      assert.match(title ?? "", /^\w{3}, \w{3} \d+ · .+ · \d+ sessions?$/);
      assert.equal(
        text(view, ".flow-stats-section-with-heatmap .flow-stats-caption"),
        getString("stats-heatmap-caption", { args: { weeks: 12 } }),
      );
      const tables = view.view.querySelectorAll(".flow-stats-table");
      assert.equal(tables.length, 2);
      const collections = [
        ...tables[0]!.querySelectorAll(".flow-stats-td-title"),
      ].map((el) => el.textContent);
      // WEEK_RECORDS are unlinked, so the remainder row closes the table.
      assert.deepEqual(collections, [
        "Collection G",
        getString("stats-unlinked"),
      ]);
      const items = [
        ...tables[1]!.querySelectorAll(".flow-stats-td-title"),
      ].map((el) => el.textContent);
      assert.deepEqual(items, [
        "Item A",
        "Item B",
        getString("stats-unlinked"),
      ]);
    });

    it("shows the top 10 rows and reveals the rest on demand", async function () {
      view = mount(scriptedSource(TABLE_RECORDS));
      await view.sync();
      const table = view.view.querySelectorAll(".flow-stats-table")[1]!;
      const rows = [...table.querySelectorAll("[data-flow-row]")];
      assert.equal(rows.length, 13, "12 items + the not-linked row");
      assert.equal(
        rows.filter((row) => !(row as HTMLElement).hidden).length,
        10,
      );
      const more = table.querySelector(
        '[data-flow-action="show-all"]',
      ) as HTMLElement;
      assert.equal(
        more.textContent,
        getString("stats-show-all", { args: { count: 12 } }),
      );
      more.click();
      assert.equal(
        rows.filter((row) => !(row as HTMLElement).hidden).length,
        13,
      );
      assert.equal(more.textContent, getString("stats-show-top"));
      more.click();
      assert.equal(
        rows.filter((row) => !(row as HTMLElement).hidden).length,
        10,
      );
    });

    it("an item row opens its item through the host", async function () {
      const opened: string[] = [];
      view = mount(scriptedSource(TABLE_RECORDS), undefined, (key) => {
        opened.push(key);
      });
      await view.sync();
      const row = view.view.querySelector(
        '.flow-stats-table button[data-flow-item="I3"]',
      ) as HTMLElement;
      row.click();
      assert.deepEqual(opened, ["I3"]);
      // The not-linked row and collection rows are not buttons.
      assert.equal(view.view.querySelector('button[data-flow-item=""]'), null);
      assert.equal(
        view.view.querySelectorAll(".flow-stats-table button[data-flow-item]")
          .length,
        12,
      );
    });

    it("keeps the heatmap under an empty range when the 12 weeks hold focus", async function () {
      view = mount(scriptedSource([focus(60, 5 * 24)]));
      await view.setRange("today");
      assert.equal(
        view.view
          .querySelector(".flow-stats-empty")!
          .getAttribute("data-flow-empty"),
        "range",
      );
      assert.isNotNull(view.view.querySelector(".flow-stats-heat-cell"));
      assert.equal(view.view.querySelectorAll(".flow-stats-table").length, 0);
    });

    it("reads one range covering both the previous period and the 12 weeks", async function () {
      const source = scriptedSource(TABLE_RECORDS);
      view = mount(source);
      await view.sync();
      const start = source.listed[0]!;
      const days = (Date.now() - start.getTime()) / 86_400_000;
      assert.isAtLeast(days, 84, "the heatmap horizon");
      assert.isBelow(days, 86);
    });
  });

  describe("the export row (#22)", function () {
    it("hands the range's records to the CSV flow, and the backup its click", async function () {
      const exported: [number, string][] = [];
      let backups = 0;
      view = mount(
        scriptedSource([...WEEK_RECORDS, focus(15, 10 * 24)]),
        undefined,
        undefined,
        (records, range) => {
          exported.push([records.length, range]);
        },
        () => {
          backups += 1;
        },
      );
      await view.sync();
      const csv = view.view.querySelector(
        '[data-flow-action="export-csv"]',
      ) as HTMLButtonElement;
      assert.isFalse(csv.disabled);
      csv.click();
      // WEEK_RECORDS: five records, one of them eight days old.
      assert.deepEqual(exported, [[4, "week"]]);
      (
        view.view.querySelector('[data-flow-action="backup"]') as HTMLElement
      ).click();
      assert.equal(backups, 1);
      await view.setRange("all");
      // The re-render rebuilt the row: re-query before clicking.
      (
        view.view.querySelector(
          '[data-flow-action="export-csv"]',
        ) as HTMLButtonElement
      ).click();
      assert.deepEqual(exported[1], [6, "all"]);
    });

    it("keeps the CSV button inert under an empty range, hides the row on first run", async function () {
      let called = 0;
      view = mount(
        scriptedSource([focus(60, 10 * 24)]),
        undefined,
        undefined,
        () => {
          called += 1;
        },
      );
      await view.setRange("today");
      const csv = view.view.querySelector(
        '[data-flow-action="export-csv"]',
      ) as HTMLButtonElement;
      assert.isTrue(csv.disabled);
      csv.click();
      assert.equal(called, 0);
      view.view.remove();
      view = mount(scriptedSource([]));
      await view.sync();
      assert.equal(view.view.querySelector(".flow-stats-export"), null);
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
      // No range chart — the range-independent heatmap may still show.
      assert.equal(
        view.view.querySelector(".flow-stats-svg:not(.flow-stats-heatmap)"),
        null,
      );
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

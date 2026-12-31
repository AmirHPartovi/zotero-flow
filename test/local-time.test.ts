import "./globals";
import { assert } from "chai";
import {
  appendSession,
  monthKeyOf,
  readMonthSessions,
  sessionDataDir,
  type SessionRecord,
} from "../src/store/session-store";
import { computeDayWindow } from "../src/store/session-service";
import {
  computeDailyBuckets,
  computeStreaks,
  dayKey,
} from "../src/stats/aggregate";
import { computeDashboard } from "../src/stats/dashboard";
import { computeHeatmap } from "../src/stats/lookback";
import { csvDate, csvTime, toCsv } from "../src/stats/export";
import { backupFileName } from "../src/store/backup";
import { DEFAULT_TAG_COLORS } from "../src/store/tags";
import { getString } from "../src/utils/locale";
import { createLogView, type SessionLogSource } from "../src/ui/logview";

/**
 * The local-clock audit (FR-8 / FR-12 / FR-13, #74). Records are stored
 * in UTC (`…Z`) and every surface must render, group, file and export
 * them on the computer's local calendar. In a zone such as Iran
 * (UTC+3:30) a session logged at 00:30 local is stored with the
 * previous UTC day — the case this suite pins.
 *
 * Zone-independent by construction: the record is built from its parts
 * at the local edge whose UTC date differs from the local one — 00:30
 * ahead of UTC, 23:30 behind it. The CI runners are in UTC, where no
 * such moment exists; there the edge cases are pending (not passing
 * vacuously) and the suite is also run once in a non-UTC zone
 * (`TZ=Asia/Tehran`) before a release — see ARCHITECTURE §4.
 */

const MIN = 60_000;
const TEST_DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-test-local");

/** Minutes west of UTC: positive behind UTC, negative ahead of it, 0 in UTC. */
const OFFSET_MIN = new Date().getTimezoneOffset();

/** Local `YYYY-MM-DD` of a moment (built from its parts, never a string parse). */
function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Local `HH:MM`. */
function localClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * A local wall-clock time on the given day whose UTC calendar date
 * differs from the local one — the edge the audit needs. `null` in
 * UTC, where no such moment exists.
 */
function offsetEdge(year: number, month: number, day: number): Date | null {
  if (OFFSET_MIN < 0) {
    return new Date(year, month, day, 0, 30, 0, 0); // still yesterday in UTC
  }
  if (OFFSET_MIN > 0) {
    return new Date(year, month, day, 23, 30, 0, 0); // already tomorrow in UTC
  }
  return null;
}

/**
 * The same edge on a month boundary: the local month differs from the
 * UTC one. Ahead of UTC — 00:30 on the first of the month (UTC is still
 * in the previous month); behind UTC — 23:30 on the month's last day
 * (UTC is already in the next one).
 */
function monthEdge(year: number, month: number): Date | null {
  if (OFFSET_MIN < 0) {
    return new Date(year, month, 1, 0, 30, 0, 0);
  }
  if (OFFSET_MIN > 0) {
    return new Date(year, month + 1, 0, 23, 30, 0, 0);
  }
  return null;
}

/** A completed focus record starting at `start`, stored the way the service stores it. */
function record(start: Date, minutes = 25): SessionRecord {
  return {
    id: `s_${start.getTime().toString(36)}_74a`,
    schemaVersion: 1,
    type: "focus",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + minutes * MIN).toISOString(),
    plannedMinutes: 25,
    actualMinutes: minutes,
    completed: true,
    broken: false,
    interruptionsMinutes: 0,
    itemId: "",
    itemTitle: "",
    collectionId: "",
    collectionName: "",
    tags: ["Reading"],
    note: "",
    commitmentMode: false,
  };
}

const GOAL = { mode: "minutes", minutes: 120, sessions: 8 } as const;
const SESSION_GOAL = { mode: "sessions", minutes: 120, sessions: 1 } as const;

/** An in-memory SessionLogSource: one month, an add recorder. */
class RecorderSource implements SessionLogSource {
  readonly months = new Map<string, SessionRecord[]>();
  readonly reads: string[] = [];
  readonly adds: SessionRecord[] = [];

  async listMonth(monthKey: string): Promise<SessionRecord[]> {
    this.reads.push(monthKey);
    return [...(this.months.get(monthKey) ?? [])];
  }

  async updateSession(): Promise<boolean> {
    return false;
  }

  async deleteSession(): Promise<boolean> {
    return false;
  }

  async addSession(record: SessionRecord): Promise<void> {
    this.adds.push(record);
  }
}

const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

describe("every date and time follows the local clock (#74)", function () {
  before(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
    await IOUtils.makeDirectory(sessionDataDir(TEST_DIR), {
      ignoreExisting: true,
    });
  });

  after(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  describe("a session whose UTC date differs from its local date", function () {
    // March 15, 2026 at the local edge; noon the same local day is "now".
    let EDGE: Date | null;
    const NOW = (): Date => new Date(2026, 2, 15, 12, 0, 0, 0);

    before(function () {
      EDGE = offsetEdge(2026, 2, 15);
    });

    beforeEach(function () {
      if (EDGE === null) {
        this.skip();
      }
    });

    it("is built at the edge — its UTC date really differs from the local one", function () {
      assert.notEqual(EDGE!.toISOString().slice(0, 10), localDate(EDGE!));
      assert.equal(localDate(EDGE!), "2026-03-15");
    });

    it("lands on the local day key and in today's day window", function () {
      assert.equal(dayKey(EDGE!, 0), "2026-2-15");
      const { start } = computeDayWindow(EDGE!, 0);
      assert.equal(localDate(start), "2026-03-15");
      assert.equal(localClock(start), "00:00");
    });

    it("counts toward today's goal and streak (computeDailyBuckets)", function () {
      const buckets = computeDailyBuckets([record(EDGE!)], 0);
      const today = buckets.get("2026-2-15");
      assert.isOk(today, "the bucket is today's");
      assert.equal(today!.focusMinutes, 25);
      assert.equal(today!.completedFocusSessions, 1);
      assert.equal(buckets.size, 1, "and there is no other day");
      assert.equal(computeStreaks(buckets, SESSION_GOAL, NOW(), 0).current, 1);
    });

    it("sits in the dashboard's Today range and today's heatmap cell", function () {
      const options = {
        now: NOW(),
        dayStartHour: 0,
        goal: GOAL,
        colors: DEFAULT_TAG_COLORS,
      };
      const today = computeDashboard([record(EDGE!)], {
        ...options,
        range: "today",
      });
      assert.isFalse(today.empty);
      assert.equal(today.focusMinutes, 25);
      assert.equal(today.completedFocusSessions, 1);
      const week = computeDashboard([record(EDGE!)], {
        ...options,
        range: "week",
      });
      assert.equal(week.focusMinutes, 25);
      assert.equal(
        week.bars[6]!.focusMinutes,
        25,
        "today's bar is the last one",
      );
      const heat = computeHeatmap([record(EDGE!)], options);
      const cell = heat.cells.find((c) => localDate(c.start) === "2026-03-15");
      assert.isOk(cell, "today's cell is in the grid");
      assert.equal(cell!.focusMinutes, 25);
      assert.equal(heat.activeDays, 1, "and no other day is lit");
    });

    it("exports its local date and clock in the CSV", function () {
      const lines = toCsv([record(EDGE!)]).split("\r\n");
      const cells = lines[1]!.split(",");
      assert.equal(cells[0], "2026-03-15");
      assert.equal(cells[1], localClock(EDGE!));
      assert.equal(csvDate(EDGE!), "2026-03-15");
      assert.equal(csvTime(EDGE!), localClock(EDGE!));
    });

    it("names the backup file after the local date, not the UTC slice", function () {
      assert.notEqual(
        backupFileName(EDGE!),
        `zotero-flow-backup-${EDGE!.toISOString().slice(0, 10)}.json`,
      );
      assert.equal(backupFileName(EDGE!), "zotero-flow-backup-2026-03-15.json");
    });
  });

  describe("a session whose UTC month differs from its local month", function () {
    let EDGE: Date | null;
    let LOCAL_MONTH: string;
    let UTC_MONTH: string;

    before(function () {
      EDGE = monthEdge(2026, 2);
      LOCAL_MONTH =
        EDGE === null
          ? ""
          : `${EDGE.getFullYear()}-${String(EDGE.getMonth() + 1).padStart(2, "0")}`;
      UTC_MONTH = EDGE === null ? "" : EDGE.toISOString().slice(0, 7);
    });

    beforeEach(function () {
      if (EDGE === null) {
        this.skip();
      }
    });

    it("is built on the month boundary", function () {
      assert.isTrue(UTC_MONTH === "2026-02" || UTC_MONTH === "2026-03");
      assert.notEqual(LOCAL_MONTH, UTC_MONTH);
    });

    it("files under the local month key — and the store writes it there", async function () {
      assert.equal(monthKeyOf(EDGE!), LOCAL_MONTH);
      const stored = record(EDGE!);
      await appendSession(stored, TEST_DIR);
      const month = await readMonthSessions(LOCAL_MONTH, TEST_DIR);
      assert.lengthOf(month, 1);
      assert.equal(month[0]!.id, stored.id);
      assert.isFalse(
        await IOUtils.exists(
          PathUtils.join(
            sessionDataDir(TEST_DIR),
            `sessions-${UTC_MONTH}.jsonl`,
          ),
        ),
        "no file under the UTC month",
      );
    });
  });

  describe("the log view", function () {
    let doc: Document;

    before(function () {
      const windows = Zotero.getMainWindows();
      assert.isAtLeast(windows.length, 1, "no main window found");
      doc = windows[0]!.document;
    });

    it("groups today's edge session under Today with its local clock", async function () {
      const now = new Date();
      const start =
        offsetEdge(now.getFullYear(), now.getMonth(), now.getDate()) ??
        new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
      const source = new RecorderSource();
      source.months.set(monthKeyOf(start), [record(start)]);
      const view = createLogView({ doc, source });
      await view.sync();
      const days = view.view.querySelectorAll(".flow-log-day");
      assert.equal(days.length, 1);
      assert.equal(
        days[0]!.querySelector(".flow-log-day-date")?.textContent,
        getString("log-day-today"),
      );
      assert.equal(
        view.view.querySelector(".flow-log-row-time")?.textContent,
        `${localClock(start)}–${localClock(new Date(start.getTime() + 25 * MIN))}`,
      );
      assert.include(
        days[0]!.querySelector(".flow-log-day-summary")?.textContent ?? "",
        "25 min focus",
      );
      assert.include(source.reads, monthKeyOf(start), "read the local month");
    });

    it("builds a manually added session from its parts, never a date-string parse", async function () {
      const source = new RecorderSource();
      source.months.set(monthKeyOf(new Date()), []);
      const view = createLogView({ doc, source });
      await view.sync();
      (
        view.view.querySelector('[data-flow-action="log-add"]') as HTMLElement
      ).click();
      const form = view.view.querySelector('[data-flow-form="add"]')!;
      (
        form.querySelector('[data-flow-field="date"]') as HTMLInputElement
      ).value = "2026-03-15";
      (
        form.querySelector('[data-flow-field="time"]') as HTMLInputElement
      ).value = "00:30";
      (
        form.querySelector('[data-flow-field="minutes"]') as HTMLInputElement
      ).value = "25";
      (
        view.view.querySelector('[data-flow-action="log-save"]') as HTMLElement
      ).click();
      await settle();
      assert.lengthOf(source.adds, 1);
      assert.equal(
        source.adds[0]!.startedAt,
        new Date(2026, 2, 15, 0, 30, 0, 0).toISOString(),
        "local 00:30 on March 15 — a date-only string parse would be UTC midnight",
      );
    });
  });
});

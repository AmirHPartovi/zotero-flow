import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import { getPref, setPref } from "../src/store/prefs";
import { computeDayWindow, SessionService } from "../src/store/session-service";
import { monthKeyOf, type SessionRecord } from "../src/store/session-store";
import {
  bucketGoalMet,
  computeDailyBuckets,
  computeStreaks,
  dayKey,
  type GoalConfig,
} from "../src/stats/aggregate";
import { getString } from "../src/utils/locale";
import { computeDashboard } from "../src/stats/dashboard";
import { DEFAULT_TAG_COLORS } from "../src/store/tags";
import { createTimerPopover } from "../src/ui/popover";
import { createTimerChip } from "../src/ui/toolbar";

/**
 * FR-6 acceptance suite (#11): the daily goal and the streaks. The pure
 * math (`src/stats/aggregate.ts`) runs on fixed dates (day-start
 * offsets, gaps, the goal-met-around-a-boundary edge cases); the
 * service integration drives a throwaway directory through the real
 * log (a manual add / edit / delete recalculates instantly — there is
 * no stored counter anywhere); the surfaces (the popover footer, the
 * chip tooltip) run against scripted snapshot providers.
 */

const MIN = 60_000;
const TEST_DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-goal-test");
/** The documented default goal (minutes mode). */
const GOAL: GoalConfig = { mode: "minutes", minutes: 120, sessions: 8 };

function createEngine(clock: ManualClock): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

function createXULElement(doc: Document, name: string): Element {
  const factory = (
    doc as Document & {
      createXULElement?: (tag: string) => Element;
    }
  ).createXULElement;
  assert.isFunction(factory, "createXULElement unavailable");
  return factory!.call(doc, name);
}

/** A scratch container under the window document element. */
function createScratchHost(doc: Document): Element {
  const host = createXULElement(doc, "vbox");
  doc.documentElement!.appendChild(host);
  return host;
}

/** Await async snapshot fetches and their re-renders. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A focus record at a fixed local moment — `pick` keeps only the
 * fields the day bucketing reads.
 */
function focus(
  at: Date,
  minutes: number,
  completed = true,
): Pick<SessionRecord, "type" | "startedAt" | "actualMinutes" | "completed"> {
  return {
    type: "focus",
    startedAt: at.toISOString(),
    actualMinutes: minutes,
    completed,
  };
}

describe("daily goal & streaks (FR-6 / #11)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
  });

  // ------------------------------------------------------------------
  // The pure math (src/stats/aggregate.ts)
  // ------------------------------------------------------------------

  describe("day bucketing under a day-start offset", function () {
    it("keys a moment to the day its window starts in", function () {
      const lateNight = new Date(2026, 11, 24, 23, 30);
      assert.equal(dayKey(lateNight, 0), "2026-11-24");
      // With a 02:00 day start, 23:30 is still the 24th's window…
      assert.equal(dayKey(lateNight, 2), "2026-11-24");
      // …and 00:30 on the 25th belongs to the 24th's window (night owl).
      const afterMidnight = new Date(2026, 11, 25, 0, 30);
      assert.equal(dayKey(afterMidnight, 2), "2026-11-24");
      // 02:00 sharp opens the new day.
      const sharp = new Date(2026, 11, 25, 2, 0);
      assert.equal(dayKey(sharp, 2), "2026-11-25");
    });

    it("buckets focus records by their start day; breaks are ignored", function () {
      const buckets = computeDailyBuckets(
        [
          focus(new Date(2026, 11, 24, 9, 0), 25),
          focus(new Date(2026, 11, 24, 10, 0), 12.5, false),
          focus(new Date(2026, 11, 25, 11, 0), 25),
          {
            type: "shortBreak",
            startedAt: new Date(2026, 11, 24, 12, 0).toISOString(),
            actualMinutes: 5,
            completed: true,
          },
        ],
        0,
      );
      assert.equal(buckets.size, 2);
      const day24 = buckets.get("2026-11-24")!;
      assert.equal(day24.focusMinutes, 37.5);
      assert.equal(day24.completedFocusSessions, 1);
      const day25 = buckets.get("2026-11-25")!;
      assert.equal(day25.focusMinutes, 25);
    });

    it("met the goal in minutes or sessions mode", function () {
      const bucket = {
        start: new Date(2026, 11, 24),
        focusMinutes: 130,
        completedFocusSessions: 6,
      };
      assert.isTrue(bucketGoalMet(bucket, GOAL));
      assert.isFalse(bucketGoalMet(bucket, { ...GOAL, mode: "sessions" }));
      assert.isTrue(
        bucketGoalMet(bucket, { ...GOAL, mode: "sessions", sessions: 6 }),
      );
    });
  });

  describe("computeStreaks — always from the records", function () {
    it("an empty log has no streaks", function () {
      const streak = computeStreaks(new Map(), GOAL, new Date(2026, 11, 28), 0);
      assert.equal(streak.current, 0);
      assert.equal(streak.best, 0);
      assert.isFalse(streak.goalMetToday);
    });

    it("today joins the run the moment the goal is met", function () {
      const now = new Date(2026, 11, 28, 14, 0);
      const buckets = computeDailyBuckets(
        [
          focus(new Date(2026, 11, 27, 9, 0), 130),
          focus(new Date(2026, 11, 28, 9, 0), 130),
        ],
        0,
      );
      const streak = computeStreaks(buckets, GOAL, now, 0);
      assert.isTrue(streak.goalMetToday);
      assert.equal(streak.current, 2, "today counts the moment it is met");
      assert.equal(streak.best, 2);
    });

    it("an open today keeps the run ending yesterday", function () {
      const now = new Date(2026, 11, 28, 14, 0);
      const buckets = computeDailyBuckets(
        [
          focus(new Date(2026, 11, 26, 9, 0), 130),
          focus(new Date(2026, 11, 27, 9, 0), 130),
          focus(new Date(2026, 11, 28, 9, 0), 40), // today: in progress
        ],
        0,
      );
      const streak = computeStreaks(buckets, GOAL, now, 0);
      assert.isFalse(streak.goalMetToday);
      assert.equal(streak.current, 2, "the run ends yesterday — kept alive");
      assert.equal(streak.best, 2);
    });

    it("a missed day breaks the run", function () {
      const now = new Date(2026, 11, 28, 14, 0);
      const buckets = computeDailyBuckets(
        [
          focus(new Date(2026, 11, 24, 9, 0), 130),
          focus(new Date(2026, 11, 25, 9, 0), 130),
          // the 26th is missed entirely
          focus(new Date(2026, 11, 27, 9, 0), 130),
          focus(new Date(2026, 11, 28, 9, 0), 130),
        ],
        0,
      );
      const streak = computeStreaks(buckets, GOAL, now, 0);
      assert.equal(streak.current, 2);
      assert.equal(streak.best, 2, "the broken old run is not counted");
    });

    it("best can outlive a shorter current run", function () {
      const now = new Date(2026, 11, 28, 14, 0);
      const buckets = computeDailyBuckets(
        [
          focus(new Date(2026, 11, 20, 9, 0), 130),
          focus(new Date(2026, 11, 21, 9, 0), 130),
          focus(new Date(2026, 11, 22, 9, 0), 130),
          // the 23rd–26th missed
          focus(new Date(2026, 11, 27, 9, 0), 130),
          focus(new Date(2026, 11, 28, 9, 0), 130),
        ],
        0,
      );
      const streak = computeStreaks(buckets, GOAL, now, 0);
      assert.equal(streak.current, 2);
      assert.equal(streak.best, 3);
    });

    it("respects the day-start offset around the boundary", function () {
      // Day start 02:00 — a 01:00 session on the 28th belongs to the
      // 27th's day (the night-owl window); the run reads through it.
      const now = new Date(2026, 11, 28, 2, 30);
      const buckets = computeDailyBuckets(
        [
          focus(new Date(2026, 11, 26, 9, 0), 130),
          focus(new Date(2026, 11, 27, 23, 0), 130), // 23:00 on the 27th
          focus(new Date(2026, 11, 28, 1, 0), 130), // still the 27th's day
        ],
        2,
      );
      assert.equal(buckets.size, 2, "the night-owl session joins the 27th");
      const streak = computeStreaks(buckets, GOAL, now, 2);
      assert.isFalse(
        streak.goalMetToday,
        "01:00 on the 28th belongs to the 27th's day",
      );
      assert.equal(streak.current, 2, "the run ending yesterday");
    });

    it("a session after the boundary opens the new day's bucket", function () {
      const now = new Date(2026, 11, 28, 2, 30);
      const buckets = computeDailyBuckets(
        [
          focus(new Date(2026, 11, 27, 23, 0), 130), // the 27th's day
          focus(new Date(2026, 11, 28, 2, 30), 130), // after the 02:00 boundary
        ],
        2,
      );
      assert.equal(buckets.size, 2);
      const streak = computeStreaks(buckets, GOAL, now, 2);
      assert.isTrue(streak.goalMetToday, "02:30 is today's");
      assert.equal(streak.current, 2, "the night-owl day joins the run");
    });

    it("sessions mode counts completed focus sessions only", function () {
      const now = new Date(2026, 11, 28, 14, 0);
      const goal: GoalConfig = { mode: "sessions", minutes: 120, sessions: 2 };
      const buckets = computeDailyBuckets(
        [
          focus(new Date(2026, 11, 27, 9, 0), 25),
          focus(new Date(2026, 11, 27, 10, 0), 25, false), // abandoned
          focus(new Date(2026, 11, 27, 11, 0), 25),
          focus(new Date(2026, 11, 28, 9, 0), 25),
          focus(new Date(2026, 11, 28, 10, 0), 25),
        ],
        0,
      );
      const streak = computeStreaks(buckets, goal, now, 0);
      assert.isTrue(streak.goalMetToday);
      assert.equal(streak.current, 2);
    });
  });

  // ------------------------------------------------------------------
  // The service integration — recalculated from the log, never stored
  // ------------------------------------------------------------------

  describe("SessionService.getGoalSnapshot (from the log)", function () {
    let savedMode: string;
    let savedMinutes: number;
    let savedSessions: number;
    let savedDayStart: number;

    before(async function () {
      savedMode = getPref("goalMode");
      savedMinutes = getPref("goalMinutes");
      savedSessions = getPref("goalSessions");
      savedDayStart = getPref("dayStartHour");
      await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
    });

    after(async function () {
      setPref("goalMode", savedMode);
      setPref("goalMinutes", savedMinutes);
      setPref("goalSessions", savedSessions);
      setPref("dayStartHour", savedDayStart);
      await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
    });

    afterEach(async function () {
      await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
    });

    it("a manual add counts toward today instantly (the acceptance)", async function () {
      setPref("goalMode", "minutes");
      setPref("goalMinutes", 20);
      const service = new SessionService({ dir: TEST_DIR });
      try {
        const before = await service.getGoalSnapshot();
        assert.equal(before.focusMinutes, 0);
        assert.isFalse(before.streak.goalMetToday);

        // A 25-minute session inside TODAY's window by construction —
        // anchored at the later of the window's start and 25 min ago,
        // so the case holds at every wall-clock time (a session ending
        // now but starting yesterday belongs to yesterday, never today).
        const now = new Date();
        const { start } = computeDayWindow(now, 0);
        const startedAt = new Date(
          Math.max(start.getTime(), now.getTime() - 25 * MIN),
        );
        await service.addSession({
          id: "g_today",
          schemaVersion: 1,
          type: "focus",
          startedAt: startedAt.toISOString(),
          endedAt: now.toISOString(),
          plannedMinutes: 25,
          actualMinutes: 25,
          completed: true,
          broken: false,
          interruptionsMinutes: 0,
          itemId: "",
          itemTitle: "",
          collectionId: "",
          collectionName: "",
          tags: [],
          note: "",
          commitmentMode: false,
        });

        const after = await service.getGoalSnapshot();
        assert.equal(after.focusMinutes, 25);
        assert.equal(after.completedFocusSessions, 1);
        assert.isTrue(after.streak.goalMetToday);
        assert.equal(after.streak.current, 1, "a first goal-met day");
      } finally {
        service.dispose();
      }
    });

    it("editing or deleting a session recalculates the streak correctly", async function () {
      setPref("goalMode", "minutes");
      setPref("goalMinutes", 120);
      const service = new SessionService({ dir: TEST_DIR });
      // Anchor both records INSIDE their own day windows and in the
      // past for every wall-clock time: today's record starts at the
      // later of today's window start and 5 min ago (a future-started
      // record is beyond the snapshot's read window), yesterday's at
      // the same clock time one calendar day earlier.
      const now = new Date();
      const { start } = computeDayWindow(now, 0);
      const todayStart = new Date(
        Math.max(start.getTime(), now.getTime() - 5 * MIN),
      );
      const anchor = new Date(
        todayStart.getFullYear(),
        todayStart.getMonth(),
        todayStart.getDate(),
        todayStart.getHours(),
        todayStart.getMinutes(),
      );
      const at = (offsetDays: number): Date =>
        new Date(
          anchor.getFullYear(),
          anchor.getMonth(),
          anchor.getDate() - offsetDays,
          anchor.getHours(),
          anchor.getMinutes(),
        );
      const recordFor = (id: string, daysAgo: number): SessionRecord => ({
        id,
        schemaVersion: 1,
        type: "focus",
        startedAt: at(daysAgo).toISOString(),
        endedAt: new Date(at(daysAgo).getTime() + 130 * MIN).toISOString(),
        plannedMinutes: 130,
        actualMinutes: 130,
        completed: true,
        broken: false,
        interruptionsMinutes: 0,
        itemId: "",
        itemTitle: "",
        collectionId: "",
        collectionName: "",
        tags: [],
        note: "",
        commitmentMode: false,
      });
      // Yesterday's record can live in the previous month's file —
      // search both month keys at every lookup.
      const months = [monthKeyOf(new Date()), monthKeyOf(at(1))];
      const findRecord = async (
        id: string,
      ): Promise<SessionRecord | undefined> => {
        for (const month of months) {
          const found = (await service.listMonth(month)).find(
            (record) => record.id === id,
          );
          if (found) {
            return found;
          }
        }
        return undefined;
      };
      try {
        await service.addSession(recordFor("g_yesterday", 1));
        await service.addSession(recordFor("g_today", 0));
        let snapshot = await service.getGoalSnapshot();
        assert.equal(snapshot.streak.current, 2);

        // Delete today's record — the run ends yesterday.
        const today = await findRecord("g_today");
        assert.isOk(today);
        await service.deleteSession(today!);
        snapshot = await service.getGoalSnapshot();
        assert.isFalse(snapshot.streak.goalMetToday);
        assert.equal(snapshot.streak.current, 1);

        // Edit yesterday's below the goal — the streak is gone.
        const remaining = await findRecord("g_yesterday");
        assert.isOk(remaining);
        await service.updateSession(remaining!, {
          ...remaining!,
          actualMinutes: 40,
        });
        snapshot = await service.getGoalSnapshot();
        assert.equal(snapshot.streak.current, 0, "no stored counter to lie");
      } finally {
        service.dispose();
      }
    });

    it("respects the configured day start (night owl)", async function () {
      setPref("goalMode", "minutes");
      setPref("goalMinutes", 120);
      setPref("dayStartHour", 2);
      const service = new SessionService({ dir: TEST_DIR });
      try {
        // Anchor to the CURRENT 02:00-started window (whatever the
        // wall clock — at 00:30 the window still started yesterday
        // 02:00): a session one hour into the PREVIOUS window belongs
        // to that previous day, never today's, and it is always in the
        // past by construction.
        const { start } = computeDayWindow(new Date(), 2);
        const previousWindowStart = new Date(
          start.getFullYear(),
          start.getMonth(),
          start.getDate() - 1,
          2,
          0,
          0,
          0,
        );
        const startAt = new Date(previousWindowStart.getTime() + 60 * MIN);
        await service.addSession({
          id: "g_owl",
          schemaVersion: 1,
          type: "focus",
          startedAt: startAt.toISOString(),
          endedAt: new Date(startAt.getTime() + 130 * MIN).toISOString(),
          plannedMinutes: 130,
          actualMinutes: 130,
          completed: true,
          broken: false,
          interruptionsMinutes: 0,
          itemId: "",
          itemTitle: "",
          collectionId: "",
          collectionName: "",
          tags: [],
          note: "",
          commitmentMode: false,
        });
        const snapshot = await service.getGoalSnapshot();
        assert.equal(
          snapshot.focusMinutes,
          0,
          "an hour into the previous window is not today",
        );
      } finally {
        service.dispose();
        setPref("dayStartHour", 0);
      }
    });
  });

  // ------------------------------------------------------------------
  // The surfaces — the popover footer & the chip tooltip
  // ------------------------------------------------------------------

  describe("the popover's goal footer", function () {
    it("renders the streak, the progress and the bar; goal-met carries the attribute", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        stats: {
          getGoalSnapshot: () =>
            Promise.resolve({
              focusMinutes: 45,
              completedFocusSessions: 3,
              streak: { current: 4, best: 7, goalMetToday: false },
            }),
        },
      });
      try {
        popover.open(chip!.button);
        await settle();
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const footer = panel.querySelector(".flow-goal-footer")!;
        assert.equal(
          footer.querySelector(".flow-goal-streak")?.textContent,
          getString("goal-streak", { args: { count: 4 } }),
        );
        assert.equal(
          footer.querySelector(".flow-goal-progress")?.textContent,
          getString("goal-progress-minutes", {
            args: { done: 45, total: 120 },
          }),
        );
        const fill = footer.querySelector(".flow-goal-fill") as HTMLElement;
        assert.equal(fill.style.width, "38%", "45 of 120 minutes");
        assert.isFalse(footer.hasAttribute("data-flow-goal-met"));
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("sessions mode reads the sessions goal; goal-met lights the attribute", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        stats: {
          getGoalSnapshot: () =>
            Promise.resolve({
              focusMinutes: 90,
              completedFocusSessions: 6,
              streak: { current: 2, best: 5, goalMetToday: true },
            }),
        },
      });
      try {
        setPref("goalMode", "sessions");
        setPref("goalSessions", 8);
        popover.open(chip!.button);
        await settle();
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const footer = panel.querySelector(".flow-goal-footer")!;
        assert.equal(
          footer.querySelector(".flow-goal-progress")?.textContent,
          getString("goal-progress-sessions", {
            args: { done: 6, total: 8 },
          }),
        );
        assert.isTrue(footer.hasAttribute("data-flow-goal-met"));
      } finally {
        setPref("goalMode", "minutes");
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("refreshes on interval end — never per tick", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      let calls = 0;
      let minutesToday = 45;
      const popover = createTimerPopover({
        win,
        timer,
        stats: {
          getGoalSnapshot: () => {
            calls += 1;
            return Promise.resolve({
              focusMinutes: minutesToday,
              completedFocusSessions: 3,
              streak: { current: 1, best: 5, goalMetToday: false },
            });
          },
        },
      });
      try {
        popover.open(chip!.button);
        await settle();
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        assert.include(
          panel.querySelector(".flow-goal-progress")?.textContent ?? "",
          "45",
        );

        // Start the interval (a phase change — a refresh is expected,
        // the log's next record is being scheduled) and settle.
        timer.start();
        await settle();
        const callsAfterStart = calls;

        // Ticks alone never re-read the log…
        clock.advance(10_000);
        assert.equal(calls, callsAfterStart, "no fetch on a tick");

        // …but the interval's end does (the log gained a record).
        minutesToday = 70;
        clock.advance(25 * MIN); // the focus completes
        await settle();
        assert.isAbove(calls, callsAfterStart);
        assert.include(
          panel.querySelector(".flow-goal-progress")?.textContent ?? "",
          "70",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("no provider renders an empty, calm footer", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({ win, timer });
      try {
        popover.open(chip!.button);
        await settle();
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const footer = panel.querySelector(".flow-goal-footer")!;
        assert.equal(
          footer.querySelector(".flow-goal-streak")?.textContent,
          "",
        );
        assert.equal(
          footer.querySelector(".flow-goal-progress")?.textContent,
          "",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });

  describe("the chip's streak tooltip", function () {
    it("a two-day streak or better rides the tooltip", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({
        doc,
        timer,
        host,
        stats: {
          getGoalSnapshot: () =>
            Promise.resolve({
              focusMinutes: 45,
              completedFocusSessions: 3,
              streak: { current: 5, best: 9, goalMetToday: true },
            }),
        },
      });
      try {
        await settle();
        assert.equal(
          chip!.button.getAttribute("tooltiptext"),
          getString("chip-streak", { args: { count: 5 } }),
        );
      } finally {
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("below two days the tooltip stays the plain one", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({
        doc,
        timer,
        host,
        stats: {
          getGoalSnapshot: () =>
            Promise.resolve({
              focusMinutes: 45,
              completedFocusSessions: 3,
              streak: { current: 1, best: 9, goalMetToday: false },
            }),
        },
      });
      try {
        await settle();
        assert.equal(
          chip!.button.getAttribute("tooltiptext"),
          getString("toolbar-tooltip"),
        );
      } finally {
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });

  // ------------------------------------------------------------------
  // The today tally beside the ring (#73) — one "today", one "completed"
  // ------------------------------------------------------------------

  describe("the today tally beside the ring (#73)", function () {
    /** A full record for the real service (the service adopts the shape). */
    function fullRecord(
      id: string,
      start: Date,
      minutes: number,
    ): SessionRecord {
      return {
        id,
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
        tags: [],
        note: "",
        commitmentMode: false,
      };
    }

    /**
     * The real service reads files, so its snapshot lands a few ticks
     * after open — poll briefly instead of one `settle()`.
     */
    async function waitForCount(panel: () => HTMLElement, expected: string) {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (tallyOf(panel()).count === expected) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(tallyOf(panel()).count, expected, "the tally in time");
    }

    function tallyOf(panel: HTMLElement): {
      count: string;
      aria: string | null;
      caption: string;
      time: string;
    } {
      return {
        count: panel.querySelector(".flow-today-count")?.textContent ?? "",
        aria:
          panel
            .querySelector(".flow-today-count")
            ?.getAttribute("aria-label") ?? null,
        caption: panel.querySelector(".flow-today-caption")?.textContent ?? "",
        time: panel.querySelector(".flow-today-time")?.textContent ?? "",
      };
    }

    it("renders the completed sessions and the day's focus time from the footer's snapshot", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      let calls = 0;
      const popover = createTimerPopover({
        win,
        timer,
        stats: {
          getGoalSnapshot: () => {
            calls += 1;
            return Promise.resolve({
              focusMinutes: 80,
              completedFocusSessions: 3,
              streak: { current: 1, best: 5, goalMetToday: false },
            });
          },
        },
      });
      try {
        popover.open(chip!.button);
        await settle();
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const tally = tallyOf(panel);
        assert.equal(tally.count, "3");
        assert.equal(
          tally.aria,
          getString("today-count-aria", { args: { count: 3 } }),
        );
        assert.equal(tally.caption, getString("today-caption"));
        assert.equal(tally.time, "1h 20m", "the dashboard's duration format");
        assert.equal(calls, 1, "the footer and the tally share one read");
        // Beside the ring, in the ring block.
        assert.isOk(
          panel.querySelector(".flow-ring-block .flow-today"),
          "inside the ring block",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("an empty day reads 0 and 0m", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        stats: {
          getGoalSnapshot: () =>
            Promise.resolve({
              focusMinutes: 0,
              completedFocusSessions: 0,
              streak: { current: 0, best: 0, goalMetToday: false },
            }),
        },
      });
      try {
        popover.open(chip!.button);
        await settle();
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        assert.equal(tallyOf(panel).count, "0");
        assert.equal(tallyOf(panel).time, "0m");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("refreshes when the interval completes — never per tick", async function () {
      const host = createScratchHost(doc);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      let calls = 0;
      let sessionsToday = 2;
      const popover = createTimerPopover({
        win,
        timer,
        stats: {
          getGoalSnapshot: () => {
            calls += 1;
            return Promise.resolve({
              focusMinutes: 50,
              completedFocusSessions: sessionsToday,
              streak: { current: 1, best: 5, goalMetToday: false },
            });
          },
        },
      });
      try {
        popover.open(chip!.button);
        await settle();
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        assert.equal(tallyOf(panel).count, "2");

        timer.start();
        await settle();
        const callsAfterStart = calls;
        clock.advance(10_000);
        assert.equal(calls, callsAfterStart, "no fetch on a tick");
        assert.equal(tallyOf(panel).count, "2", "and no change on a tick");

        sessionsToday = 3;
        clock.advance(25 * MIN); // the focus completes — the log gains a record
        await settle();
        assert.isAbove(calls, callsAfterStart);
        assert.equal(tallyOf(panel).count, "3");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("counts the FR-6 day's completed sessions — equal to the sessions-mode footer and the dashboard's Today card", async function () {
      setPref("dayStartHour", 2);
      setPref("goalMode", "sessions");
      setPref("goalSessions", 8);
      const service = new SessionService({ dir: TEST_DIR });
      try {
        // Anchored on today's window by construction (wall-clock safe):
        // two sessions inside it, one just before it — the night owl
        // that the 02:00 day start files under yesterday.
        const now = new Date();
        const { start } = computeDayWindow(now, 2);
        const inside = Math.max(start.getTime(), now.getTime() - 2 * 60 * MIN);
        const records = [
          fullRecord("t_in_1", new Date(inside), 25),
          fullRecord("t_in_2", new Date(inside + MIN), 25),
          fullRecord("t_night", new Date(start.getTime() - 10 * MIN), 25),
        ];
        for (const record of records) {
          await service.addSession(record);
        }
        const snapshot = await service.getGoalSnapshot();
        assert.equal(snapshot.completedFocusSessions, 2);

        const host = createScratchHost(doc);
        const clock = new ManualClock();
        const timer = createEngine(clock);
        const chip = createTimerChip({ doc, timer, host });
        const popover = createTimerPopover({ win, timer, stats: service });
        try {
          popover.open(chip!.button);
          await settle();
          const panel = doc.querySelector(".flow-popover") as HTMLElement;
          await waitForCount(() => panel, "2");
          assert.equal(
            panel.querySelector(".flow-goal-progress")?.textContent,
            getString("goal-progress-sessions", {
              args: { done: 2, total: 8 },
            }),
            "the sessions-mode footer agrees",
          );
          const today = computeDashboard(records, {
            range: "today",
            now,
            dayStartHour: 2,
            goal: { mode: "minutes", minutes: 120, sessions: 8 },
            colors: DEFAULT_TAG_COLORS,
          });
          assert.equal(today.completedFocusSessions, 2, "the dashboard agrees");

          // A manual add inside the window shows at the next refresh point
          // (the popover's open).
          await service.addSession(
            fullRecord("t_added", new Date(inside + 2 * MIN), 25),
          );
          popover.close();
          popover.open(chip!.button);
          await settle();
          await waitForCount(
            () => doc.querySelector(".flow-popover") as HTMLElement,
            "3",
          );
        } finally {
          popover.destroy();
          chip?.destroy();
          timer.dispose();
          host.remove();
        }
      } finally {
        service.dispose();
        setPref("goalMode", "minutes");
        setPref("dayStartHour", 0);
        await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
      }
    });
  });
});

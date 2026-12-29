import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import { SessionService } from "../src/store/session-service";
import {
  createSessionId,
  monthKeyOf,
  readMonthSessions,
  type SessionRecord,
} from "../src/store/session-store";

/**
 * Session logging acceptance (#13 items 1–2, alarm-suite style): the
 * engine's `phaseChange` is what turns intervals into records on
 * disk. Engines are isolated instances driven by a ManualClock, each
 * service writes into a throwaway directory, and the production
 * singleton on Zotero.Flow stays untouched.
 *
 * The log-view source surface (#13 item 4) rides along: listMonth,
 * updateSession, deleteSession and the manual add — the FR-8
 * acceptance ("a manually added session counts toward the day's goal")
 * included.
 */
const TEST_DIR = PathUtils.join(
  PathUtils.profileDir,
  "zotero-flow-session-test",
);
const MIN = 60_000;

function createEngine(
  clock: ManualClock,
  raw: Partial<typeof DEFAULT_TIMER_CONFIG> = {},
): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, ...raw },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

/** Advance whole minutes of virtual time. */
function run(clock: ManualClock, minutes: number): void {
  clock.advance(minutes * MIN);
}

/** The current month's records in the test directory. */
function monthRecords() {
  return readMonthSessions(monthKeyOf(new Date()), TEST_DIR);
}

/** A full record at `at`, `minutes` long (the manual-add shape). */
function makeRecord(id: string, minutes: number, at: Date): SessionRecord {
  return {
    id,
    schemaVersion: 1,
    type: "focus",
    startedAt: at.toISOString(),
    endedAt: new Date(at.getTime() + minutes * MIN).toISOString(),
    plannedMinutes: minutes,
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

describe("session logging (FR-1 / #13)", function () {
  before(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  afterEach(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  after(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  describe("engine → disk (the item-2 acceptance)", function () {
    it("a completed interval writes a record to disk", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.start();
        run(clock, 25); // focus completes → short break auto-starts
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1, "only the focus interval was left");
        assert.equal(records[0]?.type, "focus");
        assert.isTrue(records[0]?.completed);
        assert.equal(records[0]?.plannedMinutes, 25);
        assert.equal(records[0]?.actualMinutes, 25);

        run(clock, 5); // the break completes → focus enters paused
        await service.flush();
        const both = await monthRecords();
        assert.lengthOf(both, 2, "breaks are logged too");
        assert.equal(both[1]?.type, "shortBreak");
        assert.isTrue(both[1]?.completed);
        assert.equal(both[1]?.actualMinutes, 5);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("a sub-minute skip writes nothing", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.start();
        clock.advance(30_000); // half a minute of focus
        timer.skip(); // → the earned short break auto-starts
        run(clock, 5); // the break runs to completion
        await service.flush();
        const records = await monthRecords();
        // The 30 s focus was noise; the completed break still logs.
        assert.lengthOf(records, 1);
        assert.equal(records[0]?.type, "shortBreak");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("an abandoned interval logs once it consumed a minute", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.start();
        run(clock, 2); // 2 min of engine time
        timer.skip(); // abandoned mid-focus
        await service.flush();
        const records = await monthRecords();
        assert.lengthOf(records, 1);
        assert.equal(records[0]?.type, "focus");
        assert.isFalse(records[0]?.completed);
        assert.equal(records[0]?.actualMinutes, 2);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  describe("the task row's note", function () {
    it("currentTask is recorded as the session's note", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        service.currentTask = "reading the methods section";
        timer.start();
        run(clock, 25);
        await service.flush();
        const records = await monthRecords();
        assert.equal(records[0]?.note, "reading the methods section");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  describe("today's totals (the #11 data path)", function () {
    it("sums completed focus minutes and sessions from the log", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.start();
        run(clock, 25); // one completed focus session
        await service.flush();
        const stats = await service.getTodayStats();
        assert.equal(stats.focusMinutes, 25);
        assert.equal(stats.completedFocusSessions, 1);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  describe("the log view's source surface (#13 item 4)", function () {
    it("listMonth returns what the engine wrote", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        timer.start();
        run(clock, 25);
        await service.flush();
        const month = await service.listMonth(monthKeyOf(new Date()));
        assert.lengthOf(month, 1);
        assert.equal(month[0]?.type, "focus");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("a manual add counts toward today's totals (the FR-8 acceptance)", async function () {
      const service = new SessionService({ dir: TEST_DIR });
      const now = new Date();
      const record = makeRecord(createSessionId(now.getTime()), 30, now);
      await service.addSession(record);
      const stats = await service.getTodayStats();
      assert.equal(stats.focusMinutes, 30);
      assert.equal(stats.completedFocusSessions, 1);
      const month = await service.listMonth(monthKeyOf(now));
      assert.lengthOf(month, 1, "the manual session is stored");
    });

    it("updateSession edits the stored record through the service", async function () {
      const service = new SessionService({ dir: TEST_DIR });
      const now = new Date();
      const source = makeRecord("s_service_edit", 25, now);
      await service.addSession(source);
      const edited = { ...source, note: "corrected", actualMinutes: 20 };
      assert.isTrue(await service.updateSession(source, edited));
      const month = await service.listMonth(monthKeyOf(now));
      assert.lengthOf(month, 1);
      assert.equal(month[0]?.note, "corrected");
      assert.equal(month[0]?.actualMinutes, 20);
    });

    it("deleteSession removes the stored record", async function () {
      const service = new SessionService({ dir: TEST_DIR });
      const now = new Date();
      const a = makeRecord("s_service_a", 25, now);
      const b = makeRecord("s_service_b", 25, new Date(now.getTime() + MIN));
      await service.addSession(a);
      await service.addSession(b);
      assert.isTrue(await service.deleteSession(a));
      const month = await service.listMonth(monthKeyOf(now));
      assert.deepEqual(
        month.map((entry) => entry.id),
        ["s_service_b"],
      );
    });
  });

  describe("dispose & the startup wiring", function () {
    it("dispose unsubscribes — a later completion writes nothing", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      service.dispose();
      timer.start();
      run(clock, 25);
      await service.flush();
      assert.deepEqual(await monthRecords(), []);
      timer.dispose();
    });

    it("exposes the session service on Zotero.Flow", function () {
      const flow = (
        Zotero as unknown as {
          Flow?: {
            api?: {
              session?: {
                currentTask?: string;
                currentLink?: { itemId?: string } | null;
                getTodayStats?: unknown;
                attach?: unknown;
                listMonth?: unknown;
                updateSession?: unknown;
                deleteSession?: unknown;
                addSession?: unknown;
                linkItem?: unknown;
                linkCollection?: unknown;
                clearLink?: unknown;
              };
            };
          };
        }
      ).Flow;
      assert.isDefined(flow?.api?.session, "api.session");
      assert.isString(flow?.api?.session?.currentTask);
      assert.isFunction(flow?.api?.session?.getTodayStats);
      assert.isFunction(flow?.api?.session?.attach);
      // The log-view surface (#13 item 4) is exposed with the service.
      assert.isFunction(flow?.api?.session?.listMonth);
      assert.isFunction(flow?.api?.session?.updateSession);
      assert.isFunction(flow?.api?.session?.deleteSession);
      assert.isFunction(flow?.api?.session?.addSession);
      // The FR-7 link surface (#12) rides the same singleton.
      assert.equal(flow?.api?.session?.currentLink ?? null, null);
      assert.isFunction(flow?.api?.session?.linkItem);
      assert.isFunction(flow?.api?.session?.linkCollection);
      assert.isFunction(flow?.api?.session?.clearLink);
    });
  });
});

import "./globals";
import { assert } from "chai";
import {
  appendSession,
  createSessionId,
  getSessionsBetween,
  monthKeyOf,
  parseSessionLine,
  readMonthSessions,
  sessionDataDir,
  sessionFilePath,
  type SessionRecord,
} from "../src/store/session-store";
import { computeDayWindow } from "../src/store/session-service";

/**
 * Session log acceptance (FR-1 "log the session" / FR-8 foundation).
 * Runs inside a live Zotero so the real IOUtils/PathUtils stack is
 * exercised; all file work happens in a throwaway test directory.
 */
const TEST_DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-test");
const MIN = 60_000;

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
  const now = Date.now();
  return {
    id: createSessionId(now),
    schemaVersion: 1,
    type: "focus",
    startedAt: new Date(now).toISOString(),
    endedAt: new Date(now + 25 * MIN).toISOString(),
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
    ...overrides,
  };
}

describe("session store (FR-1 session logging / FR-8 foundation)", function () {
  before(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
    await IOUtils.makeDirectory(TEST_DIR, { ignoreExisting: true });
  });

  after(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  describe("pure helpers", function () {
    it("keys files by local month", function () {
      assert.equal(monthKeyOf(new Date(2026, 0, 1)), "2026-01");
      assert.equal(monthKeyOf(new Date(2026, 11, 31, 23, 59)), "2026-12");
      assert.equal(
        sessionFilePath(new Date(2026, 2, 15), TEST_DIR),
        PathUtils.join(TEST_DIR, "sessions-2026-03.jsonl"),
      );
    });

    it("parses a valid line", function () {
      const source = record({ note: "reading" });
      const parsed = parseSessionLine(JSON.stringify(source));
      assert.isNotNull(parsed);
      assert.equal(parsed?.id, source.id);
      assert.equal(parsed?.type, "focus");
      assert.equal(parsed?.note, "reading");
      assert.equal(parsed?.schemaVersion, 1);
    });

    it("rejects blank, malformed and wrong-schema lines", function () {
      assert.isNull(parseSessionLine(""));
      assert.isNull(parseSessionLine("   "));
      assert.isNull(parseSessionLine("not json at all"));
      assert.isNull(parseSessionLine('{"no":"schema"}'));
      assert.isNull(
        parseSessionLine(
          JSON.stringify(record({ schemaVersion: 99, id: "s_x" })),
        ),
      );
      assert.isNull(
        parseSessionLine(
          JSON.stringify(record({ startedAt: "not-a-date", id: "s_y" })),
        ),
      );
    });

    it("normalizes corrupt field types instead of failing", function () {
      const raw = record({ plannedMinutes: "30" as unknown as number });
      const parsed = parseSessionLine(JSON.stringify(raw));
      assert.isNotNull(parsed);
      // A wrong-typed numeric field falls back rather than poisoning math.
      assert.equal(parsed?.plannedMinutes, 0);
    });
  });

  describe("append & read round-trips", function () {
    it("appends and reads back a session in the current month", async function () {
      const source = record({ note: "round trip" });
      await appendSession(source, TEST_DIR);
      const month = await readMonthSessions(monthKeyOf(new Date()), TEST_DIR);
      const found = month.find((entry) => entry.id === source.id);
      assert.isDefined(found, "appended session not found in its month file");
      assert.equal(found?.note, "round trip");
      assert.equal(found?.completed, true);
    });

    it("reads a missing month as an empty log", async function () {
      const month = await readMonthSessions("1999-01", TEST_DIR);
      assert.deepEqual(month, []);
    });

    it("returns only sessions inside the requested window", async function () {
      const now = new Date();
      const inRange = record({
        id: "s_in_range",
        startedAt: new Date(now.getTime() - 10 * MIN).toISOString(),
      });
      const tooOld = record({
        id: "s_too_old",
        startedAt: new Date(now.getTime() - 10 * 24 * 3_600_000).toISOString(),
      });
      await appendSession(inRange, TEST_DIR);
      await appendSession(tooOld, TEST_DIR);
      const sessions = await getSessionsBetween(
        new Date(now.getTime() - 60 * MIN),
        now,
        TEST_DIR,
      );
      assert.include(
        sessions.map((entry) => entry.id),
        "s_in_range",
      );
      assert.notInclude(
        sessions.map((entry) => entry.id),
        "s_too_old",
      );
    });
  });

  describe("corruption handling", function () {
    it("skips malformed lines without losing the rest of the month", async function () {
      const monthKey = "2026-06";
      const path = PathUtils.join(
        sessionDataDir(TEST_DIR),
        `sessions-${monthKey}.jsonl`,
      );
      const good = record({ id: "s_good_line", note: "survivor" });
      await IOUtils.writeUTF8(
        path,
        `${JSON.stringify(good)}\n{{{garbage}}}\n\n`,
        { mode: "appendOrCreate" },
      );
      const month = await readMonthSessions(monthKey, TEST_DIR);
      assert.lengthOf(month, 1);
      assert.equal(month[0]?.id, "s_good_line");
    });

    it("quarantines an unreadable file instead of deleting it", async function () {
      const monthKey = "2026-07";
      const path = PathUtils.join(
        sessionDataDir(TEST_DIR),
        `sessions-${monthKey}.jsonl`,
      );
      // A directory in place of the file makes readUTF8 fail while the
      // path exists — the quarantine path (read error, not missing file).
      await IOUtils.makeDirectory(path, { ignoreExisting: true });
      const month = await readMonthSessions(monthKey, TEST_DIR);
      assert.deepEqual(month, [], "unreadable month reads as empty");
      const children = await IOUtils.getChildren(sessionDataDir(TEST_DIR));
      const quarantined = children.find((child) =>
        child.startsWith(`${path}.corrupt-`),
      );
      assert.isDefined(
        quarantined,
        "the corrupt file was renamed, not deleted",
      );
    });
  });

  describe("day window (FR-6 day boundary)", function () {
    it("splits days at midnight by default", function () {
      const lateNight = new Date(2026, 11, 25, 23, 59);
      const window = computeDayWindow(lateNight, 0);
      assert.equal(window.start.getFullYear(), 2026);
      assert.equal(window.start.getMonth(), 11);
      assert.equal(window.start.getDate(), 25);
      assert.equal(window.start.getHours(), 0);
      assert.equal(
        window.end.getTime() - window.start.getTime(),
        24 * 3_600_000,
      );
      const afterMidnight = new Date(2026, 11, 26, 0, 1);
      assert.equal(computeDayWindow(afterMidnight, 0).start.getDate(), 26);
    });

    it("shifts the boundary to a late day start", function () {
      // With a 05:00 day start, 03:00 still belongs to the previous day.
      const nightOwl = new Date(2026, 11, 26, 3, 0);
      const window = computeDayWindow(nightOwl, 5);
      assert.equal(window.start.getDate(), 25);
      assert.equal(window.start.getHours(), 5);
      const earlyBird = new Date(2026, 11, 26, 6, 0);
      assert.equal(computeDayWindow(earlyBird, 5).start.getDate(), 26);
    });

    it("clamps an invalid day-start hour", function () {
      const now = new Date(2026, 11, 26, 12, 0);
      assert.equal(computeDayWindow(now, 42).start.getHours(), 23);
      assert.equal(computeDayWindow(now, -7).start.getHours(), 0);
    });
  });
});

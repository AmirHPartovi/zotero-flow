import "./globals";
import { assert } from "chai";
import {
  appendSession,
  createSessionId,
  deleteSession,
  getSessionsBetween,
  migrateSessions,
  monthKeyOf,
  parseSessionLine,
  readMonthSessions,
  sessionDataDir,
  sessionFilePath,
  updateSession,
  type SessionRecord,
} from "../src/store/session-store";
import { computeDayWindow } from "../src/store/session-service";

/**
 * Session log acceptance (FR-1 "log the session" / FR-8 foundation,
 * #13 items 4–5): the append-only core, the atomic rewrite path
 * (edit/delete), and the startup schema migration. Runs inside a live
 * Zotero so the real IOUtils/PathUtils stack is exercised; all file
 * work happens in a throwaway test directory, one isolated month per
 * case.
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

/** Write a fixed month's file directly (bypassing the append path). */
async function writeMonth(monthKey: string, text: string): Promise<void> {
  const path = PathUtils.join(
    sessionDataDir(TEST_DIR),
    `sessions-${monthKey}.jsonl`,
  );
  await IOUtils.makeDirectory(sessionDataDir(TEST_DIR), {
    ignoreExisting: true,
  });
  await IOUtils.writeUTF8(path, text, { mode: "appendOrCreate" });
}

async function monthText(monthKey: string): Promise<string> {
  return IOUtils.readUTF8(
    PathUtils.join(sessionDataDir(TEST_DIR), `sessions-${monthKey}.jsonl`),
  );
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

  describe("edit & delete (the atomic rewrite path, #13 item 4)", function () {
    it("rewrites a record in place; the rest of the month survives", async function () {
      const monthKey = "2026-03";
      const source = record({
        id: "s_edit_me",
        note: "before",
        startedAt: new Date(2026, 2, 10, 9, 0).toISOString(),
        endedAt: new Date(2026, 2, 10, 9, 25).toISOString(),
      });
      const other = record({
        id: "s_keep",
        note: "kept",
        startedAt: new Date(2026, 2, 11, 9, 0).toISOString(),
        endedAt: new Date(2026, 2, 11, 9, 25).toISOString(),
      });
      await appendSession(source, TEST_DIR);
      await appendSession(other, TEST_DIR);
      const updated = { ...source, note: "after", actualMinutes: 12.5 };
      assert.isTrue(await updateSession(source, updated, TEST_DIR));
      const month = await readMonthSessions(monthKey, TEST_DIR);
      assert.lengthOf(month, 2);
      assert.equal(month.find((r) => r.id === "s_edit_me")?.note, "after");
      assert.equal(month.find((r) => r.id === "s_keep")?.note, "kept");
    });

    it("returns false and touches nothing for an unknown id", async function () {
      const monthKey = monthKeyOf(new Date());
      const path = PathUtils.join(
        sessionDataDir(TEST_DIR),
        `sessions-${monthKey}.jsonl`,
      );
      const source = record({ id: "s_real" });
      await appendSession(source, TEST_DIR);
      const before = await IOUtils.readUTF8(path);
      const ghost = record({ id: "s_ghost" });
      assert.isFalse(await updateSession(ghost, ghost, TEST_DIR));
      assert.isFalse(await deleteSession(ghost, TEST_DIR));
      assert.equal(
        await IOUtils.readUTF8(path),
        before,
        "an unknown id leaves the file untouched",
      );
    });

    it("moves a session across a month boundary without losing it", async function () {
      // January → February: months no other case in this suite touches
      // (June/July are taken by the corruption cases).
      const january = record({
        id: "s_mover",
        startedAt: new Date(2026, 0, 15, 10, 0).toISOString(),
        endedAt: new Date(2026, 0, 15, 10, 25).toISOString(),
      });
      await appendSession(january, TEST_DIR);
      const february = {
        ...january,
        startedAt: new Date(2026, 1, 1, 9, 0).toISOString(),
        endedAt: new Date(2026, 1, 1, 9, 25).toISOString(),
      };
      assert.isTrue(await updateSession(january, february, TEST_DIR));
      assert.deepEqual(
        (await readMonthSessions("2026-01", TEST_DIR)).map((r) => r.id),
        [],
      );
      assert.deepEqual(
        (await readMonthSessions("2026-02", TEST_DIR)).map((r) => r.id),
        ["s_mover"],
      );
    });

    it("carries unadoptable lines verbatim through a rewrite", async function () {
      const monthKey = "2026-09";
      const source = record({
        id: "s_rewrite",
        startedAt: new Date(2026, 8, 20, 9, 0).toISOString(),
        endedAt: new Date(2026, 8, 20, 9, 25).toISOString(),
      });
      await writeMonth(
        monthKey,
        `{{{garbage}}}\n\n${JSON.stringify(source)}\n`,
      );
      assert.isTrue(
        await updateSession(source, { ...source, note: "rewritten" }, TEST_DIR),
      );
      const text = await monthText(monthKey);
      assert.include(text, "{{{garbage}}}", "the malformed line survives");
      assert.notInclude(text, "\n\n", "blank lines are dropped");
      assert.include(text, '"rewritten"');
    });

    it("deleting the last record leaves an empty month that reads as empty", async function () {
      const monthKey = "2026-10";
      const path = PathUtils.join(
        sessionDataDir(TEST_DIR),
        `sessions-${monthKey}.jsonl`,
      );
      const source = record({
        id: "s_last",
        startedAt: new Date(2026, 9, 5, 8, 0).toISOString(),
        endedAt: new Date(2026, 9, 5, 8, 25).toISOString(),
      });
      await appendSession(source, TEST_DIR);
      assert.isTrue(await deleteSession(source, TEST_DIR));
      assert.isTrue(await IOUtils.exists(path), "the month file remains");
      assert.deepEqual(await readMonthSessions(monthKey, TEST_DIR), []);
    });
  });

  describe("schema migration (#13 item 5)", function () {
    it("adopts a legacy line into v1 with a stable id; the pass is idempotent", async function () {
      const monthKey = "2026-11";
      const legacy = {
        type: "focus",
        startedAt: new Date(2026, 10, 3, 9, 0).toISOString(),
        endedAt: new Date(2026, 10, 3, 9, 25).toISOString(),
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
        note: "legacy",
        commitmentMode: false,
      };
      await writeMonth(monthKey, `${JSON.stringify(legacy)}\n`);
      const first = await migrateSessions(TEST_DIR);
      assert.isAtLeast(first.scannedFiles, 1);
      assert.equal(first.rewrittenFiles, 1);
      assert.equal(first.migratedRecords, 1);
      const month = await readMonthSessions(monthKey, TEST_DIR);
      assert.lengthOf(month, 1);
      assert.equal(month[0]?.schemaVersion, 1);
      assert.match(month[0]?.id ?? "", /^s_/, "an id was derived");
      const id = month[0]?.id;
      const second = await migrateSessions(TEST_DIR);
      assert.equal(second.rewrittenFiles, 0, "the second pass is a no-op");
      assert.equal(
        (await readMonthSessions(monthKey, TEST_DIR))[0]?.id,
        id,
        "the derived id is stable",
      );
    });

    it("re-serializes a non-canonical v1 record and drops unknown fields", async function () {
      const monthKey = "2026-04";
      const base = record({
        id: "s_extra",
        startedAt: new Date(2026, 3, 12, 14, 0).toISOString(),
        endedAt: new Date(2026, 3, 12, 14, 25).toISOString(),
      });
      await writeMonth(
        monthKey,
        `${JSON.stringify({ ...base, leftover: "x" })}\n`,
      );
      const report = await migrateSessions(TEST_DIR);
      assert.equal(report.migratedRecords, 0, "same-version, non-canonical");
      assert.equal(report.rewrittenFiles, 1);
      assert.notInclude(await monthText(monthKey), "leftover");
      assert.deepEqual(await readMonthSessions(monthKey, TEST_DIR), [base]);
    });

    it("keeps future-version lines verbatim and ignores temps and quarantine copies", async function () {
      const monthKey = "2026-05";
      const path = PathUtils.join(
        sessionDataDir(TEST_DIR),
        `sessions-${monthKey}.jsonl`,
      );
      const legacy = {
        type: "shortBreak",
        startedAt: new Date(2026, 4, 2, 10, 0).toISOString(),
        endedAt: new Date(2026, 4, 2, 10, 5).toISOString(),
        plannedMinutes: 5,
        actualMinutes: 5,
        completed: true,
      };
      const future = record({
        id: "s_future",
        schemaVersion: 99,
        startedAt: new Date(2026, 4, 2, 11, 0).toISOString(),
        endedAt: new Date(2026, 4, 2, 11, 3).toISOString(),
      });
      await writeMonth(
        monthKey,
        `${JSON.stringify(legacy)}\n${JSON.stringify(future)}\n`,
      );
      // A stale temp at the rewrite path's own scratch slot: its old
      // content must never leak into the month (the rewrite overwrites
      // the scratch before moving it into place).
      await IOUtils.writeUTF8(`${path}.tmp`, "garbage\n", {
        mode: "appendOrCreate",
      });
      await IOUtils.makeDirectory(`${path}.corrupt-1`, {
        ignoreExisting: true,
      });
      const report = await migrateSessions(TEST_DIR);
      assert.isAtLeast(report.scannedFiles, 1);
      assert.equal(report.rewrittenFiles, 1);
      assert.equal(report.migratedRecords, 1);
      const text = await monthText(monthKey);
      assert.include(
        text,
        JSON.stringify(future),
        "the future-version line is carried verbatim",
      );
      assert.notInclude(text, "garbage", "the temp never leaks in");
      assert.equal(
        (await readMonthSessions(monthKey, TEST_DIR)).length,
        1,
        "the future line is invisible to the strict reader",
      );
      // A leftover temp next to a month the pass does NOT rewrite is
      // left exactly as it is — the pass never reads temp files.
      const idleTemp = PathUtils.join(
        sessionDataDir(TEST_DIR),
        "sessions-2026-10.jsonl.tmp",
      );
      await IOUtils.writeUTF8(idleTemp, "idle garbage\n", {
        mode: "appendOrCreate",
      });
      await migrateSessions(TEST_DIR);
      assert.isTrue(
        await IOUtils.exists(idleTemp),
        "an untouched month's temp is left alone",
      );
      assert.equal(
        await IOUtils.readUTF8(idleTemp),
        "idle garbage\n",
        "the pass never reads a temp as data",
      );
    });

    it("leaves canonical months untouched and no-ops without a data directory", async function () {
      const isolated = PathUtils.join(
        PathUtils.profileDir,
        "zotero-flow-migrate-test",
      );
      try {
        await IOUtils.remove(isolated, {
          ignoreAbsent: true,
          recursive: true,
        });
        const source = record({
          id: "s_canonical",
          startedAt: new Date(2026, 1, 8, 9, 0).toISOString(),
          endedAt: new Date(2026, 1, 8, 9, 25).toISOString(),
        });
        await appendSession(source, isolated);
        const path = PathUtils.join(
          sessionDataDir(isolated),
          "sessions-2026-02.jsonl",
        );
        const before = await IOUtils.readUTF8(path);
        const report = await migrateSessions(isolated);
        assert.equal(report.scannedFiles, 1);
        assert.equal(report.rewrittenFiles, 0);
        assert.equal(await IOUtils.readUTF8(path), before);
      } finally {
        await IOUtils.remove(isolated, {
          ignoreAbsent: true,
          recursive: true,
        });
      }
      const missing = await migrateSessions(
        PathUtils.join(PathUtils.profileDir, "zotero-flow-no-such-dir"),
      );
      assert.equal(missing.scannedFiles, 0);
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

import "./globals";
import { assert } from "chai";
import { computeDashboard } from "../src/stats/dashboard";
import {
  CSV_BOM,
  CSV_COLUMNS,
  CSV_TAG_SEPARATOR,
  csvDate,
  csvField,
  csvFileName,
  csvLine,
  toCsv,
  writeCsvFile,
} from "../src/stats/export";
import {
  BACKUP_FORMAT,
  BACKUP_SCHEMA_VERSION,
  BackupError,
  createBackup,
  parseBackup,
  restoreBackup,
  serializeBackup,
} from "../src/store/backup";
import {
  getPref,
  restorePrefs,
  setPref,
  snapshotPrefs,
} from "../src/store/prefs";
import { SessionService } from "../src/store/session-service";
import { decksDir, readAllDecks } from "../src/todo/deck-store";
import { addCard, createDeck, type Deck } from "../src/todo/model";
import {
  appendSession,
  listAllSessions,
  readMonthSessions,
  sessionDataDir,
  type SessionRecord,
} from "../src/store/session-store";

/**
 * Export & backup (FR-13 / #22): the CSV serialization (Flow's column
 * set + the Zotero columns, RFC 4180 quoting, the BOM, the IOUtils
 * round trip) reconciled against the dashboard — the Phase 4 exit
 * criterion — and the JSON backup: a lossless round-trip on the same
 * version, validation of what is not a backup, and the two restore
 * policies on a throwaway data directory inside the live Zotero.
 */

const DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-test-export");

/** Write a deck into the throwaway folder (the backup tests' seed). */
async function writeDeckFileForTest(deck: Deck): Promise<void> {
  await IOUtils.makeDirectory(decksDir(DIR), { ignoreExisting: true });
  await IOUtils.writeUTF8(
    PathUtils.join(decksDir(DIR), `${deck.id}.json`),
    `${JSON.stringify(deck)}\n`,
    { mode: "overwrite" },
  );
}
const NOW = new Date(2026, 2, 15, 10, 0, 0);
const GOAL = { mode: "minutes", minutes: 120, sessions: 8 } as const;
const COLORS = { Reading: "#FF5A36" } as const;

function at(
  year: number,
  month: number,
  day: number,
  hours = 9,
  minutes = 0,
): Date {
  return new Date(year, month, day, hours, minutes, 0, 0);
}

/** A focus record with a deterministic id and the given shape. */
function focus(
  minutes: number,
  start: Date,
  overrides: Partial<SessionRecord> = {},
): SessionRecord {
  return {
    id: `s_${start.getTime().toString(36)}_${minutes}`,
    schemaVersion: 1,
    type: "focus",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + minutes * 60_000).toISOString(),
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
    ...overrides,
  };
}

/** March 2026: four linked/totalled focus days and one break. */
const MARCH: SessionRecord[] = [
  focus(50, at(2026, 2, 15, 9), {
    itemId: "A",
    itemTitle: "A Survey on Flip Distance",
    collectionId: "G",
    collectionName: "Computational Geometry",
    tags: ["Reading"],
    interruptionsMinutes: 3.1,
  }),
  focus(30, at(2026, 2, 14, 14), { tags: ["Reading", "Review"] }),
  focus(25.5, at(2026, 2, 12, 8), { plannedMinutes: 30, completed: false }),
  focus(40, at(2026, 2, 2, 20), { tags: ["Writing"] }),
  focus(5, at(2026, 2, 13, 11), { type: "shortBreak", actualMinutes: 5 }),
];

/** Older months, for the whole-log paths. */
const OLDER: SessionRecord[] = [
  focus(60, at(2026, 1, 20, 10), { itemId: "B", itemTitle: "February read" }),
  focus(45, at(2026, 0, 5, 10), { itemId: "C", itemTitle: "January read" }),
];

/** A minimal RFC 4180 reader for the reconciliation checks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const body = text.startsWith(CSV_BOM) ? text.slice(1) : text;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]!;
    if (quoted) {
      if (char === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && body[i + 1] === "\n") {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

describe("export & backup (FR-13 / #22)", function () {
  describe("the CSV serialization", function () {
    it("starts with the BOM and the documented header", function () {
      const text = toCsv([]);
      assert.equal(text, `${CSV_BOM}${csvLine(CSV_COLUMNS)}\r\n`);
      assert.deepEqual(
        [...CSV_COLUMNS],
        [
          "date",
          "start",
          "end",
          "planned min",
          "actual min",
          "type",
          "item title",
          "collection",
          "tags",
          "interruptions min",
          "completed",
        ],
      );
    });

    it("quotes only what RFC 4180 requires", function () {
      assert.equal(csvField("plain"), "plain");
      assert.equal(csvField(""), "");
      assert.equal(csvField("a,b"), '"a,b"');
      assert.equal(csvField('say "hi"'), '"say ""hi"""');
      assert.equal(csvField("two\nlines"), '"two\nlines"');
      assert.equal(csvField(" padded "), '" padded "');
      assert.equal(csvLine(["x", "a,b", ""]), 'x,"a,b",');
    });

    it("writes local dates and times, one decimal, tags joined", function () {
      const rows = parseCsv(toCsv(MARCH));
      assert.equal(rows.length, 6);
      const first = rows[1]!;
      assert.deepEqual(first, [
        "2026-03-02",
        "20:00",
        "20:40",
        "25",
        "40",
        "focus",
        "",
        "",
        "Writing",
        "0",
        "true",
      ]);
      const linked = rows.find(
        (row) => row[6] === "A Survey on Flip Distance",
      )!;
      assert.deepEqual(linked.slice(0, 5), [
        "2026-03-15",
        "09:00",
        "09:50",
        "25",
        "50",
      ]);
      assert.equal(linked[7], "Computational Geometry");
      assert.equal(linked[8], "Reading");
      assert.equal(linked[9], "3.1");
      const twoTags = rows.find(
        (row) => row[8] === `Reading${CSV_TAG_SEPARATOR}Review`,
      )!;
      assert.ok(twoTags, "two tags share one cell, separated");
      const endedEarly = rows.find((row) => row[1] === "08:00")!;
      assert.equal(endedEarly[4], "25.5");
      assert.equal(endedEarly[10], "false");
      assert.equal(endedEarly[3], "30", "planned stays as planned");
    });

    it("escapes commas, quotes and line breaks inside titles and tags", function () {
      const record = focus(10, at(2026, 2, 15, 16), {
        itemTitle: 'Flows, "Flow" & more',
        collectionName: "A\nB",
        tags: ["deep, work"],
      });
      const row = parseCsv(toCsv([record]))[1]!;
      assert.equal(row[6], 'Flows, "Flow" & more');
      assert.equal(row[7], "A\nB");
      assert.equal(row[8], "deep, work");
    });

    it("sorts oldest first and keeps the empty fields empty", function () {
      const text = toCsv([...MARCH].reverse());
      const rows = parseCsv(text);
      const starts = rows.slice(1).map((row) => `${row[0]} ${row[1]}`);
      assert.deepEqual(starts, [...starts].sort());
      // The unlinked, untagged, ended-early record: empty cells stay empty.
      assert.match(
        text,
        /2026-03-12,08:00,08:25,30,25\.5,focus,,,,0,false\r\n/,
      );
    });

    it("round-trips through IOUtils and names the file after the range", async function () {
      await IOUtils.makeDirectory(DIR, { ignoreExisting: true });
      const path = PathUtils.join(DIR, "export.csv");
      await writeCsvFile(path, MARCH);
      // Read the bytes: newer IOUtils.readUTF8 strips the BOM on read,
      // the file on disk still leads with it.
      const bytes = new Uint8Array(await IOUtils.read(path));
      assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
      assert.equal(text, toCsv(MARCH));
      assert.equal(text.charCodeAt(0), 0xfeff, "the BOM leads the file");
      assert.equal(
        csvFileName("month", NOW),
        "zotero-flow-month-2026-03-15.csv",
      );
      assert.equal(csvDate(NOW), "2026-03-15");
      await IOUtils.remove(path);
    });

    it("reconciles with the dashboard — Σ focus rows is the Month KPI", function () {
      const dashboard = computeDashboard(MARCH, {
        range: "month",
        now: NOW,
        dayStartHour: 0,
        goal: GOAL,
        colors: COLORS,
      });
      const rows = parseCsv(toCsv(MARCH)).slice(1);
      const focusRows = rows.filter((row) => row[5] === "focus");
      assert.equal(focusRows.length, 4);
      const total = focusRows.reduce((sum, row) => sum + Number(row[4]), 0);
      assert.equal(Math.round(total * 10) / 10, dashboard.focusMinutes);
      // And the whole log's CSV carries every record, breaks included.
      assert.equal(parseCsv(toCsv([...MARCH, ...OLDER])).length, 8);
    });
  });

  describe("the JSON backup", function () {
    const PREFS = {
      focusMinutes: 25,
      goalMode: "minutes",
      tagColors: '{"Reading":"#FF5A36"}',
      autopilot: false,
    } as const;

    it("round-trips losslessly on the same version", function () {
      const backup = createBackup([...MARCH, ...OLDER], PREFS, {
        now: () => NOW,
      });
      assert.equal(backup.format, BACKUP_FORMAT);
      assert.equal(backup.schemaVersion, BACKUP_SCHEMA_VERSION);
      assert.equal(backup.exportedAt, NOW.toISOString());
      const parsed = parseBackup(serializeBackup(backup));
      assert.deepEqual(parsed.sessions, backup.sessions);
      assert.deepEqual(parsed.preferences, PREFS);
      assert.equal(parsed.dropped, 0);
      assert.equal(
        parsed.sessions[0]!.startedAt,
        OLDER[1]!.startedAt,
        "oldest first",
      );
    });

    it("refuses what is not a backup this build can read", function () {
      const problemOf = (text: string): string => {
        try {
          parseBackup(text);
        } catch (error) {
          assert.instanceOf(error, BackupError);
          return (error as BackupError).problem;
        }
        return "accepted";
      };
      assert.equal(problemOf("not json"), "invalid-json");
      assert.equal(problemOf("[]"), "not-a-backup");
      assert.equal(
        problemOf(JSON.stringify({ format: "someone-elses-backup" })),
        "not-a-backup",
      );
      assert.equal(
        problemOf(
          JSON.stringify({
            format: BACKUP_FORMAT,
            schemaVersion: BACKUP_SCHEMA_VERSION + 1,
          }),
        ),
        "unsupported-version",
      );
      assert.equal(
        problemOf(
          JSON.stringify({ format: BACKUP_FORMAT, schemaVersion: "1" }),
        ),
        "invalid-shape",
      );
      assert.equal(
        problemOf(
          JSON.stringify({
            format: BACKUP_FORMAT,
            schemaVersion: 1,
            preferences: {},
            sessions: "nope",
          }),
        ),
        "invalid-shape",
      );
    });

    it("adopts older records through the store's reader and drops garbage", function () {
      const legacy = {
        // Pre-#13 shape: no id, no schemaVersion, no tags, no link fields.
        type: "focus",
        startedAt: at(2026, 2, 10, 9).toISOString(),
        endedAt: at(2026, 2, 10, 9, 25).toISOString(),
        plannedMinutes: 25,
        actualMinutes: 25,
        completed: true,
      };
      const parsed = parseBackup(
        JSON.stringify({
          format: BACKUP_FORMAT,
          schemaVersion: 1,
          exportedAt: NOW.toISOString(),
          preferences: { focusMinutes: 50, junk: null },
          sessions: [legacy, { type: "bogus" }, "text", null],
        }),
      );
      assert.equal(parsed.dropped, 3);
      assert.equal(parsed.sessions.length, 1);
      const adopted = parsed.sessions[0]!;
      assert.equal(adopted.schemaVersion, 1);
      assert.match(adopted.id, /^s_[0-9a-z]+_[0-9a-f]{4}$/);
      assert.deepEqual(adopted.tags, []);
      assert.equal(adopted.itemId, "");
      assert.deepEqual(parsed.preferences, { focusMinutes: 50 });
    });

    it("snapshots every registered pref and restores it live", function () {
      const snapshot = snapshotPrefs();
      for (const key of [
        "focusMinutes",
        "goalMode",
        "tagColors",
        "autopilot",
        "shortcutScroll",
        "scrollSpeeds",
      ]) {
        assert.property(snapshot, key);
      }
      assert.isBoolean(snapshot.autopilot);
      assert.isNumber(snapshot.focusMinutes);
      assert.isString(snapshot.tagColors);
      const original = getPref("focusMinutes");
      try {
        setPref("focusMinutes", 37);
        assert.equal(restorePrefs({ focusMinutes: 25, "bad key": 1 }), 1);
        assert.equal(getPref("focusMinutes"), 25);
      } finally {
        setPref("focusMinutes", original);
      }
    });
  });

  it("carries the To-Do decks and round-trips them (FR-17 / #86)", function () {
    let deck = createDeck({
      name: "PhD",
      columnNames: ["To do"],
      id: "deck_phd_0001",
      now: NOW.getTime(),
    })!;
    deck = addCard(
      deck,
      deck.columns[0]!.id,
      {
        title: "Chapter 3",
        tags: ["Reading"],
        description: "",
        dueOn: "2027-01-10",
        dueTime: "",
      },
      { id: "card_c3_0001", now: NOW.getTime() },
    )!;
    const backup = createBackup([], {}, { now: () => NOW, decks: [deck] });
    assert.deepEqual(backup.decks, [deck]);
    const parsed = parseBackup(serializeBackup(backup));
    assert.deepEqual(parsed.decks, [deck]);
    assert.equal(parsed.dropped, 0);
    // An envelope written before the decks restores with none.
    const legacy = JSON.parse(serializeBackup(backup)) as Record<
      string,
      unknown
    >;
    delete legacy.decks;
    legacy.schemaVersion = 1;
    assert.deepEqual(parseBackup(JSON.stringify(legacy)).decks, []);
    assert.throws(
      () => parseBackup(JSON.stringify({ ...legacy, decks: "no" })),
      /decks/,
    );
  });

  describe("restore", function () {
    before(async function () {
      await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
      await IOUtils.makeDirectory(DIR, { ignoreExisting: true });
    });

    after(async function () {
      await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
    });

    beforeEach(async function () {
      await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
      await IOUtils.makeDirectory(DIR, { ignoreExisting: true });
    });

    it("merge adds only what the log lacks, by id", async function () {
      const a = focus(20, at(2026, 2, 10, 9), { id: "a" });
      const b = focus(30, at(2026, 2, 11, 9), { id: "b" });
      await appendSession(a, DIR);
      await appendSession(b, DIR);
      const c = focus(40, at(2026, 1, 2, 9), { id: "c" });
      const backup = createBackup([b, a, c], {}, { now: () => NOW });
      const report = await restoreBackup(backup, "merge", { dir: DIR });
      assert.deepEqual(report, {
        mode: "merge",
        added: 1,
        skipped: 2,
        preferencesApplied: 0,
        previousLogDir: null,
        decksAdded: 0,
        decksSkipped: 0,
      });
      const ids = (await listAllSessions(DIR)).map((r) => r.id);
      assert.deepEqual(ids, ["c", "a", "b"]);
      assert.equal((await readMonthSessions("2026-02", DIR)).length, 1);
      assert.equal((await readMonthSessions("2026-03", DIR)).length, 2);
    });

    it("replace sets the log aside, writes the backup's months, applies the settings", async function () {
      const a = focus(20, at(2026, 2, 10, 9), { id: "a" });
      const x = focus(70, at(2026, 1, 2, 9), { id: "x" });
      await appendSession(a, DIR);
      await appendSession(x, DIR);
      const backup = createBackup(
        [
          focus(30, at(2026, 2, 12, 9), { id: "b" }),
          focus(45, at(2026, 0, 5, 9), { id: "c" }),
        ],
        { focusMinutes: 50 },
        { now: () => NOW },
      );
      const applied: unknown[] = [];
      const report = await restoreBackup(backup, "replace", {
        dir: DIR,
        now: () => NOW.getTime(),
        applyPreferences: (prefs) => {
          applied.push(prefs);
          return Object.keys(prefs).length;
        },
      });
      assert.equal(report.mode, "replace");
      assert.equal(report.added, 2);
      assert.equal(report.preferencesApplied, 1);
      assert.deepEqual(applied, [{ focusMinutes: 50 }]);
      const aside = PathUtils.join(
        DIR,
        `replaced-${NOW.toISOString().replace(/[:.]/g, "-")}`,
      );
      assert.equal(report.previousLogDir, aside);
      assert.deepEqual(
        (await listAllSessions(DIR)).map((r) => r.id),
        ["c", "b"],
      );
      assert.deepEqual(
        (await IOUtils.getChildren(aside)).map(PathUtils.filename).sort(),
        ["sessions-2026-02.jsonl", "sessions-2026-03.jsonl"],
      );
      assert.equal(
        await IOUtils.exists(PathUtils.join(DIR, "sessions-2026-02.jsonl")),
        false,
      );
      assert.equal((await readMonthSessions("2026-03", DIR)).length, 1);
      assert.equal((await readMonthSessions("2026-01", DIR))[0]!.id, "c");
    });

    it("replace onto an empty log leaves no aside folder", async function () {
      const backup = createBackup(
        [focus(30, at(2026, 2, 12, 9), { id: "b" })],
        {},
        { now: () => NOW },
      );
      const report = await restoreBackup(backup, "replace", { dir: DIR });
      assert.isNull(report.previousLogDir);
      assert.deepEqual(
        (await IOUtils.getChildren(DIR))
          .map(PathUtils.filename)
          .filter((name) => name.startsWith("replaced-")),
        [],
      );
      assert.equal((await listAllSessions(DIR)).length, 1);
    });

    it("merge adds the decks the folder lacks, by id (FR-17 / #86)", async function () {
      const here = createDeck({
        name: "Here",
        id: "deck_here_0001",
        now: NOW.getTime(),
      })!;
      const away = createDeck({
        name: "Away",
        id: "deck_away_0002",
        now: NOW.getTime(),
      })!;
      await writeDeckFileForTest(here);
      const backup = createBackup(
        [],
        {},
        { now: () => NOW, decks: [here, away] },
      );
      const report = await restoreBackup(backup, "merge", { dir: DIR });
      assert.equal(report.decksAdded, 1);
      assert.equal(report.decksSkipped, 1);
      assert.deepEqual((await readAllDecks(DIR)).map((d) => d.name).sort(), [
        "Away",
        "Here",
      ]);
    });

    it("replace sets the decks aside beside the log for a schema-2 envelope, and leaves them for a schema-1 one", async function () {
      const here = createDeck({
        name: "Here",
        id: "deck_here_0001",
        now: NOW.getTime(),
      })!;
      await writeDeckFileForTest(here);
      const away = createDeck({
        name: "Away",
        id: "deck_away_0002",
        now: NOW.getTime(),
      })!;
      const backup = createBackup([], {}, { now: () => NOW, decks: [away] });
      const report = await restoreBackup(backup, "replace", {
        dir: DIR,
        now: () => NOW.getTime(),
      });
      assert.equal(report.decksAdded, 1);
      const aside = PathUtils.join(
        DIR,
        `replaced-${NOW.toISOString().replace(/[:.]/g, "-")}`,
      );
      assert.equal(
        await IOUtils.exists(PathUtils.join(aside, "decks", `${here.id}.json`)),
        true,
        "the previous decks moved aside, never deleted",
      );
      assert.deepEqual(
        (await readAllDecks(DIR)).map((d) => d.name),
        ["Away"],
      );

      const legacy = JSON.parse(serializeBackup(backup)) as Record<
        string,
        unknown
      >;
      legacy.schemaVersion = 1;
      const untouched = await restoreBackup(
        parseBackup(JSON.stringify(legacy)),
        "replace",
        { dir: DIR, now: () => NOW.getTime() },
      );
      assert.equal(untouched.decksAdded, 0);
      assert.deepEqual(
        (await readAllDecks(DIR)).map((d) => d.name),
        ["Away"],
        "left as they were",
      );
    });

    it("runs behind the engine's write tail through the service", async function () {
      const service = new SessionService({ dir: DIR });
      await service.addSession(focus(20, at(2026, 2, 10, 9), { id: "a" }));
      const backup = createBackup(
        [
          focus(20, at(2026, 2, 10, 9), { id: "a" }),
          focus(35, at(2026, 2, 11, 9), { id: "b" }),
        ],
        {},
        { now: () => NOW },
      );
      const report = await service.restore(backup, "merge");
      assert.equal(report.added, 1);
      assert.equal(report.skipped, 1);
      assert.equal((await service.listAll()).length, 2);
      assert.equal(sessionDataDir(DIR), DIR);
      service.dispose();
    });
  });
});

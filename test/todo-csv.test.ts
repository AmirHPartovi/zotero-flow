import "./globals";
import { assert } from "chai";
import {
  COLLECTION_DECK_COLUMN,
  DECK_CSV_COLUMNS,
  deckToCsv,
  decksToCsv,
  exportTodoCsv,
  fileSafeName,
  parseCsvText,
  parseTodoCsv,
  readTodoCsv,
  todoCsvFileName,
} from "../src/todo/csv";
import type { FileDialogHost } from "../src/ui/file-dialogs";
import { CSV_BOM, CSV_TAG_SEPARATOR } from "../src/stats/export";
import {
  addCard,
  archiveCard,
  createDeck,
  deckFromRows,
  type CardFields,
  type Deck,
} from "../src/todo/model";

/**
 * The To-Do CSV shapes (FR-17 / #91): the deck file and the collection
 * file on the session CSV's conventions (BOM, RFC 4180, CRLF, local
 * calendar values), the reader that adopts them back, the round trips,
 * and the file hand-off through a scripted dialog host.
 */

const NOW = Date.UTC(2026, 11, 30, 9, 0, 0);
const DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-test-todo-csv");

function fields(title: string, extra: Partial<CardFields> = {}): CardFields {
  return { title, tags: [], description: "", dueOn: "", dueTime: "", ...extra };
}

/** A deck with one card per column and one archived card. */
function sample(name = "PhD"): Deck {
  let deck = createDeck({ name, columnNames: ["To do", "Doing"], now: NOW })!;
  const [todo, doing] = deck.columns as [
    Deck["columns"][0],
    Deck["columns"][1],
  ];
  deck = addCard(
    deck,
    todo.id,
    fields("Chapter 3", { tags: ["Reading", "Review"] }),
    { id: "card_c3_0001", now: NOW },
  )!;
  deck = addCard(
    deck,
    todo.id,
    fields('Notes, "quoted"', { description: "line one\nline two" }),
    {
      id: "card_nt_0002",
      now: NOW,
    },
  )!;
  deck = addCard(
    deck,
    doing.id,
    fields("Draft", { dueOn: "2027-01-10", dueTime: "09:00" }),
    {
      id: "card_dr_0003",
      now: NOW,
    },
  )!;
  return archiveCard(deck, "card_nt_0002", NOW)!;
}

const lines = (csv: string): string[] =>
  csv.slice(1).split("\r\n").filter(Boolean);

describe("to-do CSV (FR-17 / #91)", function () {
  describe("the deck file", function () {
    it("leads with the BOM and the documented header", function () {
      const csv = deckToCsv(sample());
      assert.isTrue(csv.startsWith(CSV_BOM));
      assert.equal(lines(csv)[0], DECK_CSV_COLUMNS.join(","));
      assert.isTrue(csv.endsWith("\r\n"));
    });

    it("writes the board in order — the columns' cards, then the archived", function () {
      const rows = parseCsvText(deckToCsv(sample()))!.rows;
      assert.deepEqual(
        rows.map((row) => [row[0], row[1], row[6]]),
        [
          ["To do", "Chapter 3", "false"],
          ["Doing", "Draft", "false"],
          ["To do", 'Notes, "quoted"', "true"],
        ],
      );
    });

    it("quotes only what RFC 4180 requires and joins tags with the separator", function () {
      const csv = deckToCsv(sample());
      assert.include(csv, `"Notes, ""quoted"""`);
      assert.include(csv, `"line one\nline two"`);
      // Chapter 3: two tags in one cell, no deadline, not archived.
      assert.include(
        csv,
        `To do,Chapter 3,Reading${CSV_TAG_SEPARATOR}Review,,,,false`,
      );
      // Draft: a deadline as typed, an empty description.
      assert.include(csv, "Doing,Draft,,2027-01-10,09:00,,false");
    });
  });

  describe("the collection file", function () {
    it("adds the leading deck column and writes every deck after the other", function () {
      const csv = decksToCsv([sample("PhD"), sample("Thesis")]);
      assert.equal(
        lines(csv)[0],
        [COLLECTION_DECK_COLUMN, ...DECK_CSV_COLUMNS].join(","),
      );
      const rows = parseCsvText(csv)!.rows;
      assert.deepEqual(
        rows.map((row) => row[0]),
        ["PhD", "PhD", "PhD", "Thesis", "Thesis", "Thesis"],
      );
    });
  });

  describe("the reader", function () {
    it("parses RFC 4180 — a BOM, CRLF or LF, quotes, commas and line breaks inside fields", function () {
      const parsed = parseCsvText(
        `${CSV_BOM}a,b\r\n"x, y","he said ""hi"""\n"two\nlines",z\n`,
      );
      assert.deepEqual(parsed!.header, ["a", "b"]);
      assert.deepEqual(parsed!.rows, [
        ["x, y", 'he said "hi"'],
        ["two\nlines", "z"],
      ]);
      assert.isNull(parseCsvText(""));
      assert.isNull(parseCsvText(`${CSV_BOM}\n`));
    });

    it("names the shape from the header and refuses what is not a To-Do CSV", function () {
      assert.equal(parseTodoCsv(deckToCsv(sample()))!.kind, "deck");
      assert.equal(parseTodoCsv(decksToCsv([sample()]))!.kind, "collection");
      assert.isNull(parseTodoCsv("title,column\n"));
      assert.isNull(parseTodoCsv("column,title\n"));
    });

    it("adopts every valid row and counts the skipped ones", function () {
      const csv = [
        DECK_CSV_COLUMNS.join(","),
        'To do,Chapter 3,Reading,,,"a, b",false',
        "Doing,,,,,,",
        "To do,Bad date,,,2027-02-30,,false",
        "Someday,,Writing,,,,false",
        "Done,Done thing,,,,,TRUE",
      ].join("\r\n");
      const parsed = parseTodoCsv(csv, "Fallback")!;
      assert.equal(parsed.skipped, 3, "no title, impossible date, blank title");
      assert.deepEqual(
        parsed.groups[0]!.rows.map((row) => [
          row.column,
          row.fields.title,
          row.archived,
        ]),
        [
          ["To do", "Chapter 3", false],
          ["Done", "Done thing", true],
        ],
      );
    });

    it("groups a collection file by deck and keeps the file's order", function () {
      const parsed = parseTodoCsv(
        decksToCsv([sample("Thesis"), sample("PhD")]),
      )!;
      assert.deepEqual(
        parsed.groups.map((g) => [g.name, g.rows.length]),
        [
          ["Thesis", 3],
          ["PhD", 3],
        ],
      );
    });
  });

  describe("round trips", function () {
    it("deck → file → new deck: every card returns with its column, tags, deadline and flag", function () {
      const original = sample();
      const parsed = parseTodoCsv(deckToCsv(original), "PhD")!;
      const rebuilt = deckFromRows({
        name: "PhD",
        rows: parsed.groups[0]!.rows,
        inboxName: "Inbox",
        now: NOW,
      })!;
      const shape = (deck: Deck) => [
        ...deck.columns.map((c) => [
          c.name,
          ...c.cardIds.map((id) => deck.cards[id]!.title),
        ]),
        ...Object.values(deck.cards)
          .filter((c) => c.archived)
          .map((c) => [c.title, c.archivedColumnId ? "kept" : ""]),
      ];
      assert.deepEqual(shape(rebuilt), shape(original));
      const draft = Object.values(rebuilt.cards).find(
        (c) => c.title === "Draft",
      )!;
      assert.equal(draft.dueOn, "2027-01-10");
      assert.equal(draft.dueTime, "09:00");
      const chapter = Object.values(rebuilt.cards).find(
        (c) => c.title === "Chapter 3",
      )!;
      assert.deepEqual(chapter.tags, ["Reading", "Review"]);
      const notes = Object.values(rebuilt.cards).find(
        (c) => c.title === 'Notes, "quoted"',
      )!;
      assert.equal(notes.description, "line one\nline two");
      assert.isTrue(notes.archived);
    });

    it("a collection file round-trips across several decks", function () {
      const parsed = parseTodoCsv(decksToCsv([sample("A"), sample("B")]))!;
      assert.deepEqual(
        parsed.groups.map((g) => g.name),
        ["A", "B"],
      );
      for (const group of parsed.groups) {
        assert.lengthOf(group.rows, 3);
      }
    });

    it("writes through a save dialog with the BOM bytes and reads back through an open dialog", async function () {
      await IOUtils.makeDirectory(DIR, { ignoreExisting: true });
      const path = PathUtils.join(DIR, "export.csv");
      const host: FileDialogHost = {
        save: async () => path,
        open: async () => path,
      };
      const written = await exportTodoCsv(deckToCsv(sample()), host, {
        title: "Export",
        defaultName: todoCsvFileName("PhD"),
      });
      assert.equal(written, path);
      const bytes = new Uint8Array(await IOUtils.read(path));
      assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
      const read = await readTodoCsv(host);
      assert.isTrue(read.ok);
      assert.equal(
        parseTodoCsv(read.ok ? read.text : "")!.groups[0]!.rows.length,
        3,
      );
      const cancelled = await readTodoCsv({
        save: async () => null,
        open: async () => null,
      });
      assert.deepEqual(cancelled, { ok: false, problem: "cancelled" });
      const missing = await readTodoCsv({
        save: async () => null,
        open: async () => PathUtils.join(DIR, "nope.csv"),
      });
      assert.deepEqual(missing, { ok: false, problem: "unreadable" });
    });
  });

  describe("file names", function () {
    it("makes a deck name file-safe and names the collection file", function () {
      assert.equal(fileSafeName("Chapter 3: Draft?"), "Chapter 3_ Draft_");
      assert.equal(fileSafeName("  "), "deck");
      assert.equal(todoCsvFileName("PhD"), "zotero-flow-todo-PhD.csv");
      assert.equal(todoCsvFileName(), "zotero-flow-todo-all-decks.csv");
    });
  });
});

import "./globals";
import { assert } from "chai";
import {
  DECK_SCHEMA_VERSION,
  addCard,
  addColumn,
  appendRowsToDeck,
  archiveCard,
  cleanTitle,
  columnOfCard,
  createDeck,
  createId,
  deckFromRows,
  deleteCard,
  deleteColumn,
  isValidDueOn,
  isValidDueTime,
  moveCard,
  moveColumn,
  normalizeCardFields,
  normalizeDeck,
  renameColumn,
  renameDeck,
  restoreCard,
  summarizeDeck,
  uniqueName,
  updateCard,
  type CardFields,
  type Deck,
} from "../src/todo/model";

/**
 * The To-Do decks' pure board model (FR-17 / #86): every rule of the
 * board — the required title, the calendar-date deadline, the moves,
 * the honest deletion — on scratch decks.
 */

const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);

function board(names = ["To do", "Doing", "Done"]): Deck {
  const deck = createDeck({ name: "PhD", columnNames: names, now: NOW });
  assert.isNotNull(deck);
  return deck!;
}

function card(title: string, extra: Partial<CardFields> = {}): CardFields {
  return {
    title,
    tags: [],
    description: "",
    dueOn: "",
    dueTime: "",
    ...extra,
  };
}

/** Add a card through the model and return the deck plus the new card's id. */
function withCard(
  deck: Deck,
  columnId: string,
  fields: Partial<CardFields>,
): { deck: Deck; cardId: string } {
  const before = new Set(Object.keys(deck.cards));
  const next = addCard(deck, columnId, fields, { now: NOW });
  assert.isNotNull(next);
  const cardId = Object.keys(next!.cards).find((id) => !before.has(id))!;
  return { deck: next!, cardId };
}

describe("to-do model (FR-17 / #86)", function () {
  describe("validation", function () {
    it("trims titles and refuses all-whitespace ones", function () {
      assert.equal(cleanTitle("  Chapter 3 "), "Chapter 3");
      assert.isNull(cleanTitle("   "));
      assert.isNull(cleanTitle(""));
    });

    it("accepts real calendar dates and 24-hour times only", function () {
      assert.isTrue(isValidDueOn("2027-01-10"));
      assert.isFalse(isValidDueOn("2027-02-30"));
      assert.isFalse(isValidDueOn("2027-1-10"));
      assert.isFalse(isValidDueOn(""));
      assert.isTrue(isValidDueTime("09:00"));
      assert.isTrue(isValidDueTime("23:59"));
      assert.isFalse(isValidDueTime("24:00"));
      assert.isFalse(isValidDueTime("9:00"));
    });

    it("normalizes the form's fields: title required, tags de-duplicated, deadline optional", function () {
      assert.isNull(normalizeCardFields({ title: "  " }));
      const fields = normalizeCardFields({
        title: " Read ",
        tags: ["Reading", " reading ", "", "Writing"],
        description: "notes",
        dueOn: "2027-01-10",
        dueTime: "08:30",
      });
      assert.deepEqual(fields, {
        title: "Read",
        tags: ["Reading", "Writing"],
        description: "notes",
        dueOn: "2027-01-10",
        dueTime: "08:30",
      });
      assert.isNull(
        normalizeCardFields({ title: "x", dueOn: "2027-02-30" }),
        "an impossible date is refused",
      );
      // A time without a date carries nothing.
      assert.equal(
        normalizeCardFields({ title: "x", dueTime: "08:30" })!.dueTime,
        "",
      );
    });

    it("keeps a date-only deadline as typed — the #74 case", function () {
      const fields = normalizeCardFields({
        title: "x",
        dueOn: "2027-01-10",
      })!;
      assert.equal(fields.dueOn, "2027-01-10");
      assert.equal(fields.dueTime, "");
    });

    it("names a deck clear of the existing ones", function () {
      assert.equal(uniqueName(["Reading", "Writing"], "Review"), "Review");
      assert.equal(uniqueName(["Reading"], "reading"), "reading (2)");
      assert.equal(
        uniqueName(["Reading", "Reading (2)"], "Reading"),
        "Reading (3)",
      );
    });
  });

  describe("decks & columns", function () {
    it("creates a deck with the default columns and a stamp", function () {
      const deck = board();
      assert.equal(deck.schemaVersion, DECK_SCHEMA_VERSION);
      assert.equal(deck.name, "PhD");
      assert.deepEqual(
        deck.columns.map((c) => c.name),
        ["To do", "Doing", "Done"],
      );
      assert.equal(deck.createdAt, new Date(NOW).toISOString());
      assert.equal(deck.updatedAt, deck.createdAt);
      assert.deepEqual(deck.cards, {});
      assert.isNull(createDeck({ name: "  ", now: NOW }));
    });

    it("renames without touching anything else", function () {
      const deck = board();
      const next = renameDeck(deck, "  Thesis ", NOW + 1)!;
      assert.equal(next.name, "Thesis");
      assert.equal(next.updatedAt, new Date(NOW + 1).toISOString());
      assert.equal(deck.name, "PhD", "the input is never mutated");
      assert.isNull(renameDeck(deck, "  ", NOW));
    });

    it("adds a column at the end and refuses a blank name", function () {
      const deck = board(["A"]);
      const next = addColumn(deck, " B ", { now: NOW })!;
      assert.deepEqual(
        next.columns.map((c) => c.name),
        ["A", "B"],
      );
      assert.isNull(addColumn(deck, " ", { now: NOW }));
      assert.lengthOf(deck.columns, 1);
    });

    it("renames and moves a column, clamping the index", function () {
      const deck = board(["A", "B", "C"]);
      const [a, b] = deck.columns;
      assert.equal(
        renameColumn(deck, a!.id, " Alpha ", NOW)!.columns[0]!.name,
        "Alpha",
      );
      const moved = moveColumn(deck, a!.id, 99, NOW)!;
      assert.deepEqual(
        moved.columns.map((c) => c.name),
        ["B", "C", "A"],
      );
      assert.deepEqual(
        moveColumn(deck, b!.id, 0, NOW)!.columns.map((c) => c.name),
        ["B", "A", "C"],
      );
      assert.isNull(moveColumn(deck, b!.id, 1, NOW), "already there");
      assert.isNull(moveColumn(deck, "col_nope_0000", 0, NOW));
    });

    it("deleting a column archives its cards and remembers where they were", function () {
      let deck = board(["A", "B"]);
      const a = deck.columns[0]!.id;
      const first = withCard(deck, a, card("one"));
      const second = withCard(first.deck, a, card("two"));
      deck = second.deck;
      const next = deleteColumn(deck, a, NOW + 5)!;
      assert.deepEqual(
        next.columns.map((c) => c.name),
        ["B"],
      );
      assert.isTrue(next.cards[first.cardId]!.archived);
      assert.equal(next.cards[first.cardId]!.archivedColumnId, a);
      assert.isTrue(next.cards[second.cardId]!.archived);
      // Restore falls back to the deck's first column when its own is gone.
      const restored = restoreCard(next, first.cardId, undefined, NOW + 6)!;
      assert.isFalse(restored.cards[first.cardId]!.archived);
      assert.deepEqual(restored.columns[0]!.cardIds, [first.cardId]);
    });

    it("summarizes a deck for the decks page", function () {
      let deck = board(["A", "B"]);
      const a = deck.columns[0]!.id;
      deck = withCard(deck, a, card("one")).deck;
      const archived = withCard(deck, a, card("old")).deck;
      const summary = summarizeDeck(
        archiveCard(archived, Object.keys(archived.cards).at(-1)!, NOW)!,
      );
      assert.equal(summary.cardCount, 1);
      assert.equal(summary.columnCount, 2);
    });
  });

  describe("cards", function () {
    it("adds a card at the bottom of its column", function () {
      const deck = board(["A", "B"]);
      const a = deck.columns[0]!.id;
      const one = withCard(deck, a, card("one"));
      const two = withCard(one.deck, a, card("two", { tags: ["Reading"] }));
      assert.deepEqual(two.deck.columns[0]!.cardIds, [one.cardId, two.cardId]);
      assert.equal(two.deck.cards[two.cardId]!.tags[0], "Reading");
      assert.isNull(
        addCard(two.deck, "col_nope_0000", card("x"), { now: NOW }),
      );
      assert.isNull(addCard(two.deck, a, { title: " " }, { now: NOW }));
    });

    it("edits a card's fields in place of the old ones", function () {
      const deck = board(["A"]);
      const { deck: before, cardId } = withCard(
        deck,
        deck.columns[0]!.id,
        card("one"),
      );
      const next = updateCard(
        before,
        cardId,
        card(" uno ", { description: "d" }),
        NOW + 1,
      )!;
      assert.equal(next.cards[cardId]!.title, "uno");
      assert.equal(next.cards[cardId]!.description, "d");
      assert.equal(
        next.cards[cardId]!.updatedAt,
        new Date(NOW + 1).toISOString(),
      );
      assert.equal(before.cards[cardId]!.title, "one");
      assert.isNull(updateCard(before, "card_nope_0000", card("x"), NOW));
    });

    it("moves a card within and across columns to the requested slot", function () {
      const deck = board(["A", "B"]);
      const [a, b] = deck.columns as [Deck["columns"][0], Deck["columns"][1]];
      const one = withCard(deck, a.id, card("one"));
      const two = withCard(one.deck, a.id, card("two"));
      const three = withCard(two.deck, a.id, card("three"));
      let next = three.deck;
      // Within: "three" to the top.
      next = moveCard(next, three.cardId, a.id, 0, NOW)!;
      assert.deepEqual(next.columns[0]!.cardIds, [
        three.cardId,
        one.cardId,
        two.cardId,
      ]);
      // Across: "one" into B at the end.
      next = moveCard(next, one.cardId, b.id, 99, NOW)!;
      assert.deepEqual(next.columns[0]!.cardIds, [three.cardId, two.cardId]);
      assert.deepEqual(next.columns[1]!.cardIds, [one.cardId]);
      assert.equal(columnOfCard(next, one.cardId)!.id, b.id);
      // Into the same column at "the end" is a valid slot too.
      next = moveCard(next, three.cardId, a.id, Number.MAX_SAFE_INTEGER, NOW)!;
      assert.deepEqual(next.columns[0]!.cardIds, [two.cardId, three.cardId]);
      assert.isNull(moveCard(next, "card_nope_0000", a.id, 0, NOW));
      assert.isNull(moveCard(next, one.cardId, "col_nope_0000", 0, NOW));
    });

    it("archives and restores a card to the column it left", function () {
      let deck = board(["A", "B"]);
      const [a, b] = deck.columns as [Deck["columns"][0], Deck["columns"][1]];
      const one = withCard(deck, b.id, card("one"));
      deck = archiveCard(one.deck, one.cardId, NOW + 1)!;
      assert.lengthOf(deck.columns[1]!.cardIds, 0);
      assert.isTrue(deck.cards[one.cardId]!.archived);
      assert.equal(deck.cards[one.cardId]!.archivedColumnId, b.id);
      assert.isNull(archiveCard(deck, one.cardId, NOW), "already archived");
      const restored = restoreCard(deck, one.cardId, undefined, NOW + 2)!;
      assert.isFalse(restored.cards[one.cardId]!.archived);
      assert.deepEqual(restored.columns[1]!.cardIds, [one.cardId]);
      // Explicit target column wins.
      const again = restoreCard(
        archiveCard(restored, one.cardId, NOW)!,
        one.cardId,
        a.id,
        NOW,
      )!;
      assert.deepEqual(again.columns[0]!.cardIds, [one.cardId]);
    });

    it("cannot restore into a deck without columns", function () {
      const deck = board(["A"]);
      const one = withCard(deck, deck.columns[0]!.id, card("one"));
      const archived = archiveCard(one.deck, one.cardId, NOW)!;
      const emptied = deleteColumn(archived, deck.columns[0]!.id, NOW)!;
      assert.isNull(restoreCard(emptied, one.cardId, undefined, NOW));
    });

    it("deletes a card for good, from its column or the archive", function () {
      const deck = board(["A"]);
      const a = deck.columns[0]!.id;
      const one = withCard(deck, a, card("one"));
      const gone = deleteCard(one.deck, one.cardId, NOW)!;
      assert.deepEqual(gone.columns[0]!.cardIds, []);
      assert.deepEqual(gone.cards, {});
      const archived = archiveCard(one.deck, one.cardId, NOW)!;
      assert.deepEqual(deleteCard(archived, one.cardId, NOW)!.cards, {});
      assert.isNull(deleteCard(one.deck, "card_nope_0000", NOW));
    });
  });

  describe("imported rows & adoption", function () {
    it("builds a deck from rows: columns in first-use order, cards in row order", function () {
      const deck = deckFromRows({
        name: "Imported",
        inboxName: "Inbox",
        now: NOW,
        rows: [
          { column: "Doing", fields: card("b"), archived: false },
          { column: "To do", fields: card("a"), archived: false },
          {
            column: "Doing",
            fields: card("c", { tags: ["Review"] }),
            archived: false,
          },
          { column: "", fields: card("d"), archived: false },
          { column: "To do", fields: card("old"), archived: true },
        ],
      })!;
      assert.deepEqual(
        deck.columns.map((c) => c.name),
        ["Doing", "To do", "Inbox"],
      );
      assert.deepEqual(
        deck.columns.map((c) => c.cardIds.map((id) => deck.cards[id]!.title)),
        [["b", "c"], ["a"], ["d"]],
      );
      const old = Object.values(deck.cards).find((c) => c.title === "old")!;
      assert.isTrue(old.archived);
      assert.isNull(
        deckFromRows({ name: " ", rows: [], inboxName: "Inbox", now: NOW }),
      );
    });

    it("appends rows to a deck, matching columns by name and creating the ones it lacks", function () {
      const deck = board(["To do"]);
      const next = appendRowsToDeck(
        deck,
        [
          // A column is matched case-insensitively — "to DO" is "To do".
          { column: "to DO", fields: card("x"), archived: false },
          { column: "Done", fields: card("y"), archived: false },
        ],
        "Inbox",
        NOW,
      );
      assert.deepEqual(
        next.columns.map((c) => c.name),
        ["To do", "Done"],
      );
      assert.deepEqual(
        next.columns[0]!.cardIds.map((id) => next.cards[id]!.title),
        ["x"],
      );
      assert.deepEqual(
        next.columns[1]!.cardIds.map((id) => next.cards[id]!.title),
        ["y"],
      );
    });

    it("adopts a stored deck and repairs what drifted", function () {
      const deck = board(["A"]);
      const { deck: stored, cardId } = withCard(
        deck,
        deck.columns[0]!.id,
        card("one"),
      );
      const roundTripped = normalizeDeck(JSON.parse(JSON.stringify(stored)))!;
      assert.deepEqual(roundTripped, stored);
      // A column naming a missing card, a card no column holds, a
      // future schema.
      const drifted = normalizeDeck({
        id: stored.id,
        schemaVersion: 1,
        name: "Drifted",
        createdAt: stored.createdAt,
        updatedAt: stored.updatedAt,
        columns: [
          {
            id: stored.columns[0]!.id,
            name: "A",
            cardIds: [cardId, "card_gone_0000"],
          },
        ],
        cards: {
          [cardId]: stored.cards[cardId],
          card_loose_0000: {
            ...card("loose"),
            id: "card_loose_0000",
            archived: false,
          },
        },
      })!;
      assert.deepEqual(drifted.columns[0]!.cardIds, [cardId]);
      assert.isTrue(
        drifted.cards.card_loose_0000!.archived,
        "kept, off the board",
      );
      assert.isNull(normalizeDeck({ ...stored, schemaVersion: 99 }));
      assert.isNull(normalizeDeck({ columns: [] }));
      assert.isNull(normalizeDeck(null));
    });

    it("gives ids in the session id's shape", function () {
      assert.match(createId("deck", NOW), /^deck_[a-z0-9]+_[a-f0-9]{4}$/);
    });
  });
});

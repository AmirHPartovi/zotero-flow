import "./globals";
import { assert } from "chai";
import {
  DeckStore,
  deckStore,
  decksDir,
  deleteDeckFile,
  migrateDecks,
  readAllDecks,
  readDeckFile,
  serializeDeck,
  type DeckEvent,
} from "../src/todo/deck-store";
import { createDeck, type CardFields } from "../src/todo/model";
import { getString } from "../src/utils/locale";

/**
 * The deck store (FR-17 / #86) on a throwaway data directory: the file
 * round trip, the serialized write tail, the quarantine, the migration
 * pass, the change notification and the import — inside the live
 * Zotero, where `IOUtils` exists.
 */

const DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-test-todo");
const NOW = Date.UTC(2026, 11, 30, 9, 0, 0);

function fields(title: string): CardFields {
  return { title, tags: ["Reading"], description: "", dueOn: "", dueTime: "" };
}

describe("deck store (FR-17 / #86)", function () {
  let store: DeckStore;
  const events: DeckEvent[] = [];

  before(async function () {
    await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
    await IOUtils.makeDirectory(DIR, { ignoreExisting: true });
  });

  after(async function () {
    await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
  });

  beforeEach(async function () {
    await IOUtils.remove(decksDir(DIR), {
      ignoreAbsent: true,
      recursive: true,
    });
    events.length = 0;
    store = new DeckStore({ dir: DIR, now: () => NOW });
    store.subscribe((event) => events.push(event));
  });

  it("creates a deck with the default columns and reads it back", async function () {
    const deck = await store.create("  PhD reading ");
    assert.isNotNull(deck);
    assert.equal(deck!.name, "PhD reading");
    assert.deepEqual(
      deck!.columns.map((c) => c.name),
      [
        getString("todo-default-column-todo"),
        getString("todo-default-column-doing"),
        getString("todo-default-column-done"),
      ],
    );
    assert.equal(
      await IOUtils.exists(PathUtils.join(decksDir(DIR), `${deck!.id}.json`)),
      true,
    );
    const read = await store.read(deck!.id);
    assert.deepEqual(read, deck);
    assert.isNull(await store.create("   "), "a blank name creates nothing");
  });

  it("lists the decks newest first", async function () {
    const older = await new DeckStore({
      dir: DIR,
      now: () => NOW - 1000,
    }).create("Older");
    const newer = await store.create("Newer");
    assert.deepEqual(
      (await readAllDecks(DIR)).map((d) => d.id),
      [newer!.id, older!.id],
    );
  });

  it("runs every mutation as a read-modify-write behind one tail", async function () {
    const deck = (await store.create("PhD"))!;
    const columnId = deck.columns[0]!.id;
    // Two concurrent mutations both land — the tail serializes them.
    await Promise.all([
      store.addCard(deck.id, columnId, fields("one")),
      store.addCard(deck.id, columnId, fields("two")),
      store.addColumn(deck.id, "Later"),
    ]);
    const after = await store.read(deck.id);
    assert.deepEqual(
      after!.columns[0]!.cardIds.map((id) => after!.cards[id]!.title).sort(),
      ["one", "two"],
    );
    assert.equal(after!.columns.at(-1)!.name, "Later");
    assert.equal(after!.updatedAt, new Date(NOW).toISOString());
    assert.deepEqual(
      events.map((e) => e.type),
      ["create", "update", "update", "update"],
    );
  });

  it("leaves the file untouched when a mutation is refused", async function () {
    const deck = (await store.create("PhD"))!;
    const before = await store.read(deck.id);
    assert.isNull(await store.renameDeck(deck.id, "  "), "blank name");
    assert.isNull(await store.addColumn("deck_nope_0000", "X"), "unknown deck");
    assert.isNull(await store.addCard(deck.id, "col_nope_0000", fields("x")));
    assert.isNull(
      await store.addCard(deck.id, deck.columns[0]!.id, { title: "" }),
    );
    assert.deepEqual(await store.read(deck.id), before);
    assert.lengthOf(events, 1);
  });

  it("deletes a deck for good and says so once", async function () {
    const deck = (await store.create("PhD"))!;
    assert.isTrue(await store.remove(deck.id));
    assert.isFalse(await store.remove(deck.id));
    assert.isNull(await store.read(deck.id));
    assert.deepEqual(
      events.map((e) => e.type),
      ["create", "delete"],
    );
  });

  it("quarantines a damaged deck file instead of deleting it", async function () {
    const deck = (await store.create("PhD"))!;
    const path = PathUtils.join(decksDir(DIR), `${deck.id}.json`);
    await IOUtils.writeUTF8(path, "{not json", { mode: "overwrite" });
    assert.isNull(await store.read(deck.id));
    const names = (await IOUtils.getChildren(decksDir(DIR))).map(
      PathUtils.filename,
    );
    assert.lengthOf(names, 1);
    assert.match(names[0]!, new RegExp(`^${deck.id}\\.json\\.corrupt-\\d+$`));
    assert.lengthOf(await store.list(), 0);
  });

  it("leaves a deck from a newer schema exactly as it is", async function () {
    const deck = (await store.create("PhD"))!;
    const path = PathUtils.join(decksDir(DIR), `${deck.id}.json`);
    const text = JSON.stringify({ ...deck, schemaVersion: 99 });
    await IOUtils.writeUTF8(path, text, { mode: "overwrite" });
    assert.isNull(await readDeckFile(deck.id, DIR));
    assert.equal(await IOUtils.readUTF8(path), text);
    assert.lengthOf(
      await IOUtils.getChildren(decksDir(DIR)),
      1,
      "not quarantined",
    );
  });

  it("rewrites only what the migration pass finds non-canonical", async function () {
    const canonical = (await store.create("Canonical"))!;
    const legacy = createDeck({
      name: "Legacy",
      columnNames: ["A"],
      id: "deck_legacy_0001",
      now: NOW,
    })!;
    await IOUtils.writeUTF8(
      PathUtils.join(decksDir(DIR), `${legacy.id}.json`),
      JSON.stringify(legacy, null, 2),
      { mode: "overwrite" },
    );
    const report = await migrateDecks(DIR);
    assert.deepEqual(report, { scannedFiles: 2, rewrittenFiles: 1 });
    assert.equal(
      await IOUtils.readUTF8(
        PathUtils.join(decksDir(DIR), `${legacy.id}.json`),
      ),
      serializeDeck(legacy),
    );
    const again = await migrateDecks(DIR);
    assert.equal(again.rewrittenFiles, 0, "idempotent");
    assert.isNotNull(await readDeckFile(canonical.id, DIR));
  });

  it("imports rows into a deck and new decks beside the existing ones", async function () {
    const deck = (await store.create("PhD"))!;
    await store.importRows(
      deck.id,
      [
        { column: "To do", fields: fields("a"), archived: false },
        { column: "Someday", fields: fields("b"), archived: false },
        { column: "To do", fields: fields("old"), archived: true },
      ],
      "Inbox",
    );
    const after = await store.read(deck.id);
    assert.equal(after!.columns.at(-1)!.name, "Someday");
    assert.equal(
      Object.values(after!.cards).filter((c) => c.archived).length,
      1,
    );
    assert.equal(
      after!.columns[0]!.cardIds.map((id) => after!.cards[id]!.title).join(),
      "a",
    );

    const imported = await store.importDecks(
      [
        {
          name: "PhD",
          rows: [{ column: "To do", fields: fields("x"), archived: false }],
        },
        { name: "Thesis", rows: [] },
      ],
      "Inbox",
    );
    assert.deepEqual(
      imported.map((d) => d.name),
      ["PhD (2)", "Thesis"],
    );
    assert.equal((await store.list()).length, 3);
    assert.deepEqual(await store.read(imported[0]!.id), imported[0]);
  });

  it("exposes the production singleton and a restore announcement", async function () {
    assert.instanceOf(deckStore, DeckStore);
    assert.isUndefined(deckStore.options.dir, "the real data folder");
    let restored = 0;
    const stop = deckStore.subscribe((event) => {
      if (event.type === "restore") {
        restored += 1;
      }
    });
    deckStore.announceRestore();
    stop();
    deckStore.announceRestore();
    assert.equal(restored, 1, "unsubscribed listeners hear nothing");
  });

  it("writes atomically — a leftover temp is inert and never read", async function () {
    const deck = (await store.create("PhD"))!;
    const folder = decksDir(DIR);
    await IOUtils.writeUTF8(
      PathUtils.join(folder, `${deck.id}.json.tmp`),
      "{}",
      {
        mode: "overwrite",
      },
    );
    assert.isNotNull(await readDeckFile(deck.id, DIR));
    assert.lengthOf(await store.list(), 1);
    assert.isTrue(await deleteDeckFile(deck.id, DIR));
    assert.isFalse(await deleteDeckFile(deck.id, DIR));
  });

  it("carries a card edit and delete through the store", async function () {
    const deck = (await store.create("PhD"))!;
    const columnId = deck.columns[0]!.id;
    const added = (await store.addCard(deck.id, columnId, fields("one")))!;
    const cardId = added.columns[0]!.cardIds[0]!;
    const edited = (await store.updateCard(deck.id, cardId, {
      ...fields("uno"),
      dueOn: "2027-01-10",
      dueTime: "09:00",
    }))!;
    assert.equal(edited.cards[cardId]!.title, "uno");
    assert.equal(edited.cards[cardId]!.dueOn, "2027-01-10");
    const archived = (await store.archiveCard(deck.id, cardId))!;
    assert.isTrue(archived.cards[cardId]!.archived);
    const restored = (await store.restoreCard(deck.id, cardId))!;
    assert.deepEqual(restored.columns[0]!.cardIds, [cardId]);
    const moved = (await store.moveCard(
      deck.id,
      cardId,
      deck.columns[2]!.id,
      0,
    ))!;
    assert.deepEqual(moved.columns[2]!.cardIds, [cardId]);
    const gone = await store.deleteCard(deck.id, cardId);
    assert.deepEqual(gone!.cards, {});
  });
});

import "./globals";
import { assert } from "chai";
import { addCard, createDeck, type Deck } from "../src/todo/model";
import { createTodoView, type TodoViewUI } from "../src/ui/todo-view";
import {
  DEFAULTS,
  click,
  doc,
  fields,
  scriptedSource,
  settle,
  win,
} from "./todo-helpers";

/**
 * The board's drag and drop (FR-17 / #90) through a scripted pointer
 * sequence on the live document: the lift threshold (a click still
 * opens a card), the within-column and across-column drops, the column
 * reorder by its header, Escape mid-drag, the release outside, and the
 * press on a menu button that is never a drag. The rules themselves are
 * `test/todo-model.test.ts`'s; this pins where the pointer lets go.
 */

function twoByTwo(): Deck {
  let deck = createDeck({
    name: "Board",
    columnNames: DEFAULTS,
    id: "deck_board_0001",
    now: Date.UTC(2026, 11, 30, 9),
  })!;
  const [todo, doing] = deck.columns as [
    Deck["columns"][0],
    Deck["columns"][1],
  ];
  deck = addCard(deck, todo.id, fields("one"), {
    id: "card_one_0001",
    now: 1,
  })!;
  deck = addCard(deck, todo.id, fields("two"), {
    id: "card_two_0002",
    now: 2,
  })!;
  deck = addCard(deck, doing.id, fields("three"), {
    id: "card_three_003",
    now: 3,
  })!;
  return deck;
}

function pointer(
  target: Element,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  x: number,
  y: number,
): void {
  target.dispatchEvent(
    new win.PointerEvent(type, {
      pointerId: 7,
      button: type === "pointerdown" ? 0 : -1,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
      bubbles: true,
      cancelable: true,
    }),
  );
}

const center = (el: Element): { x: number; y: number } => {
  const rect = el.getBoundingClientRect();
  assert.isAbove(rect.width, 0, "laid out");
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
};

describe("to-do drag & drop (FR-17 / #90)", function () {
  let view: TodoViewUI | null = null;
  let source: ReturnType<typeof scriptedSource>;

  beforeEach(async function () {
    source = scriptedSource([twoByTwo()]);
    view = createTodoView({ doc, source });
    doc.documentElement!.appendChild(view.view);
    await view.openDeck("deck_board_0001");
  });

  afterEach(function () {
    view?.dispose();
    view?.view.remove();
    view = null;
    for (const ghost of doc.querySelectorAll(".flow-todo-ghost")) {
      ghost.remove();
    }
  });

  const q = (selector: string): HTMLElement =>
    view!.view.querySelector(selector) as HTMLElement;

  const card = (id: string): HTMLElement => q(`[data-flow-card="${id}"]`);

  async function startDrag(el: HTMLElement): Promise<{
    move: (x: number, y: number) => void;
    drop: () => Promise<void>;
  }> {
    const from = center(el);
    pointer(el, "pointerdown", from.x, from.y);
    // Past the 4 px lift threshold.
    pointer(el, "pointermove", from.x + 12, from.y + 12);
    return {
      move: (x, y) => pointer(el, "pointermove", x, y),
      drop: async () => {
        pointer(el, "pointerup", 0, 0);
        await settle();
      },
    };
  }

  const deck = (): Deck => source.decks.get("deck_board_0001")!;

  it("lifts past the threshold, shows the ghost and the indicator, and cleans up after the drop", async function () {
    const drag = await startDrag(card("card_one_0001"));
    assert.isNotNull(
      doc.querySelector(".flow-todo-ghost"),
      "the ghost follows",
    );
    assert.isNotNull(q(".flow-todo-dragging"), "the original dims");
    const target = center(card("card_three_003"));
    drag.move(target.x, target.y + 2);
    assert.isNotNull(q(".flow-todo-drop-indicator"), "the slot is marked");
    await drag.drop();
    assert.equal(doc.querySelector(".flow-todo-ghost"), null);
    assert.equal(q(".flow-todo-drop-indicator"), null);
    assert.equal(q(".flow-todo-dragging"), null);
    assert.equal(
      q(".flow-todo-columns")?.classList.contains("flow-todo-dnd-active"),
      false,
    );
  });

  it("moves a card into another column at the slot it is dropped on", async function () {
    const doingId = deck().columns[1]!.id;
    const drag = await startDrag(card("card_one_0001"));
    // Above "three": the first slot of Doing.
    const three = center(card("card_three_003"));
    drag.move(three.x, three.y - 4);
    await drag.drop();
    assert.deepEqual(deck().columns[1]!.cardIds, [
      "card_one_0001",
      "card_three_003",
    ]);
    assert.deepEqual(deck().columns[0]!.cardIds, ["card_two_0002"]);
    assert.equal(
      q(`[data-flow-cards="${doingId}"] [data-flow-card="card_one_0001"]`) !==
        null,
      true,
      "re-rendered under its new column",
    );
  });

  it("reorders a card within its column", async function () {
    const drag = await startDrag(card("card_one_0001"));
    const two = center(card("card_two_0002"));
    drag.move(two.x, two.y + 4);
    await drag.drop();
    assert.deepEqual(deck().columns[0]!.cardIds, [
      "card_two_0002",
      "card_one_0001",
    ]);
  });

  it("drops at the end of a column when the pointer is below its last card", async function () {
    const drag = await startDrag(card("card_one_0001"));
    const three = center(card("card_three_003"));
    drag.move(three.x, three.y + 60);
    await drag.drop();
    assert.deepEqual(deck().columns[1]!.cardIds, [
      "card_three_003",
      "card_one_0001",
    ]);
  });

  it("a click — no lift — still opens the card and never moves it", async function () {
    const el = card("card_one_0001");
    const at = center(el);
    pointer(el, "pointerdown", at.x, at.y);
    pointer(el, "pointerup", at.x, at.y);
    await settle();
    assert.deepEqual(deck().columns[0]!.cardIds, [
      "card_one_0001",
      "card_two_0002",
    ]);
    assert.equal(doc.querySelector(".flow-todo-ghost"), null);
  });

  it("swallows the click a finished drag would raise on the card", async function () {
    const el = card("card_one_0001");
    const drag = await startDrag(el);
    const three = center(card("card_three_003"));
    drag.move(three.x, three.y + 60);
    await drag.drop();
    // The browser's click after pointerup — dispatched by hand here.
    click(q('[data-flow-card="card_one_0001"]'));
    await settle();
    assert.equal(q(".flow-todo-modal"), null, "the form did not open");
  });

  it("Escape mid-drag leaves the board exactly as it was", async function () {
    const el = card("card_one_0001");
    const drag = await startDrag(el);
    const three = center(card("card_three_003"));
    drag.move(three.x, three.y);
    const event = new win.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    doc.dispatchEvent(event);
    assert.isTrue(event.defaultPrevented, "the drag consumed the Escape");
    assert.equal(
      doc.querySelector(".flow-todo-ghost"),
      null,
      "torn down at once",
    );
    await drag.drop();
    assert.deepEqual(deck().columns[0]!.cardIds, [
      "card_one_0001",
      "card_two_0002",
    ]);
    assert.deepEqual(deck().columns[1]!.cardIds, ["card_three_003"]);
  });

  it("a release outside every column changes nothing", async function () {
    const drag = await startDrag(card("card_one_0001"));
    const row = q(".flow-todo-columns").getBoundingClientRect();
    drag.move(row.left - 200, row.top + 40);
    assert.equal(q(".flow-todo-drop-indicator"), null);
    await drag.drop();
    assert.deepEqual(deck().columns[0]!.cardIds, [
      "card_one_0001",
      "card_two_0002",
    ]);
  });

  it("reorders a column by its header, and never by its menu button", async function () {
    const headers = view!.view.querySelectorAll("[data-flow-column-header]");
    const second = headers[1] as HTMLElement;
    const at = center(second);
    pointer(second, "pointerdown", at.x - 40, at.y);
    pointer(second, "pointermove", at.x - 28, at.y + 12);
    const third = center(view!.view.querySelectorAll("[data-flow-column]")[2]!);
    pointer(second, "pointermove", third.x + 20, third.y);
    assert.isNotNull(q(".flow-todo-drop-indicator-column"));
    pointer(second, "pointerup", 0, 0);
    await settle();
    assert.deepEqual(
      deck().columns.map((c) => c.name),
      ["To do", "Done", "Doing"],
    );
    assert.equal(q(".flow-todo-drop-indicator-column"), null);

    // The ⋯ button inside the header is a button, not a handle.
    const menuButton = view!.view.querySelectorAll(
      "[data-flow-column-header] .flow-todo-more",
    )[0] as HTMLElement;
    const menuAt = center(menuButton);
    pointer(menuButton, "pointerdown", menuAt.x, menuAt.y);
    pointer(menuButton, "pointermove", menuAt.x + 200, menuAt.y);
    pointer(menuButton, "pointerup", 0, 0);
    await settle();
    assert.deepEqual(
      deck().columns.map((c) => c.name),
      ["To do", "Done", "Doing"],
    );
  });

  it("detaching the row ends a drag in progress", async function () {
    const drag = await startDrag(card("card_one_0001"));
    view!.dispose();
    assert.equal(doc.querySelector(".flow-todo-ghost"), null);
    await drag.drop();
    assert.deepEqual(deck().columns[0]!.cardIds, [
      "card_one_0001",
      "card_two_0002",
    ]);
  });
});

import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import { deckStore } from "../src/todo/deck-store";
import type { TodoPanelHost } from "../src/ui/todo-panel";
import { getString } from "../src/utils/locale";

/**
 * The To-Do window's host (FR-17 / #87) on the live main window the
 * plugin's startup registered: the stylesheet, the overlay's open and
 * close (toggle, Escape, the dimmed layer, focus landing and returning),
 * the popover's To-Do button handing over, and the clean teardown —
 * driven through `Zotero.Flow.api.todo`, the production instance. The
 * production store (`Zotero.Flow.api.decks`) is exercised on a deck the
 * case creates and removes again.
 */

/** The production host (startup exposes it). */
const host = (): TodoPanelHost =>
  (Zotero as unknown as { Flow: { api: { todo: TodoPanelHost } } }).Flow.api
    .todo;

function mainWin(): _ZoteroTypes.MainWindow {
  return Zotero.getMainWindows()[0]!;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("to-do panel (FR-17 / #87)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    win = mainWin();
    doc = win.document;
  });

  beforeEach(function () {
    assert.isNotNull(host(), "Zotero.Flow.api.todo");
  });

  afterEach(function () {
    if (host().isOpen(win)) {
      host().toggle(win);
    }
    if (!doc.querySelector("[data-flow-todo-backdrop]")) {
      host().register(win);
    }
  });

  it("startup registered the stylesheet and the deck store, and opened nothing", function () {
    let sheet = false;
    for (
      let node = doc.firstChild;
      node && node !== doc.documentElement;
      node = node.nextSibling
    ) {
      if (node.nodeType === 7 && node.nodeValue?.includes("content/todo.css")) {
        sheet = true;
      }
    }
    assert.isTrue(sheet, "todo.css processing instruction");
    assert.isFalse(host().isOpen(win));
    assert.isNotNull(
      (Zotero as unknown as { Flow: { api: { decks?: unknown } } }).Flow.api
        .decks,
      "Zotero.Flow.api.decks",
    );
    const decks = (
      Zotero as unknown as { Flow: { api: { decks: typeof deckStore } } }
    ).Flow.api.decks;
    assert.equal(typeof decks.create, "function");
    assert.isUndefined(decks.options.dir, "the real data folder");
  });

  it("opens as the window overlay, focused on its first control", async function () {
    host().toggle(win);
    assert.isTrue(host().isOpen(win));
    const backdrop = doc.querySelector(".flow-todo-backdrop");
    assert.isNotNull(backdrop);
    const dialog = backdrop!.querySelector(
      '[role="dialog"]',
    ) as HTMLElement | null;
    assert.isNotNull(dialog);
    assert.equal(dialog!.getAttribute("aria-modal"), "true");
    assert.equal(dialog!.getAttribute("aria-labelledby"), "flow-todo-title");
    await sleep(150);
    assert.equal(
      dialog!.querySelector(".flow-todo-title")?.textContent,
      getString("todo-title"),
    );
    assert.isTrue(
      dialog!.contains(doc.activeElement),
      "focus landed inside the window",
    );
    assert.isTrue(host().isOpen(win));
    host().toggle(win);
    assert.equal(doc.querySelector(".flow-todo-backdrop"), null);
  });

  it("Escape closes the window; a click on the dimmed layer closes, a click inside does not", async function () {
    const anchor = doc.getElementById(
      `${config.addonRef}-toolbar-button`,
    ) as HTMLElement | null;
    anchor?.focus();
    host().toggle(win);
    await sleep(100);
    const backdrop = doc.querySelector(".flow-todo-backdrop") as HTMLElement;
    backdrop
      .querySelector('[role="dialog"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    assert.isTrue(host().isOpen(win));
    doc.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.isFalse(host().isOpen(win), "Escape closed the window");
    if (anchor) {
      assert.equal(doc.activeElement, anchor, "focus returned to the chip");
    }
    host().toggle(win);
    await sleep(50);
    doc
      .querySelector(".flow-todo-backdrop")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    assert.isFalse(host().isOpen(win));
  });

  it("creates a deck in the production store, lists it, and removes it again", async function () {
    const store = (
      Zotero as unknown as { Flow: { api: { decks: typeof deckStore } } }
    ).Flow.api.decks;
    const deck = await store.create("Panel suite deck");
    assert.isNotNull(deck);
    try {
      host().toggle(win);
      await sleep(200);
      const names = [...doc.querySelectorAll(".flow-todo-deck-name")].map(
        (el) => el.textContent,
      );
      assert.include(names, "Panel suite deck");
      doc
        .querySelector('[data-flow-deck="' + deck!.id + '"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await sleep(200);
      assert.equal(
        doc.querySelector(".flow-todo-title")?.textContent,
        "Panel suite deck",
      );
      assert.equal(doc.querySelectorAll(".flow-todo-column").length, 3);
    } finally {
      await store.remove(deck!.id);
    }
    assert.isNull(await store.read(deck!.id));
  });

  it("the popover's To-Do button opens the window and the popover makes room", async function () {
    if (!doc.querySelector(".flow-popover")) {
      (
        doc.getElementById(
          `${config.addonRef}-toolbar-button`,
        ) as HTMLElement | null
      )?.click();
      await sleep(150);
    }
    const button = doc.querySelector(
      '[data-flow-action="todo"]',
    ) as HTMLElement | null;
    assert.isNotNull(button, "the popover header's To-Do button");
    assert.equal(button!.getAttribute("aria-label"), getString("todo-open"));
    button!.click();
    await sleep(150);
    assert.isTrue(host().isOpen(win));
    assert.equal(
      doc.querySelector(".flow-popover"),
      null,
      "the popover made room",
    );
  });

  it("teardown removes the overlay; registering restores it", function () {
    host().toggle(win);
    host().unregisterAll();
    assert.equal(doc.querySelector(".flow-todo-backdrop"), null);
    assert.isFalse(host().isOpen(win));
    host().toggle(win);
    assert.isFalse(host().isOpen(win), "unregistered: a no-op");
    host().register(win);
    host().register(win);
    host().toggle(win);
    assert.isTrue(host().isOpen(win));
  });
});

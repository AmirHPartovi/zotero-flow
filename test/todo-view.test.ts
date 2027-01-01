import "./globals";
import { assert } from "chai";
import { getPref, setPref } from "../src/store/prefs";
import { getString } from "../src/utils/locale";
import { consumeEscape } from "../src/ui/escape-stack";
import {
  createTodoView,
  type TodoSource,
  type TodoViewUI,
} from "../src/ui/todo-view";
import {
  DEFAULTS,
  click,
  doc,
  key,
  pickMenu,
  scriptedSource,
  seeded,
  settle,
  type,
} from "./todo-helpers";
import { createDeck, type Deck } from "../src/todo/model";

describe("to-do view (FR-17 / #87–#89)", function () {
  let view: TodoViewUI | null = null;

  afterEach(function () {
    view?.dispose();
    view?.view.remove();
    view = null;
    for (const menu of doc.querySelectorAll(".flow-menu")) {
      menu.remove();
    }
    while (consumeEscape()) {
      // Drain whatever a failed case left stacked.
    }
  });

  async function mount(source: TodoSource | null): Promise<TodoViewUI> {
    view = createTodoView({ doc, source });
    doc.documentElement!.appendChild(view.view);
    await view.sync();
    return view;
  }

  const q = (selector: string): Element | null =>
    view?.view.querySelector(selector) ?? null;

  describe("the decks page", function () {
    it("shows one calm line on a first run, and the new-deck tile", async function () {
      await mount(scriptedSource());
      assert.equal(
        q(".flow-todo-empty")?.textContent,
        getString("todo-empty-decks"),
      );
      assert.isNotNull(
        q('[data-flow-action="deck-menu"], .flow-todo-deck-add'),
      );
      assert.equal(q(".flow-todo-deck"), null);
    });

    it("creates a deck through the inline field and opens its board", async function () {
      const source = scriptedSource();
      await mount(source);
      click(q(".flow-todo-deck-add"));
      const input = q(".flow-todo-inline-form input");
      assert.equal(input?.tagName?.toLowerCase(), "input");
      assert.equal(
        (
          q(
            ".flow-todo-inline-form .flow-todo-btn-primary",
          ) as HTMLButtonElement
        ).disabled,
        true,
        "a blank name cannot create a deck",
      );
      type(input, "   ");
      assert.equal(
        (
          q(
            ".flow-todo-inline-form .flow-todo-btn-primary",
          ) as HTMLButtonElement
        ).disabled,
        true,
      );
      type(input, "PhD reading");
      key(input!, "Enter");
      await settle();
      assert.equal(source.decks.size, 1);
      assert.equal(
        q(".flow-todo-title")?.textContent,
        "PhD reading",
        "the new deck opened",
      );
      assert.deepEqual(
        [...view!.view.querySelectorAll(".flow-todo-column-name")].map(
          (el) => el.textContent,
        ),
        DEFAULTS,
      );
    });

    it("keeps the window open when the inline field is cancelled", async function () {
      await mount(scriptedSource());
      click(q(".flow-todo-deck-add"));
      assert.isNotNull(q(".flow-todo-inline-form"));
      // Escape goes through the host's stack: the field closes, the
      // window does not.
      assert.isTrue(consumeEscape());
      await settle();
      assert.equal(q(".flow-todo-inline-form"), null);
      assert.isNotNull(q(".flow-todo-deck-add"));
      assert.isFalse(consumeEscape(), "nothing else was stacked");
    });

    it("lists the decks with their counts, newest first, and renames one through its menu", async function () {
      const older = createDeck({
        name: "Older",
        columnNames: ["A", "B"],
        id: "deck_old_00001",
        now: Date.UTC(2026, 11, 1),
      })!;
      const newer = seeded();
      const source = scriptedSource([older, newer]);
      await mount(source);
      assert.deepEqual(
        [...view!.view.querySelectorAll(".flow-todo-deck-name")].map(
          (el) => el.textContent,
        ),
        ["PhD", "Older"],
      );
      assert.equal(
        view!.view.querySelector(".flow-todo-deck-meta")?.textContent,
        `${getString("todo-card-count", { args: { count: 1 } })} · ${getString("todo-column-count", { args: { count: 3 } })}`,
      );
      await pickMenu(
        q('[data-flow-focus="deck-menu:deck_phd_0001"]'),
        "rename",
      );
      const input = q(".flow-todo-inline-form input");
      type(input, "Thesis");
      key(input!, "Enter");
      await settle();
      assert.equal(source.decks.get("deck_phd_0001")!.name, "Thesis");
      assert.equal(
        view!.view.querySelector(".flow-todo-deck-name")?.textContent,
        "Thesis",
      );
    });

    it("deletes a deck after the confirmation names what goes with it", async function () {
      const source = scriptedSource([seeded()]);
      await mount(source);
      await pickMenu(
        q('[data-flow-focus="deck-menu:deck_phd_0001"]'),
        "delete",
      );
      const dialog = q(".flow-todo-modal");
      assert.isNotNull(dialog);
      assert.equal(
        dialog!.querySelector(".flow-todo-modal-text")?.textContent,
        getString("todo-delete-deck-body", { args: { count: 1 } }),
      );
      // Cancel keeps the deck.
      click(q(".flow-todo-modal .flow-todo-btn:not(.flow-todo-btn-danger)"));
      await settle();
      assert.equal(source.decks.size, 1);
      assert.equal(q(".flow-todo-modal"), null);
      await pickMenu(
        q('[data-flow-focus="deck-menu:deck_phd_0001"]'),
        "delete",
      );
      click(q(".flow-todo-modal .flow-todo-btn-danger"));
      await settle();
      assert.equal(source.decks.size, 0);
      assert.isNotNull(q(".flow-todo-empty"));
    });

    it("hands the CSV actions over from the ⋯ menu, and keeps them off the page", async function () {
      const exported: Deck[][] = [];
      let imports = 0;
      const source = scriptedSource([seeded()]);
      view = createTodoView({
        doc,
        source,
        onExportAll: (decks) => exported.push([...decks]),
        onImportDecks: () => {
          imports += 1;
        },
      });
      doc.documentElement!.appendChild(view.view);
      await view.sync();
      assert.equal(
        [...view.view.querySelectorAll("button")]
          .map((b) => b.textContent)
          .some((label) => /CSV/.test(label ?? "")),
        false,
        "nothing about CSV sits on the page itself",
      );
      click(q('[data-flow-focus="deck-menu"]'));
      assert.equal(
        doc.querySelector('[data-flow-menu-id="export"]')?.textContent,
        getString("todo-menu-export-decks"),
      );
      click(doc.querySelector('[data-flow-menu-id="export"]'));
      click(q('[data-flow-focus="deck-menu"]'));
      click(doc.querySelector('[data-flow-menu-id="import"]'));
      assert.equal(exported.length, 1);
      assert.equal(exported[0]!.length, 1);
      assert.equal(imports, 1);
    });

    it("a tile opens its deck and the back chevron returns", async function () {
      await mount(scriptedSource([seeded()]));
      click(q('[data-flow-deck="deck_phd_0001"]'));
      await settle();
      assert.equal(q(".flow-todo-title")?.textContent, "PhD");
      assert.equal(q(".flow-todo-deck"), null);
      click(q(".flow-todo-back"));
      await settle();
      assert.equal(q(".flow-todo-title")?.textContent, getString("todo-title"));
      assert.isNotNull(q(".flow-todo-deck"));
    });
  });

  describe("the deck board — columns", function () {
    it("adds a column through the inline field, blank names refused", async function () {
      const source = scriptedSource([seeded()]);
      await mount(source);
      await view!.openDeck("deck_phd_0001");
      click(q('[data-flow-focus="column-add"]'));
      const input = q(".flow-todo-inline-form input");
      type(input, "  ");
      assert.equal(
        (
          q(
            ".flow-todo-inline-form .flow-todo-btn-primary",
          ) as HTMLButtonElement
        ).disabled,
        true,
      );
      type(input, "Someday");
      key(input!, "Enter");
      await settle();
      assert.equal(
        source.decks.get("deck_phd_0001")!.columns.at(-1)!.name,
        "Someday",
      );
      assert.equal(
        [...view!.view.querySelectorAll(".flow-todo-column-name")].at(-1)
          ?.textContent,
        "Someday",
      );
    });

    it("renames and deletes a column through its menu — the cards are archived, not lost", async function () {
      const source = scriptedSource([seeded()]);
      await mount(source);
      await view!.openDeck("deck_phd_0001");
      const first = source.decks.get("deck_phd_0001")!.columns[0]!.id;
      await pickMenu(q(`[data-flow-focus="column-menu:${first}"]`), "rename");
      type(q(".flow-todo-inline-form input"), "Up next");
      key(q(".flow-todo-inline-form input")!, "Enter");
      await settle();
      assert.equal(
        source.decks.get("deck_phd_0001")!.columns[0]!.name,
        "Up next",
      );
      await pickMenu(q(`[data-flow-focus="column-menu:${first}"]`), "delete");
      assert.equal(
        q(".flow-todo-modal-text")?.textContent,
        getString("todo-delete-column-body", { args: { count: 1 } }),
      );
      click(q(".flow-todo-modal .flow-todo-btn-danger"));
      await settle();
      const deck = source.decks.get("deck_phd_0001")!;
      assert.equal(deck.columns.length, 2);
      assert.isTrue(deck.cards.card_c3_0001!.archived);
      assert.equal(
        q('[data-flow-menu-id="archived"]')?.textContent ?? "",
        "",
        "the menu is closed",
      );
    });

    it("moves a column by keyboard, with the ends disabled, and keeps focus on its menu", async function () {
      const source = scriptedSource([seeded()]);
      await mount(source);
      await view!.openDeck("deck_phd_0001");
      const ids = () =>
        source.decks.get("deck_phd_0001")!.columns.map((c) => c.name);
      const first = source.decks.get("deck_phd_0001")!.columns[0]!.id;
      click(q(`[data-flow-focus="column-menu:${first}"]`));
      assert.equal(
        (doc.querySelector('[data-flow-menu-id="left"]') as HTMLButtonElement)
          .disabled,
        true,
      );
      click(doc.querySelector('[data-flow-menu-id="right"]'));
      await settle();
      assert.deepEqual(ids(), ["Doing", "To do", "Done"]);
      assert.equal(
        doc.activeElement?.getAttribute("data-flow-focus"),
        `column-menu:${first}`,
        "focus found the column's menu again",
      );
      const last = source.decks.get("deck_phd_0001")!.columns[2]!.id;
      click(q(`[data-flow-focus="column-menu:${last}"]`));
      assert.equal(
        (doc.querySelector('[data-flow-menu-id="right"]') as HTMLButtonElement)
          .disabled,
        true,
      );
      key(doc, "Escape");
      assert.isTrue(consumeEscape(), "the menu closes first");
      assert.equal(doc.querySelector(".flow-menu"), null);
    });

    it("shows one calm line for a deck without columns, with the add tile beside it", async function () {
      const empty = createDeck({
        name: "Empty",
        id: "deck_empty_0001",
        now: 1,
      })!;
      await mount(scriptedSource([empty]));
      click(q('[data-flow-deck="deck_empty_0001"]'));
      await settle();
      assert.equal(
        q(".flow-todo-empty")?.textContent,
        getString("todo-empty-columns"),
      );
      assert.isNotNull(q('[data-flow-focus="column-add"]'));
    });
  });

  describe("cards", function () {
    async function openForm(): Promise<HTMLElement> {
      click(q('[data-flow-focus^="add-card:"]'));
      await settle();
      const dialog = q(".flow-todo-modal");
      assert.isNotNull(dialog, "the detail form");
      return dialog as HTMLElement;
    }

    const field = (name: string): HTMLInputElement =>
      q(`[data-flow-field="${name}"]`) as HTMLInputElement;

    it("adds a card with a title and Enter; the compact card shows only the title and the tag", async function () {
      const source = scriptedSource([seeded()]);
      await mount(source);
      await view!.openDeck("deck_phd_0001");
      const dialog = await openForm();
      assert.equal(
        (dialog.querySelector(".flow-todo-btn-primary") as HTMLButtonElement)
          .disabled,
        true,
        "Save waits for the one required field",
      );
      type(field("title"), "Draft intro");
      type(field("description"), "two paragraphs");
      type(field("dueOn"), "2027-02-01");
      type(field("dueTime"), "10:00");
      key(field("title"), "Enter");
      await settle();
      assert.equal(q(".flow-todo-modal"), null);
      const deck = source.decks.get("deck_phd_0001")!;
      const added = Object.values(deck.cards).find(
        (c) => c.title === "Draft intro",
      )!;
      assert.equal(added.description, "two paragraphs");
      assert.equal(added.dueOn, "2027-02-01");
      const card = q(`[data-flow-card="${added.id}"]`)!;
      assert.equal(
        card.querySelector(".flow-todo-card-title")?.textContent,
        "Draft intro",
      );
      assert.equal(
        card.querySelector(".flow-todo-card-tags")?.children.length,
        0,
        "no tag, no chips",
      );
      // The seeded card carries a tag: its chip is the name beside the dot.
      const seededCard = q('[data-flow-card="card_c3_0001"]')!;
      assert.equal(
        seededCard.querySelector(".flow-tag-name")?.textContent,
        "Reading",
      );
      assert.equal(seededCard.querySelector(".flow-tag-dot") !== null, true);
      assert.notInclude(
        seededCard.textContent ?? "",
        "pages 12–40",
        "no description on the board",
      );
      assert.notInclude(
        seededCard.textContent ?? "",
        "2027-01-10",
        "no deadline on the board",
      );
    });

    it("adds a tag from the palette with one click and a new one with Enter", async function () {
      const source = scriptedSource([seeded()]);
      const colorsBefore = getPref("tagColors");
      try {
        await mount(source);
        await view!.openDeck("deck_phd_0001");
        const dialog = await openForm();
        type(field("title"), "Tagged");
        const suggestion = dialog.querySelector(
          ".flow-tag-suggest",
        ) as HTMLElement;
        const paletteTag = suggestion.textContent ?? "";
        assert.notEqual(paletteTag, "");
        click(suggestion);
        const input = dialog.querySelector(
          ".flow-tag-input",
        ) as HTMLInputElement;
        type(input, "Grant");
        key(input!, "Enter");
        assert.deepEqual(
          [...dialog.querySelectorAll(".flow-tag-name")].map(
            (el) => el.textContent,
          ),
          [paletteTag, "Grant"],
        );
        // The suggestion list never offers what the chips already carry.
        assert.equal(
          [...dialog.querySelectorAll(".flow-tag-suggest")].some(
            (el) => el.textContent === paletteTag,
          ),
          false,
        );
        click(dialog.querySelector(".flow-todo-btn-primary"));
        await settle();
        const added = Object.values(
          source.decks.get("deck_phd_0001")!.cards,
        ).find((c) => c.title === "Tagged")!;
        assert.deepEqual(added.tags, [paletteTag, "Grant"]);
      } finally {
        setPref("tagColors", colorsBefore);
      }
    });

    it("a native date input cannot hold an impossible date; a cleared title disables Save; an edit lands in place", async function () {
      const source = scriptedSource([seeded()]);
      await mount(source);
      await view!.openDeck("deck_phd_0001");
      click(q('[data-flow-card="card_c3_0001"]'));
      await settle();
      // The browser refuses 2027-02-30 outright: the field reads empty.
      type(field("dueOn"), "2027-02-30");
      assert.equal(field("dueOn").value, "");
      type(field("title"), "");
      assert.equal(
        (q(".flow-todo-modal .flow-todo-btn-primary") as HTMLButtonElement)
          .disabled,
        true,
        "Save waits for the one required field",
      );
      type(field("dueOn"), "2027-03-01");
      type(field("title"), "Chapter 3 (re-read)");
      click(q(".flow-todo-modal .flow-todo-btn-primary"));
      await settle();
      assert.equal(q(".flow-todo-modal"), null);
      const card = source.decks.get("deck_phd_0001")!.cards.card_c3_0001!;
      assert.equal(card.title, "Chapter 3 (re-read)");
      assert.equal(card.dueOn, "2027-03-01");
      assert.equal(card.dueTime, "09:00", "untouched fields stay");
    });

    it("moves a card to another column through the form's column picker", async function () {
      const source = scriptedSource([seeded()]);
      await mount(source);
      await view!.openDeck("deck_phd_0001");
      click(q('[data-flow-card="card_c3_0001"]'));
      await settle();
      const select = field("column") as unknown as HTMLSelectElement;
      const doing = source.decks.get("deck_phd_0001")!.columns[1]!.id;
      select.value = doing;
      click(q(".flow-todo-modal .flow-todo-btn-primary"));
      await settle();
      const deck = source.decks.get("deck_phd_0001")!;
      assert.deepEqual(deck.columns[1]!.cardIds, ["card_c3_0001"]);
      assert.deepEqual(deck.columns[0]!.cardIds, []);
      assert.isNotNull(
        q(`[data-flow-cards="${doing}"] [data-flow-card="card_c3_0001"]`),
        "the card renders under its new column",
      );
    });

    it("archives from the form, restores from the archived list, and deletes for good in two steps", async function () {
      const source = scriptedSource([seeded()]);
      await mount(source);
      await view!.openDeck("deck_phd_0001");
      click(q('[data-flow-card="card_c3_0001"]'));
      await settle();
      click(
        q(
          ".flow-todo-modal .flow-todo-btn:not(.flow-todo-btn-primary):not(.flow-todo-btn-danger)",
        ),
      );
      await settle();
      assert.equal(q(".flow-todo-modal"), null);
      assert.equal(q('[data-flow-card="card_c3_0001"]'), null, "off the board");
      assert.isTrue(
        source.decks.get("deck_phd_0001")!.cards.card_c3_0001!.archived,
      );
      // The deck menu names the count.
      click(q('[data-flow-focus="deck-menu"]'));
      assert.equal(
        doc.querySelector('[data-flow-menu-id="archived"]')?.textContent,
        `${getString("todo-menu-archived")} (1)`,
      );
      click(doc.querySelector('[data-flow-menu-id="archived"]'));
      assert.equal(
        q(".flow-todo-archived-from")?.textContent,
        getString("todo-archived-column", { args: { column: "To do" } }),
      );
      click(
        q(".flow-todo-archived-row .flow-todo-btn:not(.flow-todo-btn-danger)"),
      );
      await settle();
      assert.isFalse(
        source.decks.get("deck_phd_0001")!.cards.card_c3_0001!.archived,
      );
      assert.equal(
        q(".flow-todo-archived-list .flow-todo-empty")?.textContent,
        getString("todo-archived-empty"),
      );
      // Close the list, archive again, delete for good.
      key(doc, "Escape");
      assert.isTrue(consumeEscape());
      assert.equal(q(".flow-todo-modal"), null);
      click(q('[data-flow-card="card_c3_0001"]'));
      await settle();
      click(
        q(
          ".flow-todo-modal .flow-todo-btn:not(.flow-todo-btn-primary):not(.flow-todo-btn-danger)",
        ),
      );
      await settle();
      click(q('[data-flow-focus="deck-menu"]'));
      click(doc.querySelector('[data-flow-menu-id="archived"]'));
      const remove = q(
        ".flow-todo-archived-row .flow-todo-btn-danger",
      ) as HTMLButtonElement;
      assert.equal(remove.textContent, getString("log-delete"));
      click(remove);
      assert.equal(
        remove.textContent,
        getString("log-delete-confirm"),
        "two-step",
      );
      assert.isDefined(
        source.decks.get("deck_phd_0001")!.cards.card_c3_0001,
        "not yet",
      );
      click(q(".flow-todo-archived-row .flow-todo-btn-danger"));
      await settle();
      assert.isUndefined(source.decks.get("deck_phd_0001")!.cards.card_c3_0001);
    });

    it("focus returns to the card after its form closes", async function () {
      await mount(scriptedSource([seeded()]));
      await view!.openDeck("deck_phd_0001");
      const card = q('[data-flow-card="card_c3_0001"]') as HTMLElement;
      card.focus();
      click(card);
      await settle();
      assert.equal(doc.activeElement?.getAttribute("data-flow-field"), "title");
      key(doc, "Escape");
      assert.isTrue(consumeEscape(), "the form closes, the window stays");
      await settle();
      assert.equal(q(".flow-todo-modal"), null);
      assert.equal(doc.activeElement, card, "focus came back to the card");
    });
  });

  describe("without a source", function () {
    it("renders the empty page instead of throwing", async function () {
      await mount(null);
      assert.isNotNull(q(".flow-todo-empty"));
      click(q(".flow-todo-deck-add"));
      type(q(".flow-todo-inline-form input"), "Nothing");
      key(q(".flow-todo-inline-form input")!, "Enter");
      await settle();
      assert.equal(q(".flow-todo-title")?.textContent, getString("todo-title"));
    });
  });
});

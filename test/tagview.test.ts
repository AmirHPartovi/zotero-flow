import "./globals";
import { assert } from "chai";
import { getPref, setPref } from "../src/store/prefs";
import { SessionService } from "../src/store/session-service";
import {
  colorForTag,
  countTagUsage,
  DEFAULT_TAG_COLORS,
  DEFAULT_TAG_COLORS_JSON,
  pickAutoColor,
  readTagColors,
  type TagUsage,
} from "../src/store/tags";
import { getString } from "../src/utils/locale";
import {
  createTagView,
  type TagDialogs,
  type TagLogSource,
  type TagViewUI,
} from "../src/ui/tagview";

/**
 * The tag manager page (FR-9 / UI-UX-DESIGN.md §2.8): the popover's
 * fourth page and the one global tag list — the palette's tags and the
 * log's, each with its color and its session count, plus the add,
 * recolor, rename and delete flows — over scratch DOM with a scripted
 * log and scripted dialogs, and the service's own usage read on a
 * throwaway directory. The palette is restored after every case.
 */

const DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-test-tagview");
const MIN = 60_000;

/** A scripted log: usage from a table, every mutation recorded. */
function scriptedLog(usage: Record<string, number> = {}) {
  const calls: string[] = [];
  const table: TagUsage = new Map(
    Object.entries(usage).map(([name, count]) => [
      name.toLocaleLowerCase(),
      { spelling: name, count },
    ]),
  );
  /** The table as records: one per counted session, wearing its tag. */
  const records = () =>
    [...table.values()].flatMap((entry) =>
      Array.from({ length: entry.count }, (_, index) =>
        record(`${entry.spelling}-${index}`, [entry.spelling]),
      ),
    );
  const service: TagLogSource = {
    listAll: async () => records(),
    countTag: async (tag) => table.get(tag.toLocaleLowerCase())?.count ?? 0,
    renameTag: async (from, to) => {
      calls.push(`rename:${from}>${to}`);
      const entry = table.get(from.toLocaleLowerCase());
      const count = entry?.count ?? 0;
      if (entry) {
        table.delete(from.toLocaleLowerCase());
        table.set(to.toLocaleLowerCase(), { spelling: to, count });
      }
      return count;
    },
    removeTag: async (tag) => {
      calls.push(`remove:${tag}`);
      const entry = table.get(tag.toLocaleLowerCase());
      table.delete(tag.toLocaleLowerCase());
      return entry?.count ?? 0;
    },
  };
  return { service, calls };
}

/** Scripted dialogs: confirmations answered from a flag, notices kept. */
function scriptedDialogs(answer: { rename?: boolean; remove?: boolean } = {}) {
  const prompts: string[] = [];
  const notices: string[] = [];
  const dialogs: TagDialogs = {
    confirmRenamePast: async (from, to, count) => {
      prompts.push(`confirm-rename:${from}>${to}:${count}`);
      return answer.rename ?? false;
    },
    confirmRemovePast: async (name, count) => {
      prompts.push(`confirm-remove:${name}:${count}`);
      return answer.remove ?? false;
    },
    notice: (text) => notices.push(text),
  };
  return { dialogs, prompts, notices };
}

function record(id: string, tags: string[]) {
  const start = new Date(Date.now() - 60 * MIN);
  return {
    id,
    schemaVersion: 1 as const,
    type: "focus" as const,
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + 25 * MIN).toISOString(),
    plannedMinutes: 25,
    actualMinutes: 25,
    completed: true,
    broken: false,
    interruptionsMinutes: 0,
    itemId: "",
    itemTitle: "",
    collectionId: "",
    collectionName: "",
    tags,
    note: "",
    commitmentMode: false,
  };
}

describe("the tag manager page (FR-9 / §2.8)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;
  let savedTagColors: string;

  before(function () {
    win = Zotero.getMainWindows()[0]!;
    doc = win.document;
    savedTagColors = String(getPref("tagColors"));
  });

  after(function () {
    setPref("tagColors", savedTagColors);
  });

  afterEach(function () {
    setPref("tagColors", DEFAULT_TAG_COLORS_JSON);
  });

  /** The page mounted into the live window, bound to scripts. */
  function mount(
    service: TagLogSource | null,
    dialogs: TagDialogs,
    onRenamed?: (from: string, to: string) => void,
  ) {
    const ui = createTagView({ doc, service, dialogs, onRenamed });
    doc.documentElement!.append(ui.view);
    return {
      ui,
      rows: () =>
        [...ui.view.querySelectorAll("[data-flow-tag-row]")].map(
          (row) => row.getAttribute("data-flow-tag-row") ?? "",
        ),
      row: (name: string) => rowOf(ui.view, name),
      count: (name: string) =>
        rowOf(ui.view, name)?.querySelector(".flow-tag-count")?.textContent ??
        null,
      button: (selector: string) =>
        ui.view.querySelector(selector) as unknown as HTMLElement,
      async close() {
        ui.view.remove();
      },
    };
  }

  const settle = () => new Promise((resolve) => win.setTimeout(resolve, 20));

  /** The row listing `name` (walked by attribute — a tag name may quote). */
  function rowOf(view: HTMLElement, name: string) {
    for (const row of view.querySelectorAll<HTMLElement>(
      "[data-flow-tag-row]",
    )) {
      if (row.getAttribute("data-flow-tag-row") === name) {
        return row;
      }
    }
    return null;
  }

  /** Opens the row's rename field, types `to`, presses Enter. */
  function renameTo(ui: TagViewUI, from: string, to: string) {
    const row = rowOf(ui.view, from);
    (
      row?.querySelector('[data-flow-tag-action="rename"]') as HTMLElement
    ).click();
    const field = row?.querySelector(
      ".flow-tag-rename-input",
    ) as HTMLInputElement;
    assert.isOk(field, "the name became an input");
    field.value = to;
    field.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  }

  it("lists the palette and the log's tags together, name-sorted, with counts and colors", async function () {
    setPref("tagColors", DEFAULT_TAG_COLORS_JSON);
    const log = scriptedLog({ review: 3, "Deep Work": 1 });
    const page = mount(log.service, scriptedDialogs().dialogs);
    try {
      await page.ui.sync();
      assert.deepEqual(page.rows(), [
        "Admin",
        "Deep Work",
        "Reading",
        "Review",
        "Writing",
      ]);
      assert.equal(
        page.count("Review"),
        getString("tags-count", { args: { count: 3 } }),
      );
      assert.equal(
        page.count("Deep Work"),
        getString("tags-count", { args: { count: 1 } }),
        "a log-only tag is listed too — the list is global",
      );
      assert.equal(page.count("Admin"), getString("tags-unused"));
      const swatch = page
        .row("Review")
        ?.querySelector(".flow-tag-swatch") as HTMLInputElement;
      assert.equal(swatch.value.toUpperCase(), DEFAULT_TAG_COLORS.Review);
      const deepSwatch = page
        .row("Deep Work")
        ?.querySelector(".flow-tag-swatch") as HTMLInputElement;
      assert.equal(
        deepSwatch.value.toUpperCase(),
        colorForTag("Deep Work", DEFAULT_TAG_COLORS),
        "the log-only tag wears the color every surface shows it in",
      );
    } finally {
      await page.close();
    }
  });

  it("without a log the palette alone is listed and no count is claimed", async function () {
    const page = mount(null, scriptedDialogs().dialogs);
    try {
      await page.ui.sync();
      assert.deepEqual(page.rows(), ["Admin", "Reading", "Review", "Writing"]);
      assert.isNull(page.count("Reading"), "no log, no count");
    } finally {
      await page.close();
    }
  });

  it("a failed usage read keeps the palette rows honest — no counts", async function () {
    const log = scriptedLog();
    const failing: TagLogSource = {
      ...log.service,
      listAll: async () => {
        throw new Error("disk");
      },
    };
    const page = mount(failing, scriptedDialogs().dialogs);
    try {
      await page.ui.sync();
      assert.lengthOf(page.rows(), 4, "the palette still lists");
      assert.isNull(page.count("Reading"));
    } finally {
      await page.close();
    }
  });

  it("the empty list says so in one calm line", async function () {
    setPref("tagColors", "{}");
    const page = mount(scriptedLog().service, scriptedDialogs().dialogs);
    try {
      await page.ui.sync();
      assert.deepEqual(page.rows(), []);
      assert.equal(
        page.ui.view.querySelector(".flow-tags-empty")?.textContent,
        getString("tags-empty"),
      );
    } finally {
      await page.close();
    }
  });

  it("adds a tag with an automatic color — by button or by Enter; a duplicate is refused", async function () {
    const dialogs = scriptedDialogs();
    const page = mount(scriptedLog().service, dialogs.dialogs);
    try {
      await page.ui.sync();
      const input = page.ui.view.querySelector(
        ".flow-tags-new",
      ) as HTMLInputElement;
      assert.equal(
        page.button('[data-flow-tag-action="add"]').textContent,
        getString("tags-add"),
      );
      input.value = "Deep Work";
      page.button('[data-flow-tag-action="add"]').click();
      assert.include(page.rows(), "Deep Work");
      assert.equal(
        readTagColors()["Deep Work"],
        pickAutoColor("Deep Work", DEFAULT_TAG_COLORS),
      );
      assert.equal(input.value, "", "the input clears");
      input.value = "Grant";
      input.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      assert.include(page.rows(), "Grant", "Enter adds too");
      input.value = "reading";
      page.button('[data-flow-tag-action="add"]').click();
      assert.lengthOf(page.rows(), 6, "no second Reading");
      assert.deepEqual(dialogs.notices, [
        getString("tags-exists", { args: { name: "Reading" } }),
      ]);
    } finally {
      await page.close();
    }
  });

  it("the swatch recolors the palette at once; a log-only tag joins it with the picked color", async function () {
    const log = scriptedLog({ "Deep Work": 2 });
    const page = mount(log.service, scriptedDialogs().dialogs);
    try {
      await page.ui.sync();
      const swatch = page
        .row("Reading")
        ?.querySelector(".flow-tag-swatch") as HTMLInputElement;
      swatch.value = "#123456";
      swatch.dispatchEvent(new win.Event("input", { bubbles: true }));
      assert.equal(readTagColors().Reading, "#123456");
      const deep = page
        .row("Deep Work")
        ?.querySelector(".flow-tag-swatch") as HTMLInputElement;
      deep.value = "#ABCDEF";
      deep.dispatchEvent(new win.Event("input", { bubbles: true }));
      assert.equal(
        readTagColors()["Deep Work"],
        "#ABCDEF",
        "recoloring a log-only tag makes it a palette tag",
      );
      assert.equal(
        page.count("Deep Work"),
        getString("tags-count", { args: { count: 2 } }),
        "its count survives the move",
      );
    } finally {
      await page.close();
    }
  });

  it("rename moves the palette key, keeps the color, tells the popover and — when confirmed — the log too", async function () {
    const log = scriptedLog({ review: 3 });
    const dialogs = scriptedDialogs({ rename: true });
    const renamed: string[] = [];
    const page = mount(log.service, dialogs.dialogs, (from, to) =>
      renamed.push(`${from}>${to}`),
    );
    try {
      await page.ui.sync();
      renameTo(page.ui, "Review", "Proofreading");
      await settle();
      await settle();
      assert.deepEqual(page.rows(), [
        "Admin",
        "Proofreading",
        "Reading",
        "Writing",
      ]);
      assert.equal(
        readTagColors().Proofreading,
        DEFAULT_TAG_COLORS.Review,
        "the color travels with the rename",
      );
      assert.deepEqual(
        renamed,
        ["Review>Proofreading"],
        "the popover was told",
      );
      assert.deepEqual(dialogs.prompts, [
        "confirm-rename:Review>Proofreading:3",
      ]);
      assert.deepEqual(log.calls, ["rename:Review>Proofreading"]);
      assert.deepEqual(dialogs.notices, [
        getString("tags-renamed-sessions", {
          args: { name: "Proofreading", count: 3 },
        }),
      ]);
      assert.equal(
        page.count("Proofreading"),
        getString("tags-count", { args: { count: 3 } }),
        "the re-read shows the renamed spelling with its count",
      );
    } finally {
      await page.close();
    }
  });

  it("rename cancelled at the question renames the palette entry only — the old name stays listed for the sessions that wear it", async function () {
    // The sessions wear "Review" — the palette's own spelling — so the
    // refused rename leaves that exact name on the list.
    const log = scriptedLog({ Review: 2 });
    const dialogs = scriptedDialogs({ rename: false });
    const page = mount(log.service, dialogs.dialogs);
    try {
      await page.ui.sync();
      renameTo(page.ui, "Review", "Proofreading");
      await settle();
      await settle();
      assert.include(page.rows(), "Proofreading");
      assert.equal(
        page.count("Proofreading"),
        getString("tags-unused"),
        "the new name is the palette's, worn by nothing yet",
      );
      assert.equal(
        page.count("Review"),
        getString("tags-count", { args: { count: 2 } }),
        "the sessions still carry the old name — a worn tag is global, so it stays listed for them",
      );
      assert.deepEqual(log.calls, [], "the log is untouched");
      assert.deepEqual(dialogs.notices, [
        getString("tags-renamed", { args: { name: "Proofreading" } }),
      ]);
    } finally {
      await page.close();
    }
  });

  it("a rename onto another tag's name is refused; a case-only rename is the same tag", async function () {
    const dialogs = scriptedDialogs();
    const page = mount(scriptedLog().service, dialogs.dialogs);
    try {
      await page.ui.sync();
      renameTo(page.ui, "Review", "writing");
      await settle();
      assert.deepEqual(page.rows(), ["Admin", "Reading", "Review", "Writing"]);
      assert.deepEqual(dialogs.notices, [
        getString("tags-exists", { args: { name: "Writing" } }),
      ]);
      renameTo(page.ui, "Review", "review");
      await settle();
      await settle();
      assert.deepEqual(page.rows(), ["Admin", "Reading", "review", "Writing"]);
      assert.equal(
        readTagColors().review,
        DEFAULT_TAG_COLORS.Review,
        "the palette key took the new spelling, color intact",
      );
    } finally {
      await page.close();
    }
  });

  it("a log-only tag's rename keeps its color by joining the palette; a confirmed rename carries the log", async function () {
    const log = scriptedLog({ "Deep Work": 1 });
    const dialogs = scriptedDialogs({ rename: true });
    const page = mount(log.service, dialogs.dialogs);
    try {
      await page.ui.sync();
      const before = colorForTag("Deep Work", DEFAULT_TAG_COLORS);
      renameTo(page.ui, "Deep Work", "Deep Study");
      await settle();
      await settle();
      assert.deepEqual(page.rows(), [
        "Admin",
        "Deep Study",
        "Reading",
        "Review",
        "Writing",
      ]);
      assert.equal(
        readTagColors()["Deep Study"],
        before,
        "the color every surface showed survives the rename",
      );
      assert.deepEqual(dialogs.prompts, [
        "confirm-rename:Deep Work>Deep Study:1",
      ]);
      assert.deepEqual(log.calls, ["rename:Deep Work>Deep Study"]);
    } finally {
      await page.close();
    }
  });

  it("a refused rename of a log-only tag leaves both names listed, each with its own role", async function () {
    const log = scriptedLog({ "Deep Work": 1 });
    const dialogs = scriptedDialogs({ rename: false });
    const page = mount(log.service, dialogs.dialogs);
    try {
      await page.ui.sync();
      renameTo(page.ui, "Deep Work", "Deep Study");
      await settle();
      await settle();
      assert.deepEqual(page.rows(), [
        "Admin",
        "Deep Study",
        "Deep Work",
        "Reading",
        "Review",
        "Writing",
      ]);
      assert.equal(page.count("Deep Study"), getString("tags-unused"));
      assert.equal(
        page.count("Deep Work"),
        getString("tags-count", { args: { count: 1 } }),
      );
      assert.deepEqual(log.calls, [], "the log is untouched");
    } finally {
      await page.close();
    }
  });

  it("delete asks before touching the log: confirmed, the tag leaves everywhere; refused, it stays whole", async function () {
    const log = scriptedLog({ admin: 4 });
    const dialogs = scriptedDialogs({ remove: true });
    const page = mount(log.service, dialogs.dialogs);
    try {
      await page.ui.sync();
      (
        page
          .row("Admin")
          ?.querySelector('[data-flow-tag-action="delete"]') as HTMLElement
      ).click();
      await settle();
      await settle();
      assert.deepEqual(page.rows(), ["Reading", "Review", "Writing"]);
      assert.deepEqual(dialogs.prompts, ["confirm-remove:Admin:4"]);
      assert.deepEqual(log.calls, ["remove:Admin"]);
      assert.deepEqual(dialogs.notices, [
        getString("tags-deleted-sessions", {
          args: { name: "Admin", count: 4 },
        }),
      ]);
    } finally {
      await page.close();
    }
    setPref("tagColors", DEFAULT_TAG_COLORS_JSON);
    const kept = scriptedLog({ admin: 4 });
    const keptDialogs = scriptedDialogs({ remove: false });
    const again = mount(kept.service, keptDialogs.dialogs);
    try {
      await again.ui.sync();
      (
        again
          .row("Admin")
          ?.querySelector('[data-flow-tag-action="delete"]') as HTMLElement
      ).click();
      await settle();
      await settle();
      // A worn tag is global — there is no "delete the tag only": it
      // would be back on the list at once, under a notice that claimed
      // it was deleted. A refusal keeps the tag, its color and the
      // sessions exactly as they were.
      assert.deepEqual(again.rows(), ["Admin", "Reading", "Review", "Writing"]);
      assert.equal(
        again.count("Admin"),
        getString("tags-count", { args: { count: 4 } }),
      );
      assert.equal(
        readTagColors().Admin,
        DEFAULT_TAG_COLORS.Admin,
        "the palette entry stays",
      );
      assert.deepEqual(kept.calls, [], "cancel keeps the sessions as they are");
      assert.deepEqual(keptDialogs.prompts, ["confirm-remove:Admin:4"]);
      assert.deepEqual(
        keptDialogs.notices,
        [],
        "nothing happened, nothing is claimed",
      );
    } finally {
      await again.close();
    }
  });

  it("deleting a log-only tag removes it from the sessions when confirmed, and from the list", async function () {
    const log = scriptedLog({ "Deep Work": 2 });
    const dialogs = scriptedDialogs({ remove: true });
    const page = mount(log.service, dialogs.dialogs);
    try {
      await page.ui.sync();
      (
        page
          .row("Deep Work")
          ?.querySelector('[data-flow-tag-action="delete"]') as HTMLElement
      ).click();
      await settle();
      await settle();
      assert.deepEqual(page.rows(), ["Admin", "Reading", "Review", "Writing"]);
      assert.deepEqual(log.calls, ["remove:Deep Work"]);
    } finally {
      await page.close();
    }
  });

  it("back and close ride the popover's command switch; the page's own rows do not", async function () {
    const page = mount(null, scriptedDialogs().dialogs);
    try {
      await page.ui.sync();
      assert.equal(
        page.ui.view
          .querySelector('[data-flow-action="back"]')
          ?.getAttribute("data-flow-action"),
        "back",
      );
      assert.equal(
        page.ui.view
          .querySelector('[data-flow-action="close"]')
          ?.getAttribute("data-flow-action"),
        "close",
      );
      assert.equal(
        page.ui.view.querySelectorAll(".flow-tags-body [data-flow-action]")
          .length,
        0,
        "a tag row never reaches the popover's switch",
      );
      assert.equal(
        page.ui.view.querySelector(".flow-popover-title")?.textContent,
        getString("tags-title"),
      );
    } finally {
      await page.close();
    }
  });

  describe("the service's tag surface (throwaway directory)", function () {
    let service: SessionService;

    before(async function () {
      await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
      service = new SessionService({ dir: DIR });
      await service.addSession(record("s_a", ["Reading", "review"]));
      await service.addSession(record("s_b", ["Review"]));
      await service.addSession(record("s_c", ["Writing"]));
    });

    after(async function () {
      await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
    });

    it("derives the usage from the whole log, and renames and removes across spellings, one rewrite per session", async function () {
      const usage = countTagUsage(await service.listAll());
      assert.deepEqual(
        [...usage.entries()].map(([key, value]) => [key, value.count]),
        [
          ["reading", 1],
          ["review", 2],
          ["writing", 1],
        ],
      );

      assert.equal(await service.countTag("review"), 2);
      assert.equal(await service.countTag("REVIEW"), 2);
      assert.equal(await service.countTag("Admin"), 0);

      assert.equal(await service.renameTag("Review", "Proofreading"), 2);
      const renamed = await service.listAll();
      assert.deepEqual(
        renamed.map((item) => item.tags),
        [["Reading", "Proofreading"], ["Proofreading"], ["Writing"]],
        "both spellings became one chip — Reading stays",
      );

      assert.equal(await service.removeTag("proofreading"), 2);
      const removed = await service.listAll();
      assert.deepEqual(
        removed.map((item) => item.tags),
        [["Reading"], [], ["Writing"]],
        "the other tags stay",
      );
      assert.equal(await service.removeTag("Proofreading"), 0, "idempotent");
    });
  });
});

import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import { getPref, setPref } from "../src/store/prefs";
import { SessionService } from "../src/store/session-service";
import {
  DEFAULT_TAG_COLORS,
  DEFAULT_TAG_COLORS_JSON,
  pickAutoColor,
  readTagColors,
} from "../src/store/tags";
import { getString } from "../src/utils/locale";
import {
  bindTagSection,
  type TagDialogs,
  type TagSectionOptions,
} from "../src/ui/prefs-tags";

/**
 * The preference pane's Session tags section (FR-9 / #65): the tag
 * manager over the shipped markup — rows, add, recolor, rename and
 * delete — with the log behind a scripted service and the two
 * questions behind scripted dialogs, plus the service's own rename /
 * remove / count on a throwaway directory. The palette (the
 * `tagColors` pref) is restored after every case.
 */

const DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-test-pane-tags");
const MIN = 60_000;

type Script = Record<string, number>;

/** A scripted service: counts from a table, every mutation recorded. */
function scriptedService(counts: Script) {
  const calls: string[] = [];
  const service: TagSectionOptions["service"] = {
    countTag: async (tag) => counts[tag.toLocaleLowerCase()] ?? 0,
    renameTag: async (from, to) => {
      calls.push(`rename:${from}>${to}`);
      return counts[from.toLocaleLowerCase()] ?? 0;
    },
    removeTag: async (tag) => {
      calls.push(`remove:${tag}`);
      return counts[tag.toLocaleLowerCase()] ?? 0;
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

/** The built pane markup, parsed the way Zotero parses panes. */
function paneFragment(win: _ZoteroTypes.MainWindow): DocumentFragment {
  const getContents = (
    Zotero.File as unknown as {
      getContentsFromURL: (url: string) => string;
    }
  ).getContentsFromURL;
  const markup = getContents(
    `chrome://${config.addonRef}/content/preferences.xhtml`,
  );
  const moz = (
    win as unknown as {
      MozXULElement?: {
        parseXULToFragment: (str: string) => DocumentFragment;
      };
    }
  ).MozXULElement;
  if (moz) {
    return moz.parseXULToFragment(markup);
  }
  const parser = new (
    win as unknown as { DOMParser: new () => DOMParser }
  ).DOMParser();
  const parsed = parser.parseFromString(
    `<div xmlns="http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul" xmlns:html="http://www.w3.org/1999/xhtml">${markup}</div>`,
    "application/xml",
  );
  const range = parsed.createRange();
  range.selectNodeContents(parsed.documentElement!);
  return range.extractContents();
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

describe("the pane's Session tags section (FR-9 / #65)", function () {
  let win: _ZoteroTypes.MainWindow;
  let savedTagColors: string;

  before(function () {
    win = Zotero.getMainWindows()[0]!;
    savedTagColors = String(getPref("tagColors"));
  });

  after(function () {
    setPref("tagColors", savedTagColors);
  });

  afterEach(function () {
    setPref("tagColors", DEFAULT_TAG_COLORS_JSON);
  });

  /** The pane mounted into the live window, the section bound to scripts. */
  function mount(counts: Script = {}, answer = {}) {
    const doc = win.document;
    const host = (
      doc as Document & { createXULElement?: (tag: string) => Element }
    ).createXULElement!.call(doc, "vbox");
    doc.documentElement!.append(host);
    host.append(doc.importNode(paneFragment(win), true) as Node);
    const scripted = scriptedService(counts);
    const dialogs = scriptedDialogs(answer);
    bindTagSection(host, dialogs.dialogs, { service: scripted.service });
    return {
      host,
      calls: scripted.calls,
      prompts: dialogs.prompts,
      notices: dialogs.notices,
      rows: () =>
        [...host.querySelectorAll("[data-flow-tag-row]")].map(
          (row) => row.getAttribute("data-flow-tag-row") ?? "",
        ),
      button: (selector: string) =>
        host.querySelector(selector) as unknown as HTMLElement,
    };
  }

  const settle = () => new Promise((resolve) => win.setTimeout(resolve, 20));

  it("lists the palette, name-sorted, each with its color swatch", function () {
    setPref("tagColors", DEFAULT_TAG_COLORS_JSON);
    const ui = mount();
    try {
      assert.deepEqual(ui.rows(), ["Admin", "Reading", "Review", "Writing"]);
      const swatch = ui.host.querySelector(
        '[data-flow-tag-row="Review"] .flow-tag-swatch',
      ) as unknown as HTMLInputElement;
      assert.equal(swatch.value.toUpperCase(), DEFAULT_TAG_COLORS.Review);
      assert.equal(
        ui.button('[data-flow-tag-action="add"]').getAttribute("label"),
        getString("prefpane-tag-add"),
      );
    } finally {
      ui.host.remove();
    }
  });

  it("adds a tag with an automatic color; a duplicate is refused", function () {
    const ui = mount();
    try {
      const input = ui.button(
        `#${config.addonRef}-tag-new`,
      ) as HTMLInputElement;
      input.value = "Deep Work";
      ui.button('[data-flow-tag-action="add"]').click();
      assert.deepEqual(ui.rows(), [
        "Admin",
        "Deep Work",
        "Reading",
        "Review",
        "Writing",
      ]);
      assert.equal(
        readTagColors()["Deep Work"],
        pickAutoColor("Deep Work", DEFAULT_TAG_COLORS),
      );
      assert.equal(input.value, "", "the input clears");
      input.value = "reading";
      ui.button('[data-flow-tag-action="add"]').click();
      assert.lengthOf(ui.rows(), 5, "no second Reading");
      assert.deepEqual(ui.notices, [
        getString("prefpane-tag-exists", { args: { name: "Reading" } }),
      ]);
    } finally {
      ui.host.remove();
    }
  });

  it("the swatch recolors the tag in the palette at once", function () {
    const ui = mount();
    try {
      const swatch = ui.host.querySelector(
        '[data-flow-tag-row="Reading"] .flow-tag-swatch',
      ) as unknown as HTMLInputElement;
      swatch.value = "#123456";
      swatch.dispatchEvent(new win.Event("input", { bubbles: true }));
      assert.equal(readTagColors().Reading, "#123456");
    } finally {
      ui.host.remove();
    }
  });

  it("rename moves the palette key and, when confirmed, the log too", async function () {
    const ui = mount({ review: 3 }, { rename: true });
    try {
      ui.button('[data-flow-tag-row="Review"] .flow-tag-rename').click();
      const field = ui.host.querySelector(
        '[data-flow-tag-row="Review"] .flow-tag-rename-input',
      ) as unknown as HTMLInputElement | null;
      assert.isOk(field, "the name became an input");
      (field as HTMLInputElement).value = "Proofreading";
      (field as HTMLInputElement).dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await settle();
      await settle();
      assert.deepEqual(ui.rows(), [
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
      assert.deepEqual(ui.prompts, ["confirm-rename:Review>Proofreading:3"]);
      assert.deepEqual(ui.calls, ["rename:Review>Proofreading"]);
      assert.deepEqual(ui.notices, [
        getString("prefpane-tag-renamed-sessions", {
          args: { name: "Proofreading", count: 3 },
        }),
      ]);
    } finally {
      ui.host.remove();
    }
  });

  it("rename cancelled at the question renames the tag only", async function () {
    const ui = mount({ review: 2 }, { rename: false });
    try {
      ui.button('[data-flow-tag-row="Review"] .flow-tag-rename').click();
      const field = ui.host.querySelector(
        '[data-flow-tag-row="Review"] .flow-tag-rename-input',
      ) as unknown as HTMLInputElement;
      field.value = "Proofreading";
      field.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await settle();
      await settle();
      assert.include(ui.rows(), "Proofreading");
      assert.deepEqual(ui.calls, [], "the log is untouched");
      assert.deepEqual(ui.notices, [
        getString("prefpane-tag-renamed", {
          args: { name: "Proofreading" },
        }),
      ]);
    } finally {
      ui.host.remove();
    }
  });

  it("a rename onto an existing name is refused", async function () {
    const ui = mount();
    try {
      ui.button('[data-flow-tag-row="Review"] .flow-tag-rename').click();
      const field = ui.host.querySelector(
        '[data-flow-tag-row="Review"] .flow-tag-rename-input',
      ) as unknown as HTMLInputElement;
      field.value = "writing";
      field.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await settle();
      assert.deepEqual(ui.rows(), ["Admin", "Reading", "Review", "Writing"]);
      assert.deepEqual(ui.notices, [
        getString("prefpane-tag-exists", { args: { name: "Writing" } }),
      ]);
    } finally {
      ui.host.remove();
    }
  });

  it("delete asks before touching the log; either way the palette entry goes", async function () {
    const ui = mount({ admin: 4 }, { remove: true });
    try {
      ui.button('[data-flow-tag-row="Admin"] .flow-tag-delete').click();
      await settle();
      await settle();
      assert.deepEqual(ui.rows(), ["Reading", "Review", "Writing"]);
      assert.deepEqual(ui.prompts, ["confirm-remove:Admin:4"]);
      assert.deepEqual(ui.calls, ["remove:Admin"]);
      assert.deepEqual(ui.notices, [
        getString("prefpane-tag-deleted-sessions", {
          args: { name: "Admin", count: 4 },
        }),
      ]);
    } finally {
      ui.host.remove();
    }
    // The first half of the case deleted Admin from the palette — the
    // second mount starts from the shipped palette again.
    setPref("tagColors", DEFAULT_TAG_COLORS_JSON);
    const kept = mount({ admin: 4 }, { remove: false });
    try {
      kept.button('[data-flow-tag-row="Admin"] .flow-tag-delete').click();
      await settle();
      await settle();
      assert.deepEqual(kept.rows(), ["Reading", "Review", "Writing"]);
      assert.deepEqual(kept.calls, [], "cancel keeps the sessions as they are");
      assert.deepEqual(kept.notices, [
        getString("prefpane-tag-deleted", {
          args: { name: "Admin", count: 0 },
        }),
      ]);
    } finally {
      kept.host.remove();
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

    it("counts, renames and removes across spellings, one rewrite per session", async function () {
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

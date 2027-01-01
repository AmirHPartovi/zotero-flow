import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import { SessionService } from "../src/store/session-service";
import {
  monthKeyOf,
  readMonthSessions,
  type SessionRecord,
} from "../src/store/session-store";
import { getPref, setPref } from "../src/store/prefs";
import {
  colorForTag,
  collectTagSuggestions,
  countTagUsage,
  DEFAULT_TAG_COLORS,
  DEFAULT_TAG_COLORS_JSON,
  ensureTagColors,
  listTagEntries,
  normalizeTags,
  parseTagColors,
  pickAutoColor,
  readTagColors,
  resolveTagColor,
} from "../src/store/tags";
import { createLogView } from "../src/ui/logview";
import { createTimerPopover, type TaskRowSink } from "../src/ui/popover";
import { createTimerChip } from "../src/ui/toolbar";
import { getString } from "../src/utils/locale";

/**
 * Session tags with color coding (FR-9 / #14): a color-dot vocabulary
 * that organizes the log — the tag → color mapping is a pref (the
 * FR-12 chart's and FR-13 CSV's contract), suggestions surface the
 * linked item's own tags plus recently used ones (derived from the
 * log, never a stored counter), and the chips ride the popover's task
 * row while the log view renders dots on rows and named chips in the
 * detail — color never carries meaning alone.
 *
 * Layers as in test/link.test.ts: pure helpers, the service path
 * (engines on a ManualClock, a throwaway directory), the popover's
 * chips row and the log view on scratch DOM with scripted sinks.
 */

const TEST_DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-tags-test");
const MIN = 60_000;

function createEngine(
  clock: ManualClock,
  raw: Partial<typeof DEFAULT_TIMER_CONFIG> = {},
): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, ...raw },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

/** The current month's records in the test directory. */
function monthRecords() {
  return readMonthSessions(monthKeyOf(new Date()), TEST_DIR);
}

function recordAt(id: string, start: Date, tags: string[]): SessionRecord {
  return {
    id,
    schemaVersion: 1,
    type: "focus",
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

describe("session tags (FR-9 / #14)", function () {
  before(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  afterEach(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  after(async function () {
    await IOUtils.remove(TEST_DIR, { ignoreAbsent: true, recursive: true });
  });

  // ----------------------------------------------------------------
  // The mapping — the FR-12/FR-13 contract
  // ----------------------------------------------------------------

  describe("parseTagColors (the pref's reader)", function () {
    it("parses a valid mapping and keeps only #rrggbb values", function () {
      const colors = parseTagColors(
        '{"Reading":"#FF5A36","Custom":"#123456","Bad":"red","nope":12}',
      );
      assert.deepEqual(colors, {
        Reading: "#FF5A36",
        Custom: "#123456",
      });
    });

    it("corrupt or non-object values degrade to the default palette", function () {
      assert.deepEqual(parseTagColors("{oops"), DEFAULT_TAG_COLORS);
      assert.deepEqual(parseTagColors("[1,2]"), DEFAULT_TAG_COLORS);
      assert.deepEqual(parseTagColors(42), DEFAULT_TAG_COLORS);
    });

    it("the default palette carries the four activities", function () {
      assert.deepEqual(Object.keys(DEFAULT_TAG_COLORS).sort(), [
        "Admin",
        "Reading",
        "Review",
        "Writing",
      ]);
    });
  });

  describe("resolveTagColor", function () {
    it("matches exactly and case-insensitively; unknown is null", function () {
      const colors = { Reading: "#FF5A36" };
      assert.equal(resolveTagColor("Reading", colors), "#FF5A36");
      assert.equal(resolveTagColor("reading", colors), "#FF5A36");
      assert.isNull(resolveTagColor("Deep Work", colors));
    });
  });

  describe("automatic colors (#65)", function () {
    let savedTagColors: string;

    before(function () {
      savedTagColors = String(getPref("tagColors"));
    });

    after(function () {
      setPref("tagColors", savedTagColors);
    });

    it("pickAutoColor is stable, valid, and unlike the palette's hues", function () {
      const first = pickAutoColor("Deep Work", DEFAULT_TAG_COLORS);
      assert.equal(pickAutoColor("Deep Work", DEFAULT_TAG_COLORS), first);
      assert.equal(pickAutoColor(" deep work ", DEFAULT_TAG_COLORS), first);
      assert.match(first, /^#[0-9A-F]{6}$/);
      for (const taken of Object.values(DEFAULT_TAG_COLORS)) {
        assert.notEqual(first, taken.toUpperCase());
      }
      // Two new tags never collide with each other either.
      assert.notEqual(
        pickAutoColor("Deep Work", DEFAULT_TAG_COLORS),
        pickAutoColor("Grant proposal", DEFAULT_TAG_COLORS),
      );
    });

    it("colorForTag prefers the palette and derives the rest", function () {
      assert.equal(colorForTag("Review", DEFAULT_TAG_COLORS), "#2FB8A8");
      assert.equal(colorForTag("review", DEFAULT_TAG_COLORS), "#2FB8A8");
      assert.equal(
        colorForTag("Deep Work", DEFAULT_TAG_COLORS),
        pickAutoColor("Deep Work", DEFAULT_TAG_COLORS),
      );
    });

    it("ensureTagColors writes only what the palette lacks", function () {
      setPref("tagColors", DEFAULT_TAG_COLORS_JSON);
      assert.isFalse(
        ensureTagColors(["Reading", " review "]),
        "known tags write nothing",
      );
      assert.equal(getPref("tagColors"), DEFAULT_TAG_COLORS_JSON);
      assert.isTrue(ensureTagColors(["Reading", "Deep Work", ""]));
      const colors = readTagColors();
      assert.sameMembers(Object.keys(colors), [
        "Reading",
        "Writing",
        "Review",
        "Admin",
        "Deep Work",
      ]);
      assert.equal(
        colors["Deep Work"],
        pickAutoColor("Deep Work", DEFAULT_TAG_COLORS),
      );
      assert.isFalse(ensureTagColors(["Deep Work"]), "idempotent");
    });
  });

  describe("normalizeTags", function () {
    it("trims, drops empties, de-duplicates any spelling", function () {
      assert.deepEqual(
        normalizeTags([" Reading ", "reading", "", "Writing", " writing"]),
        ["Reading", "Writing"],
      );
    });
  });

  describe("collectTagSuggestions (from the log, honest)", function () {
    it("orders by recency, ties by frequency, caps and excludes", function () {
      const now = Date.now();
      const records = [
        recordAt("a", new Date(now - 5 * 86_400_000), ["Review", "Reading"]),
        recordAt("b", new Date(now - 1 * 86_400_000), ["Review"]),
        recordAt("c", new Date(now - 3 * 86_400_000), ["Admin"]),
        recordAt("d", new Date(now - 2 * 86_400_000), ["Reading"]),
      ];
      assert.deepEqual(
        collectTagSuggestions(records, 10),
        ["Review", "Reading", "Admin"],
        "Review is the newest; Reading ties recency with frequency ahead",
      );
      assert.deepEqual(collectTagSuggestions(records, 2), [
        "Review",
        "Reading",
      ]);
      assert.deepEqual(
        collectTagSuggestions(records, 10, ["review"]),
        ["Reading", "Admin"],
        "excluded tags never suggest",
      );
    });

    it("the first spelling seen wins", function () {
      const now = Date.now();
      const records = [
        recordAt("a", new Date(now - 2 * 86_400_000), ["deep work"]),
        recordAt("b", new Date(now - 1 * 86_400_000), ["Deep Work"]),
      ];
      assert.deepEqual(collectTagSuggestions(records, 10), ["deep work"]);
    });
  });

  describe("the global tag list (countTagUsage, listTagEntries)", function () {
    it("counts every spelling of a tag once per session; the first spelling names it", function () {
      const now = Date.now();
      const usage = countTagUsage([
        recordAt("a", new Date(now - 3 * 86_400_000), ["Review", "Reading"]),
        recordAt("b", new Date(now - 2 * 86_400_000), ["review"]),
        recordAt("c", new Date(now - 86_400_000), ["deep work", "Review"]),
        recordAt("d", new Date(now), []),
      ]);
      assert.deepEqual(
        [...usage.entries()],
        [
          ["review", { spelling: "Review", count: 3 }],
          ["reading", { spelling: "Reading", count: 1 }],
          ["deep work", { spelling: "deep work", count: 1 }],
        ],
      );
    });

    it("lists the palette with its counts plus the log's unknown tags, name-sorted", function () {
      const now = Date.now();
      const usage = countTagUsage([
        recordAt("a", new Date(now), ["review", "Deep Work"]),
        recordAt("b", new Date(now), ["Proofreading"]),
      ]);
      const entries = listTagEntries(DEFAULT_TAG_COLORS, usage);
      assert.deepEqual(
        entries.map((entry) => entry.name),
        ["Admin", "Deep Work", "Proofreading", "Reading", "Review", "Writing"],
        "palette tags first by name, then the log-only ones in the same order",
      );
      const review = entries.find((entry) => entry.name === "Review")!;
      assert.equal(
        review.count,
        1,
        "the palette's spelling carries the log's count",
      );
      assert.equal(review.color, DEFAULT_TAG_COLORS.Review);
      const deep = entries.find((entry) => entry.name === "Deep Work")!;
      assert.equal(
        deep.color,
        pickAutoColor("Deep Work", DEFAULT_TAG_COLORS),
        "a log-only tag wears the color every surface gives it",
      );
      assert.equal(
        entries.find((entry) => entry.name === "Admin")!.count,
        0,
        "an unused palette tag counts zero",
      );
    });

    it("an empty usage lists the palette alone; an empty palette lists the log alone", function () {
      assert.deepEqual(
        listTagEntries(DEFAULT_TAG_COLORS, new Map()).map((entry) => [
          entry.name,
          entry.count,
        ]),
        [
          ["Admin", 0],
          ["Reading", 0],
          ["Review", 0],
          ["Writing", 0],
        ],
      );
      const usage = countTagUsage([recordAt("a", new Date(), ["Legacy"])]);
      assert.deepEqual(
        listTagEntries({}, usage).map((entry) => entry.name),
        ["Legacy"],
      );
    });
  });

  // ----------------------------------------------------------------
  // The service: tags on records + suggestions from the log
  // ----------------------------------------------------------------

  describe("the service's tag path", function () {
    it("setTags normalizes and the record carries exactly that", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        service.setTags([" Reading ", "reading", "Writing"]);
        timer.start();
        clock.advance(25 * MIN);
        await service.flush();
        const records = await monthRecords();
        assert.deepEqual(records[0]?.tags, ["Reading", "Writing"]);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("suggestTags derives from the log, minus the current chips", async function () {
      const service = new SessionService({ dir: TEST_DIR });
      const now = new Date();
      await service.addSession(
        recordAt("s_old", new Date(now.getTime() - 2 * 86_400_000), ["Review"]),
      );
      await service.addSession(
        recordAt("s_new", new Date(now.getTime() - 86_400_000), ["Admin"]),
      );
      service.setTags(["Review"]);
      const suggestions = await service.suggestTags();
      assert.deepEqual(suggestions, ["Admin"]);
    });

    it("the global list's log half derives from the whole log in one pass", async function () {
      const service = new SessionService({ dir: TEST_DIR });
      const now = new Date();
      await service.addSession(
        recordAt("s_a", new Date(now.getTime() - 2 * 86_400_000), [
          "Review",
          "Deep Work",
        ]),
      );
      await service.addSession(
        recordAt("s_b", new Date(now.getTime() - 86_400_000), ["review"]),
      );
      const usage = countTagUsage(await service.listAll());
      assert.deepEqual(
        [...usage.entries()],
        [
          ["review", { spelling: "Review", count: 2 }],
          ["deep work", { spelling: "Deep Work", count: 1 }],
        ],
      );
    });
  });

  // ----------------------------------------------------------------
  // The popover's chips row
  // ----------------------------------------------------------------

  describe("the popover's tag chips (scratch DOM, scripted sink)", function () {
    let win: _ZoteroTypes.MainWindow;
    let doc: Document;

    let savedTagColors: string;

    before(function () {
      const windows = Zotero.getMainWindows();
      assert.isAtLeast(windows.length, 1, "no main window found");
      win = windows[0];
      doc = win.document;
      savedTagColors = String(getPref("tagColors"));
    });

    afterEach(function () {
      // #65: adding a tag writes its automatic color into the palette —
      // the next case starts from the shipped palette again.
      setPref("tagColors", savedTagColors);
    });

    /** A scripted sink: tags state + every set recorded. */
    class TagSink implements TaskRowSink {
      currentTask = "";
      tags: string[] = [];
      itemTagNames: string[] = [];
      usedTags: string[] = [];
      linkedItemId: string | null = null;

      get currentLink() {
        return this.linkedItemId
          ? {
              itemId: this.linkedItemId,
              itemTitle: "Title",
              collectionId: "",
              collectionName: "",
            }
          : null;
      }

      get currentTags() {
        return this.tags;
      }

      linkItem(): Promise<boolean> {
        return Promise.resolve(false);
      }

      linkCollection(): void {}

      clearLink(): void {}

      setTags(tags: readonly string[]): void {
        this.tags = [...tags];
      }

      async suggestTags(): Promise<string[]> {
        return [...this.usedTags];
      }

      markNextSessionBroken(): void {}
    }

    function build(sink: TagSink) {
      const host = (
        doc as Document & { createXULElement?: (tag: string) => Element }
      ).createXULElement!("vbox");
      doc.documentElement!.appendChild(host);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const popover = createTimerPopover({
        win,
        timer,
        session: sink,
        searchCandidates: async () => [],
      });
      return { host, timer, chip, popover };
    }

    function keydown(target: Element, key: string): void {
      target.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
    }

    it("renders chips with palette colors; add & remove flow through the sink", function () {
      const sink = new TagSink();
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        // The add affordance: typed Enter adds; the sink is told.
        const addTagThroughEditor = (name: string) => {
          (panel.querySelector(".flow-tag-add") as HTMLElement).click();
          const input = panel.querySelector(
            ".flow-tag-input",
          ) as HTMLInputElement;
          assert.equal(
            (
              panel.querySelector(".flow-task-tags") as HTMLElement
            ).getAttribute("data-flow-tag-edit"),
            "true",
          );
          input.value = name;
          keydown(input, "Enter");
        };
        addTagThroughEditor("Reading");
        addTagThroughEditor("Deep Work");
        const chips = panel.querySelectorAll(".flow-tag-chip");
        assert.lengthOf(chips, 2);
        // Known tag → its palette color; a new tag → its automatic
        // color, written into the palette the moment it is added (#65).
        assert.match(
          (chips[0] as HTMLElement).getAttribute("style") ?? "",
          /--flow-tag-color:\s*#FF5A36/i,
        );
        const autoColor = readTagColors()["Deep Work"];
        assert.match(autoColor ?? "", /^#[0-9A-F]{6}$/i, "the palette grew");
        assert.include(
          (chips[1] as HTMLElement).getAttribute("style") ?? "",
          autoColor ?? "",
          "the chip wears the palette's new color",
        );
        assert.deepEqual(sink.tags, ["Reading", "Deep Work"]);

        addTagThroughEditor("Review");
        assert.deepEqual(sink.tags, ["Reading", "Deep Work", "Review"]);
        assert.lengthOf(
          panel.querySelectorAll(".flow-tag-chip"),
          3,
          "the chip rendered",
        );

        // The remove glyph drops the tag through the sink.
        const remove = (
          panel.querySelector(".flow-tag-chip") as HTMLElement
        ).querySelector(".flow-tag-remove") as HTMLElement;
        remove.click();
        assert.deepEqual(sink.tags, ["Deep Work", "Review"]);

        // Leave the module state empty for the tests that follow.
        while (panel.querySelectorAll(".flow-tag-chip").length > 0) {
          (
            panel.querySelector(
              ".flow-tag-chip .flow-tag-remove",
            ) as HTMLElement
          ).click();
        }
        assert.deepEqual(sink.tags, []);
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    /** Leaves the module-level chip state empty for the tests that follow. */
    function clearChips(panel: HTMLElement): void {
      while (panel.querySelectorAll(".flow-tag-chip").length > 0) {
        (
          panel.querySelector(".flow-tag-chip .flow-tag-remove") as HTMLElement
        ).click();
      }
    }

    // The manage row (".flow-tag-manage", #65) rides the same list — a
    // suggestion-row count never includes it.
    const suggestionLabels = (panel: HTMLElement): (string | null)[] =>
      [
        ...panel.querySelectorAll(".flow-tag-suggest:not(.flow-tag-manage)"),
      ].map((row) => row.textContent);

    it("suggestions surface the item's tags first, then the palette, then recently used", async function () {
      const sink = new TagSink();
      // No linked item here (getItemTagNames against a fake key would
      // hit the live adapter and resolve nothing) — so the list is the
      // palette (name-sorted, #66), then the sink's recently used ones,
      // deduplicated against each other and the chips already shown.
      sink.usedTags = ["Review", "Reading"];
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        clearChips(panel);
        (panel.querySelector(".flow-tag-add") as HTMLElement).click();
        await new Promise((resolve) => win.setTimeout(resolve, 30));
        assert.deepEqual(suggestionLabels(panel), [
          "Admin",
          "Reading",
          "Review",
          "Writing",
        ]);
        // Clicking a suggestion adds the tag through the sink.
        (panel.querySelector(".flow-tag-suggest") as HTMLElement).click();
        assert.deepEqual(sink.tags, ["Admin"]);
        // Already shown chips never re-suggest.
        (panel.querySelector(".flow-tag-add") as HTMLElement).click();
        await new Promise((resolve) => win.setTimeout(resolve, 30));
        assert.deepEqual(
          suggestionLabels(panel),
          ["Reading", "Review", "Writing"],
          "the chip is excluded",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("#66: an empty log still offers every palette tag — the first tag is one click", async function () {
      const sink = new TagSink();
      // A fresh install: no linked item, nothing in the log's last 60 days.
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        clearChips(panel);
        (panel.querySelector(".flow-tag-add") as HTMLElement).click();
        await new Promise((resolve) => win.setTimeout(resolve, 30));
        assert.deepEqual(suggestionLabels(panel), [
          "Admin",
          "Reading",
          "Review",
          "Writing",
        ]);
        (panel.querySelector(".flow-tag-suggest") as HTMLElement).click();
        assert.deepEqual(
          sink.tags,
          ["Admin"],
          "the first chip came from a click, not a keystroke",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("a suggestion press adopts the tag at once — no click, no focus race", async function () {
      // The real pointer path: Gecko moves focus to the pressed row
      // even when the press is canceled; the input blurs; the old editor
      // closed on that blur and emptied the list — the row was detached
      // before its click could land, so a real press adopted nothing
      // (a synthetic pointerdown + click pair never shows it: synthetic
      // events move no focus). Now the press itself adopts — the
      // picker's rule — and a blur into the row's own list keeps the
      // editor open for the next pick. The press is dispatched as a
      // MouseEvent typed pointerdown, the same vehicle the link suite
      // drives the picker's rows with.
      const sink = new TagSink();
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        clearChips(panel);
        (panel.querySelector(".flow-tag-add") as HTMLElement).click();
        await new Promise((resolve) => win.setTimeout(resolve, 30));
        const input = panel.querySelector(
          ".flow-tag-input",
        ) as HTMLInputElement;
        const tagsRow = panel.querySelector(".flow-task-tags") as HTMLElement;
        input.focus();
        const row = panel.querySelector(
          ".flow-tag-suggest:not(.flow-tag-manage)",
        ) as HTMLElement;
        const press = new win.MouseEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
        });
        row.dispatchEvent(press);
        assert.isTrue(
          press.defaultPrevented,
          "the press's default — the focus move — is suppressed",
        );
        assert.deepEqual(
          sink.tags,
          ["Admin"],
          "the press itself adopted the tag — the click never needed to land",
        );
        // The engine may move focus to the pressed row anyway: that blur
        // must not close the editor or empty the list.
        input.dispatchEvent(new win.FocusEvent("blur", { relatedTarget: row }));
        assert.equal(
          tagsRow.getAttribute("data-flow-tag-edit"),
          "true",
          "a blur into the suggestion list keeps the editor open",
        );
        assert.isNotNull(
          panel.querySelector(".flow-tag-manage"),
          "the list survived the press",
        );
        // The click that follows the press is a harmless echo.
        row.click();
        assert.deepEqual(sink.tags, ["Admin"], "never a duplicate");
        assert.equal(
          doc.activeElement,
          input,
          "the caret is back in the input for the next tag",
        );
        // A blur to anywhere else still closes the editor.
        input.dispatchEvent(
          new win.FocusEvent("blur", { relatedTarget: null }),
        );
        assert.isNull(
          tagsRow.getAttribute("data-flow-tag-edit"),
          "leaving the tags row closes the editor",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("the arrows walk into the suggestions; a row's activation adopts and returns the caret", async function () {
      const sink = new TagSink();
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        clearChips(panel);
        (panel.querySelector(".flow-tag-add") as HTMLElement).click();
        await new Promise((resolve) => win.setTimeout(resolve, 30));
        const input = panel.querySelector(
          ".flow-tag-input",
        ) as HTMLInputElement;
        const rowAt = (index: number) =>
          panel.querySelectorAll(".flow-tag-suggest:not(.flow-tag-manage)")[
            index
          ] as HTMLElement;
        input.focus();
        keydown(input, "ArrowDown");
        assert.equal(
          doc.activeElement,
          rowAt(0),
          "ArrowDown lands on the first row",
        );
        keydown(rowAt(0), "ArrowDown");
        assert.equal(
          doc.activeElement,
          rowAt(1),
          "ArrowDown walks down the list",
        );
        keydown(rowAt(1), "ArrowUp");
        assert.equal(doc.activeElement, rowAt(0), "ArrowUp walks back up");
        // Enter on a focused button is its click.
        rowAt(0).click();
        assert.deepEqual(sink.tags, ["Admin"], "the row adopted its tag");
        assert.equal(
          doc.activeElement,
          input,
          "the caret returned to the input",
        );
        assert.equal(
          (panel.querySelector(".flow-task-tags") as HTMLElement).getAttribute(
            "data-flow-tag-edit",
          ),
          "true",
          "the editor stays open for the next tag",
        );
        // Escape on a row closes the editor alone — the popover stays.
        keydown(input, "ArrowDown");
        keydown(rowAt(0), "Escape");
        assert.isNull(
          (panel.querySelector(".flow-task-tags") as HTMLElement).getAttribute(
            "data-flow-tag-edit",
          ),
          "the editor closed",
        );
        assert.isTrue(popover.isOpen(), "the popover itself stays open");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("#66: a long recently used tail never pushes a palette tag out", async function () {
      const sink = new TagSink();
      sink.usedTags = Array.from({ length: 12 }, (_, i) => `used-${i + 1}`);
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        clearChips(panel);
        (panel.querySelector(".flow-tag-add") as HTMLElement).click();
        await new Promise((resolve) => win.setTimeout(resolve, 30));
        const labels = suggestionLabels(panel);
        assert.lengthOf(labels, 8, "the list stays popover-sized");
        assert.deepEqual(
          labels.slice(0, 4),
          ["Admin", "Reading", "Review", "Writing"],
          "the palette comes first and whole",
        );
        assert.deepEqual(labels.slice(4), [
          "used-1",
          "used-2",
          "used-3",
          "used-4",
        ]);
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("#65: the editor ends with the way into the tag manager — the popover's own page", async function () {
      const sink = new TagSink();
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        clearChips(panel);
        (panel.querySelector(".flow-tag-add") as HTMLElement).click();
        await new Promise((resolve) => win.setTimeout(resolve, 30));
        const manage = panel.querySelector(".flow-tag-manage") as HTMLElement;
        assert.equal(manage.textContent, getString("tag-manage"));
        assert.equal(
          manage.getAttribute("data-flow-action"),
          "tag-manage",
          "the row routes through the popover's command switch",
        );
        // Manage tags… opens the fourth page — never the preferences.
        manage.click();
        assert.equal(
          panel.getAttribute("data-flow-view"),
          "tags",
          "the popover is on its tags page",
        );
        assert.isNotNull(
          panel.querySelector(".flow-view-tags"),
          "the tag manager view is attached",
        );
        assert.equal(
          panel.getAttribute("aria-label"),
          getString("tags-title"),
          "the page carries its own label",
        );
        assert.lengthOf(
          panel.querySelectorAll(".flow-view-tags [data-flow-tag-row]"),
          4,
          "the shipped palette's four tags are listed",
        );
        // Back returns to the timer page with the editor closed.
        (
          panel.querySelector(
            '.flow-view-tags [data-flow-action="back"]',
          ) as HTMLElement
        ).click();
        assert.equal(panel.getAttribute("data-flow-view"), "timer");
        assert.isNull(
          (panel.querySelector(".flow-task-tags") as HTMLElement).getAttribute(
            "data-flow-tag-edit",
          ),
          "leaving the timer page closed its editor",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("the pane's door opens the popover straight onto the tags page", function () {
      const sink = new TagSink();
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.showView("tags"); // closed: a no-op, nothing built
        assert.isFalse(popover.isOpen());
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        popover.showView("tags");
        assert.equal(panel.getAttribute("data-flow-view"), "tags");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("Esc closes the tag editor alone — the popover stays open", function () {
      const sink = new TagSink();
      const { host, timer, chip, popover } = build(sink);
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        (panel.querySelector(".flow-tag-add") as HTMLElement).click();
        const input = panel.querySelector(
          ".flow-tag-input",
        ) as HTMLInputElement;
        keydown(input, "Escape");
        assert.isNull(
          (panel.querySelector(".flow-task-tags") as HTMLElement).getAttribute(
            "data-flow-tag-edit",
          ),
          "the editor closed",
        );
        assert.isTrue(popover.isOpen(), "the popover itself stays open");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });

  // ----------------------------------------------------------------
  // The log view's tag surfaces
  // ----------------------------------------------------------------

  describe("the log view renders tags (dots on rows, chips in detail)", function () {
    let win: _ZoteroTypes.MainWindow;
    let doc: Document;

    before(function () {
      const windows = Zotero.getMainWindows();
      assert.isAtLeast(windows.length, 1, "no main window found");
      win = windows[0];
      doc = win.document;
    });

    it("rows carry dots; the detail carries named chips", async function () {
      const source = {
        listMonth: async () => [
          recordAt("t_tags", new Date(), ["Reading", "Deep Work"]),
        ],
        updateSession: async () => true,
        deleteSession: async () => true,
        addSession: async () => {},
      };
      const view = createLogView({ doc, source });
      await view.sync();
      const row = view.view.querySelector(
        '.flow-log-row[data-flow-id="t_tags"]',
      ) as HTMLElement;
      const dots = row.querySelectorAll(".flow-log-tag-dot");
      assert.lengthOf(dots, 2);
      assert.match(
        (dots[0] as HTMLElement).getAttribute("style") ?? "",
        /--flow-tag-color:\s*#FF5A36/i,
      );
      assert.include(
        (dots[1] as HTMLElement).getAttribute("style") ?? "",
        colorForTag("Deep Work", DEFAULT_TAG_COLORS),
        "a tag outside the palette wears its automatic color",
      );
      row.click();
      const detail = view.view.querySelector(
        '[data-flow-item="t_tags"] .flow-log-detail',
      ) as HTMLElement;
      const chips = detail.querySelectorAll(".flow-log-tag-chip");
      assert.deepEqual(
        [...chips].map((chip) => chip.textContent),
        ["Reading", "Deep Work"],
      );
    });
  });
});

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
  DEFAULT_TAG_COLORS,
  DEFAULT_TAG_COLORS_JSON,
  ensureTagColors,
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

    it("a suggestion press adopts the tag — no blur race closes the editor mid-press", async function () {
      // The real pointer path: Gecko moves focus to the pressed row
      // (pointerdown's default), the input blurs, the editor closes
      // and empties the list — the row is detached before its click
      // can land, so a suggestion only ever adopted by keystroke. The
      // popover suppresses that default (the picker's rows solved the
      // same race the same way): focus stays put and the click rides
      // the command switch. The press is dispatched as a MouseEvent
      // typed pointerdown — this base's synthetic PointerEvents are
      // cancelable yet keep defaultPrevented false — the same vehicle
      // the link suite drives the picker's rows with.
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
        assert.equal(
          doc.activeElement,
          input,
          "the input keeps focus; the editor cannot blur-close mid-press",
        );
        row.click();
        assert.deepEqual(sink.tags, ["Admin"], "the click adopted the tag");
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

    it("#65: the editor ends with the way into the tag manager", async function () {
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

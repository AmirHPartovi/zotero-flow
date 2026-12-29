import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import {
  chooseDetectedKey,
  pickPrimaryCollection,
  rankCandidates,
  type LinkedItemSnapshot,
} from "../src/link/item-link";
import { SessionService } from "../src/store/session-service";
import { monthKeyOf, readMonthSessions } from "../src/store/session-store";
import { getString } from "../src/utils/locale";
import { createTimerPopover, type TaskRowSink } from "../src/ui/popover";
import { createTimerChip } from "../src/ui/toolbar";

/**
 * Task & project linking (FR-7 / #12): a session's task is the Zotero
 * item being read, its project the collection that contains it —
 * auto-detected from context at session start, manually overridable
 * through the popover's item/collection picker, recorded as a snapshot
 * frozen at session time so log entries survive item deletion or
 * renaming.
 *
 * Three layers, mirroring the #13 suite's shape: the pure helpers
 * (`pickPrimaryCollection`, `rankCandidates`, `chooseDetectedKey`), the
 * service's adoption & record path (engines on a ManualClock, services
 * on a throwaway directory, detection & resolution scripted), and the
 * popover's task-row picker (scratch DOM in the real main window, the
 * search scripted, the sink recording every call).
 */

const TEST_DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-link-test");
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

/** Advance whole minutes of virtual time. */
function run(clock: ManualClock, minutes: number): void {
  clock.advance(minutes * MIN);
}

/** The current month's records in the test directory. */
function monthRecords() {
  return readMonthSessions(monthKeyOf(new Date()), TEST_DIR);
}

/** A scripted snapshot for `ITEM_KEY` under `COLLECTION`. */
function snapshotFor(
  itemId: string,
  itemTitle: string,
  collectionId = "",
  collectionName = "",
): LinkedItemSnapshot {
  return { itemId, itemTitle, collectionId, collectionName };
}

const PAPER = "PAPER1234";
const BOOK = "BOOK5678";
const PAPER_SNAPSHOT = snapshotFor(
  PAPER,
  "A Survey on Flip Distance",
  "CG1",
  "Computational Geometry",
);

describe("item & collection linking (FR-7 / #12)", function () {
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
  // The pure helpers
  // ----------------------------------------------------------------

  describe("pickPrimaryCollection (the FR-7 edge: no collection)", function () {
    it("yields null when the item has no collection", function () {
      assert.isNull(pickPrimaryCollection([]));
      assert.isNull(
        pickPrimaryCollection([{ key: "", name: "half there" }]),
        "a keyless entry is not a collection",
      );
    });

    it("picks the first parent collection by name — deterministic", function () {
      const picked = pickPrimaryCollection([
        { key: "B", name: "Zeta" },
        { key: "A", name: "Alpha" },
        { key: "C", name: "Mid" },
      ]);
      assert.equal(picked?.key, "A", "name-sorted, not fetch order");
    });
  });

  describe("rankCandidates (the picker's search order)", function () {
    const rows = [
      { kind: "item" as const, key: "1", title: "Deep Reading" },
      { kind: "item" as const, key: "2", title: "Reading in the Wild" },
      { kind: "item" as const, key: "3", title: "A Deep Study of Reading" },
    ];

    it("startsWith outranks includes; non-matches drop", function () {
      const ranked = rankCandidates("deep", rows, 8);
      assert.deepEqual(
        ranked.map((row) => row.key),
        ["1", "3"],
        "the exact-prefix first, the substring second, the rest gone",
      );
    });

    it("an empty query ranks everything (stable, limited)", function () {
      const ranked = rankCandidates("", rows, 2);
      assert.deepEqual(
        ranked.map((row) => row.key),
        ["1", "2"],
      );
    });

    it("is case-insensitive", function () {
      const ranked = rankCandidates("WILD", rows, 8);
      assert.deepEqual(
        ranked.map((row) => row.key),
        ["2"],
      );
    });
  });

  describe("chooseDetectedKey (the detection precedence)", function () {
    it("the reader's item wins over the library selection", function () {
      const key = chooseDetectedKey({
        readerItemKey: PAPER,
        selectedKeys: [BOOK],
        parentOf: (key) => (key === BOOK ? "OTHER1" : ""),
      });
      assert.equal(key, PAPER);
    });

    it("a selected attachment resolves to its parent; notes never qualify", function () {
      assert.equal(
        chooseDetectedKey({
          readerItemKey: null,
          selectedKeys: ["ATTACH1"],
          parentOf: (key) => (key === "ATTACH1" ? PAPER : ""),
        }),
        PAPER,
        "the PDF attachment attributes to its parent item",
      );
      assert.isNull(
        chooseDetectedKey({
          readerItemKey: null,
          selectedKeys: ["NOTE1"],
          parentOf: () => "",
        }),
        "a note selection is not a session's task",
      );
    });

    it("nothing to detect is null — the task row stays free text", function () {
      assert.isNull(
        chooseDetectedKey({
          readerItemKey: null,
          selectedKeys: [],
          parentOf: () => "",
        }),
      );
    });
  });

  // ----------------------------------------------------------------
  // The service: adoption & the record path (FR-7 acceptance)
  // ----------------------------------------------------------------

  describe("auto-detect at session start (the #12 acceptance)", function () {
    it("a focus session started while reading is attributed without typing", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({
        dir: TEST_DIR,
        detectActiveItemKey: () => PAPER,
        resolveItemSnapshot: async () => PAPER_SNAPSHOT,
      }).attach(timer);
      try {
        timer.start(); // the reader is on PAPER — no typing anywhere
        await service.lastAutoDetect;
        run(clock, 25); // the focus completes
        await service.flush();
        const records = await monthRecords();
        assert.equal(records[0]?.itemTitle, "A Survey on Flip Distance");
        assert.equal(records[0]?.itemId, PAPER);
        assert.equal(records[0]?.collectionName, "Computational Geometry");
        assert.equal(records[0]?.collectionId, "CG1");
        assert.equal(records[0]?.note, "", "no free-text note was typed");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("free text is intent — detection never stomps a typed task", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({
        dir: TEST_DIR,
        detectActiveItemKey: () => PAPER,
        resolveItemSnapshot: async () => PAPER_SNAPSHOT,
      }).attach(timer);
      try {
        service.currentTask = "grant proposal writing";
        timer.start();
        await service.lastAutoDetect;
        run(clock, 25);
        await service.flush();
        const records = await monthRecords();
        assert.equal(records[0]?.itemTitle, "", "free text won");
        assert.equal(records[0]?.note, "grant proposal writing");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("a manual link is intent — a later detection does not replace it", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({
        dir: TEST_DIR,
        detectActiveItemKey: () => BOOK,
        resolveItemSnapshot: async (key) =>
          key === BOOK ? snapshotFor(BOOK, "Another Book") : PAPER_SNAPSHOT,
      }).attach(timer);
      try {
        assert.isTrue(await service.linkItem(BOOK), "the manual pick");
        timer.start(); // the reader moved to another paper — irrelevant
        await service.lastAutoDetect;
        run(clock, 25);
        await service.flush();
        const records = await monthRecords();
        assert.equal(records[0]?.itemId, BOOK, "the manual link kept");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("a stale auto link yields to what the reader is on now", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      let detected = PAPER;
      const service = new SessionService({
        dir: TEST_DIR,
        detectActiveItemKey: () => detected,
        resolveItemSnapshot: async (key) =>
          key === PAPER ? PAPER_SNAPSHOT : snapshotFor(BOOK, "Another Book"),
      }).attach(timer);
      try {
        timer.start(); // first session: attributed to PAPER
        await service.lastAutoDetect;
        assert.equal(service.currentLink?.itemId, PAPER);
        run(clock, 25); // focus 1 completes → the break auto-starts
        // The user now reads BOOK before the next focus begins.
        detected = BOOK;
        run(clock, 5); // the break ends → focus 2 enters paused — detection runs
        await service.lastAutoDetect;
        assert.equal(
          service.currentLink?.itemId,
          BOOK,
          "the auto link follows the reader",
        );
        timer.resume();
        run(clock, 25);
        await service.flush();
        const records = await monthRecords();
        const focus = records.filter((record) => record.type === "focus");
        assert.deepEqual(
          focus.map((record) => record.itemId),
          [PAPER, BOOK],
          "session 1 kept its item; session 2 follows the reader",
        );
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  describe("the manual link surface", function () {
    it("linkItem resolves and freezes; a bad key changes nothing", async function () {
      const service = new SessionService({
        dir: TEST_DIR,
        resolveItemSnapshot: async (key) =>
          key === PAPER ? PAPER_SNAPSHOT : null,
      });
      assert.isFalse(await service.linkItem("MISSING9"));
      assert.isNull(service.currentLink);
      assert.isTrue(await service.linkItem(PAPER));
      assert.equal(service.currentLink?.itemTitle, "A Survey on Flip Distance");
      service.clearLink();
      assert.isNull(service.currentLink);
    });

    it("linkCollection carries the project without a task item", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = new SessionService({ dir: TEST_DIR }).attach(timer);
      try {
        service.linkCollection({ key: "ADM1", name: "Admin Work" });
        timer.start();
        run(clock, 25);
        await service.flush();
        const records = await monthRecords();
        assert.equal(records[0]?.itemTitle, "");
        assert.equal(records[0]?.collectionId, "ADM1");
        assert.equal(records[0]?.collectionName, "Admin Work");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  // ----------------------------------------------------------------
  // The popover's task-row picker
  // ----------------------------------------------------------------

  describe("the popover's task-row picker (scratch DOM, scripted sinks)", function () {
    let win: _ZoteroTypes.MainWindow;
    let doc: Document;

    before(function () {
      const windows = Zotero.getMainWindows();
      assert.isAtLeast(windows.length, 1, "no main window found");
      win = windows[0];
      doc = win.document;
    });

    function createXULElement(name: string): Element {
      const factory = (
        doc as Document & { createXULElement?: (tag: string) => Element }
      ).createXULElement;
      assert.isFunction(factory, "createXULElement unavailable");
      return factory!.call(doc, name);
    }

    /** A scripted sink: the link state and every call recorded. */
    class ScriptedSink implements TaskRowSink {
      currentTask = "";
      tags: string[] = [];
      private link: LinkedItemSnapshot | null = null;
      readonly linked: Array<{ kind: "item" | "collection"; key: string }> = [];
      linkFailures = new Set<string>();
      private clearCount = 0;

      get currentLink(): LinkedItemSnapshot | null {
        return this.link;
      }

      get currentTags(): readonly string[] {
        return this.tags;
      }

      async linkItem(key: string): Promise<boolean> {
        this.linked.push({ kind: "item", key });
        if (this.linkFailures.has(key)) {
          return false;
        }
        this.link = snapshotFor(key, `Title of ${key}`);
        return true;
      }

      linkCollection(collection: { key: string; name: string }): void {
        this.linked.push({ kind: "collection", key: collection.key });
        this.link = snapshotFor("", "", collection.key, collection.name);
      }

      clearLink(): void {
        this.clearCount += 1;
        this.link = null;
      }

      setTags(tags: readonly string[]): void {
        this.tags = [...tags];
      }

      async suggestTags(): Promise<string[]> {
        return [];
      }

      markNextSessionBroken(): void {}

      get clears(): number {
        return this.clearCount;
      }

      /** Force a link state, as if adopted earlier. */
      adopt(link: LinkedItemSnapshot): void {
        this.link = link;
      }
    }

    function type(input: HTMLInputElement, value: string): void {
      input.value = value;
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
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

    it("renders the hint, searches, and adopts an item row on click", async function () {
      const host = createXULElement("vbox");
      doc.documentElement!.appendChild(host);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const sink = new ScriptedSink();
      const popover = createTimerPopover({
        win,
        timer,
        session: sink,
        searchCandidates: async (query) =>
          query.toLowerCase().includes("flip")
            ? [{ kind: "item", key: PAPER, title: "A Survey on Flip Distance" }]
            : [],
      });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const input = panel.querySelector(
          ".flow-task-input",
        ) as HTMLInputElement;

        // Focus opens the picker with the hint (empty query, nothing
        // typed). The synthetic focus event covers the headless case:
        // a window without OS focus dispatches none on the Zotero 11
        // base (the popover also listens for pointerdown).
        input.dispatchEvent(new win.Event("focus"));
        await new Promise((resolve) => win.setTimeout(resolve, 260));
        assert.isFalse(
          panel.querySelector(".flow-task-picker")?.hasAttribute("hidden"),
          "the picker opened on focus",
        );
        assert.match(
          panel.querySelector(".flow-task-candidate-hint")?.textContent ?? "",
          new RegExp(getString("task-picker-hint"), "i"),
        );

        // Typing searches (the debounce passes) and renders the row.
        type(input, "flip");
        await new Promise((resolve) => win.setTimeout(resolve, 260));
        const row = panel.querySelector(
          '[data-flow-candidate="0"]',
        ) as HTMLElement;
        assert.equal(row.textContent, "A Survey on Flip Distance");

        // Pointerdown adopts: focus stays, the link lands, the display
        // is the frozen title and the free-text task reset.
        row.dispatchEvent(
          new win.MouseEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
          }),
        );
        await new Promise((resolve) => win.setTimeout(resolve, 20));
        assert.deepEqual(sink.linked, [{ kind: "item", key: PAPER }]);
        assert.equal(input.value, "Title of " + PAPER);
        assert.equal(sink.currentTask, "");
        assert.equal(
          (panel.querySelector(".flow-task-row") as HTMLElement).getAttribute(
            "data-flow-linked",
          ),
          "true",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("ArrowDown walks the list; Enter adopts the active row", async function () {
      const host = createXULElement("vbox");
      doc.documentElement!.appendChild(host);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const sink = new ScriptedSink();
      const popover = createTimerPopover({
        win,
        timer,
        session: sink,
        searchCandidates: async () => [
          { kind: "item", key: "ONE11111", title: "First Paper" },
          { kind: "collection", key: "COLL2222", title: "Project X" },
        ],
      });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const input = panel.querySelector(
          ".flow-task-input",
        ) as HTMLInputElement;
        input.focus();
        type(input, "x");
        await new Promise((resolve) => win.setTimeout(resolve, 260));
        const rows = panel.querySelectorAll("[data-flow-candidate]");
        assert.lengthOf(rows, 2);

        // Arrows walk without wrap-loss; Enter adopts row 1.
        keydown(input, "ArrowDown");
        assert.equal(
          panel
            .querySelector("[data-flow-active='true']")
            ?.getAttribute("data-flow-candidate"),
          "0",
        );
        keydown(input, "ArrowDown");
        keydown(input, "Enter");
        await new Promise((resolve) => win.setTimeout(resolve, 20));
        assert.deepEqual(sink.linked, [
          { kind: "collection", key: "COLL2222" },
        ]);
        assert.equal(input.value, "Project X");
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("Esc closes the picker alone — the popover stays open", async function () {
      const host = createXULElement("vbox");
      doc.documentElement!.appendChild(host);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const sink = new ScriptedSink();
      const popover = createTimerPopover({
        win,
        timer,
        session: sink,
        searchCandidates: async () => [],
      });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const input = panel.querySelector(
          ".flow-task-input",
        ) as HTMLInputElement;
        input.dispatchEvent(new win.Event("focus"));
        assert.isFalse(
          panel.querySelector(".flow-task-picker")?.hasAttribute("hidden"),
        );
        keydown(input, "Escape");
        assert.isTrue(
          panel.querySelector(".flow-task-picker")?.hasAttribute("hidden"),
          "the picker closed",
        );
        assert.isTrue(popover.isOpen(), "the popover itself stays open");
        assert.equal(
          doc.querySelector(".flow-popover"),
          panel,
          "Esc never closed the panel",
        );
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("the clear affordance drops the link; typing over a link does too", async function () {
      const host = createXULElement("vbox");
      doc.documentElement!.appendChild(host);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const sink = new ScriptedSink();
      sink.adopt(snapshotFor(PAPER, "A Survey on Flip Distance"));
      const popover = createTimerPopover({
        win,
        timer,
        session: sink,
        searchCandidates: async () => [],
      });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const input = panel.querySelector(
          ".flow-task-input",
        ) as HTMLInputElement;
        assert.equal(input.value, "A Survey on Flip Distance");
        const row = panel.querySelector(".flow-task-row") as HTMLElement;
        assert.equal(row.getAttribute("data-flow-linked"), "true");

        // The clear button: link drops, free text (empty) remains.
        const clear = panel.querySelector(
          ".flow-task-clear",
        ) as HTMLButtonElement;
        clear.click();
        assert.equal(sink.clears, 1);
        assert.equal(row.hasAttribute("data-flow-linked"), false);
        assert.equal(input.value, "");

        // Typing over a re-adopted link clears it as free-text intent.
        sink.adopt(snapshotFor(PAPER, "A Survey on Flip Distance"));
        type(input, "my own words");
        assert.equal(sink.clears, 2);
        assert.equal(sink.currentTask, "my own words");
        assert.isNull(sink.currentLink);
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });

    it("an unresolvable item key keeps the free-text task", async function () {
      const host = createXULElement("vbox");
      doc.documentElement!.appendChild(host);
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const chip = createTimerChip({ doc, timer, host });
      const sink = new ScriptedSink();
      sink.linkFailures.add(PAPER);
      const popover = createTimerPopover({
        win,
        timer,
        session: sink,
        searchCandidates: async () => [
          { kind: "item", key: PAPER, title: "A Survey on Flip Distance" },
        ],
      });
      try {
        popover.open(chip!.button);
        const panel = doc.querySelector(".flow-popover") as HTMLElement;
        const input = panel.querySelector(
          ".flow-task-input",
        ) as HTMLInputElement;
        type(input, "flip");
        await new Promise((resolve) => win.setTimeout(resolve, 260));
        const row = panel.querySelector(
          '[data-flow-candidate="0"]',
        ) as HTMLElement;
        row.dispatchEvent(
          new win.MouseEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
          }),
        );
        await new Promise((resolve) => win.setTimeout(resolve, 20));
        assert.equal(input.value, "flip", "the typed text survives");
        assert.isNull(sink.currentLink);
      } finally {
        popover.destroy();
        chip?.destroy();
        timer.dispose();
        host.remove();
      }
    });
  });
});

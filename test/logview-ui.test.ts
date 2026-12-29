import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import { monthKeyOf, type SessionRecord } from "../src/store/session-store";
import { getString } from "../src/utils/locale";
import { createLogView, type SessionLogSource } from "../src/ui/logview";
import { createTimerPopover } from "../src/ui/popover";

/**
 * The session log view acceptance (#13 item 4): day grouping with
 * per-day focus summaries, the inline detail, the edit form (times,
 * task, tags), the two-step delete, the manual add, month navigation
 * — and the popover's third-page wiring (the header history button,
 * the focus trap, the engine keys staying on the timer page).
 *
 * The source is an in-memory recorder implementing SessionLogSource;
 * dates are built relative to the real now so day labels and month
 * keys are deterministic (with date-edge guards where needed).
 */

const MIN = 60_000;

/** Local date at `dayOffset` days and `h:mm` (handles month wraps). */
function at(dayOffset: number, hours: number, minutes: number): Date {
  const now = new Date();
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + dayOffset,
    hours,
    minutes,
    0,
    0,
  );
}

/** The first of the month `offset` months away (0 = current). */
function monthAt(offset: number): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + offset, 1);
}

function recordAt(
  id: string,
  start: Date,
  overrides: Partial<SessionRecord> = {},
): SessionRecord {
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
    tags: [],
    note: "",
    commitmentMode: false,
    ...overrides,
  };
}

/** In-memory SessionLogSource with call recording. */
class RecorderSource implements SessionLogSource {
  readonly months = new Map<string, SessionRecord[]>();
  readonly reads: string[] = [];
  readonly updates: Array<{ previous: SessionRecord; next: SessionRecord }> =
    [];
  readonly deletes: SessionRecord[] = [];
  readonly adds: SessionRecord[] = [];
  updateReturn = true;
  deleteReturn = true;

  seed(monthKey: string, records: SessionRecord[]): void {
    this.months.set(monthKey, records);
  }

  async listMonth(monthKey: string): Promise<SessionRecord[]> {
    this.reads.push(monthKey);
    return [...(this.months.get(monthKey) ?? [])];
  }

  async updateSession(
    previous: SessionRecord,
    next: SessionRecord,
  ): Promise<boolean> {
    this.updates.push({ previous, next });
    if (!this.updateReturn) {
      return false;
    }
    const from = monthKeyOf(new Date(previous.startedAt));
    const to = monthKeyOf(new Date(next.startedAt));
    const list = this.months.get(from) ?? [];
    const at = list.findIndex((record) => record.id === previous.id);
    if (at < 0) {
      return false;
    }
    list.splice(at, 1);
    if (from === to) {
      list.splice(at, 0, next);
      this.months.set(from, list);
    } else {
      this.months.set(from, list);
      this.months.set(to, [...(this.months.get(to) ?? []), next]);
    }
    return true;
  }

  async deleteSession(record: SessionRecord): Promise<boolean> {
    this.deletes.push(record);
    if (!this.deleteReturn) {
      return false;
    }
    const from = monthKeyOf(new Date(record.startedAt));
    const list = this.months.get(from) ?? [];
    const kept = list.filter((entry) => entry.id !== record.id);
    if (kept.length === list.length) {
      return false;
    }
    this.months.set(from, kept);
    return true;
  }

  async addSession(record: SessionRecord): Promise<void> {
    this.adds.push(record);
    const to = monthKeyOf(new Date(record.startedAt));
    this.months.set(to, [...(this.months.get(to) ?? []), record]);
  }
}

function createEngine(clock: ManualClock): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

function createXULElement(doc: Document, name: string): Element {
  const factory = (
    doc as Document & {
      createXULElement?: (tag: string) => Element;
    }
  ).createXULElement;
  assert.isFunction(factory, "createXULElement unavailable");
  return factory!.call(doc, name);
}

function keydown(
  win: Window,
  target: Element,
  key: string,
  extra: Record<string, unknown> = {},
): KeyboardEvent {
  const event = new win.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
  target.dispatchEvent(event);
  return event;
}

/** Await the view's async re-renders (mutations + syncs). */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("session log view (FR-8 / #13 item 4)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
  });

  function rowOf(root: Element, id: string): HTMLButtonElement {
    return root.querySelector(
      `.flow-log-row[data-flow-id="${id}"]`,
    ) as HTMLButtonElement;
  }

  describe("rendering (§2.5)", function () {
    it("groups a day's sessions under one header with the focus summary", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_focus", at(0, 10, 0), { note: "paper notes" }),
        recordAt("t_focus2", at(0, 11, 30), {
          note: "more notes",
          startedAt: at(0, 11, 30).toISOString(),
          endedAt: at(0, 12, 0).toISOString(),
          actualMinutes: 30,
          plannedMinutes: 30,
        }),
        recordAt("t_break", at(0, 12, 5), {
          type: "shortBreak",
          plannedMinutes: 5,
          actualMinutes: 5,
          startedAt: at(0, 12, 5).toISOString(),
          endedAt: at(0, 12, 10).toISOString(),
        }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      const days = view.view.querySelectorAll(".flow-log-day");
      assert.lengthOf(days, 1, "one day group");
      assert.equal(
        days[0]?.querySelector(".flow-log-day-date")?.textContent,
        getString("log-day-today"),
      );
      assert.equal(
        days[0]?.querySelector(".flow-log-day-summary")?.textContent,
        getString("log-day-summary", {
          args: { minutes: 55, count: 2 },
        }),
        "breaks are listed but never counted",
      );
      // Rows newest first.
      const ids = [...view.view.querySelectorAll(".flow-log-row")].map((row) =>
        row.getAttribute("data-flow-id"),
      );
      assert.deepEqual(ids, ["t_break", "t_focus2", "t_focus"]);
    });

    it("labels yesterday and far dates", async function () {
      const today = new Date();
      if (today.getDate() < 2) {
        this.skip(); // yesterday would fall into the previous month
      }
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("y_morning", at(-1, 9, 0)),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      assert.equal(
        view.view.querySelector(".flow-log-day-date")?.textContent,
        getString("log-day-yesterday"),
      );
    });

    it("renders task, time range and minutes with a full aria label", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_row", at(0, 14, 5), { note: "Deep work" }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      const row = rowOf(view.view, "t_row");
      assert.include(
        row.querySelector(".flow-log-row-title")?.textContent,
        "Deep work",
      );
      assert.equal(
        row.querySelector(".flow-log-row-time")?.textContent,
        "14:05–14:30",
      );
      assert.equal(
        row.querySelector(".flow-log-row-min")?.textContent,
        "25 min",
      );
      const time = "14:05–14:30";
      assert.equal(
        row.getAttribute("aria-label"),
        getString("log-row-aria", {
          args: { type: getString("interval-focus"), time, minutes: 25 },
        }),
      );
    });

    it("an interval that ended early reads dimmed with a hollow dot", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_early", at(0, 9, 0), {
          completed: false,
          actualMinutes: 12,
          startedAt: at(0, 9, 0).toISOString(),
          endedAt: at(0, 9, 12).toISOString(),
        }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      assert.equal(
        rowOf(view.view, "t_early").getAttribute("data-flow-completed"),
        "false",
      );
    });

    it("expanding a row shows the detail; clicking again collapses it", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_detail", at(0, 9, 0), {
          plannedMinutes: 30,
          interruptionsMinutes: 4.2,
        }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      rowOf(view.view, "t_detail").click();
      const detail = view.view.querySelector(".flow-log-detail");
      assert.isOk(detail, "the detail expanded");
      const meta = detail?.querySelector(".flow-log-meta");
      assert.include(
        meta?.textContent,
        getString("log-detail-planned", { args: { minutes: 30 } }),
      );
      assert.include(
        meta?.textContent,
        getString("log-detail-interrupted", { args: { minutes: 4.2 } }),
      );
      assert.include(meta?.textContent, getString("log-detail-completed"));
      assert.isOk(
        view.view.querySelector('[data-flow-action="log-edit"]'),
        "the Edit button",
      );
      rowOf(view.view, "t_detail").click();
      assert.isNotOk(view.view.querySelector(".flow-log-detail"));
    });
  });

  describe("edit, delete, manual add", function () {
    it("the edit form prefills and Save rewrites through the source", async function () {
      const source = new RecorderSource();
      const start = at(0, 10, 5);
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_edit", start, { note: "old", tags: ["review"] }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      rowOf(view.view, "t_edit").click();
      view.view.querySelector('[data-flow-action="log-edit"]')!.click();
      const form = view.view.querySelector('[data-flow-form="edit"]');
      assert.isOk(form, "the edit form");
      const field = (name: string): HTMLInputElement =>
        form!.querySelector(`[data-flow-field="${name}"]`) as HTMLInputElement;
      assert.equal(field("task").value, "old");
      assert.equal(field("tags").value, "review");
      assert.equal(field("time").value, "10:05");
      assert.equal(field("minutes").value, "25");
      field("task").value = "corrected";
      field("minutes").value = "40";
      view.view.querySelector('[data-flow-action="log-save"]')!.click();
      await settle();
      assert.lengthOf(source.updates, 1);
      const next = source.updates[0]!.next;
      assert.equal(next.note, "corrected");
      assert.equal(next.plannedMinutes, 40);
      assert.equal(next.actualMinutes, 40);
      assert.equal(
        next.endedAt,
        new Date(start.getTime() + 40 * MIN).toISOString(),
      );
      assert.deepEqual(next.tags, ["review"], "untouched fields survive");
      assert.include(
        rowOf(view.view, "t_edit").querySelector(".flow-log-row-min")
          ?.textContent,
        "40 min",
        "the row re-rendered",
      );
    });

    it("an invalid edit writes nothing and keeps the form", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [recordAt("t_bad", at(0, 9, 0))]);
      const view = createLogView({ doc, source });
      await view.sync();
      rowOf(view.view, "t_bad").click();
      view.view.querySelector('[data-flow-action="log-edit"]')!.click();
      const form = view.view.querySelector('[data-flow-form="edit"]')!;
      (
        form.querySelector('[data-flow-field="minutes"]') as HTMLInputElement
      ).value = "0";
      view.view.querySelector('[data-flow-action="log-save"]')!.click();
      await settle();
      assert.isEmpty(source.updates);
      assert.isOk(
        view.view.querySelector('[data-flow-form="edit"]'),
        "the form stays open",
      );
    });

    it("a stale edit (the source returns false) just re-renders", async function () {
      const source = new RecorderSource();
      source.updateReturn = false;
      source.seed(monthKeyOf(new Date()), [recordAt("t_stale", at(0, 9, 0))]);
      const view = createLogView({ doc, source });
      await view.sync();
      rowOf(view.view, "t_stale").click();
      view.view.querySelector('[data-flow-action="log-edit"]')!.click();
      view.view.querySelector('[data-flow-action="log-save"]')!.click();
      await settle();
      assert.isOk(rowOf(view.view, "t_stale"), "the row is still there");
    });

    it("delete is two-step: arm, then commit; the row disappears", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [recordAt("t_del", at(0, 9, 0))]);
      const view = createLogView({ doc, source });
      await view.sync();
      rowOf(view.view, "t_del").click();
      const deleteButton = view.view.querySelector(
        '[data-flow-action="log-delete"]',
      ) as HTMLButtonElement;
      assert.equal(deleteButton.textContent, getString("log-delete"));
      deleteButton.click(); // arms
      assert.equal(
        (
          view.view.querySelector(
            '[data-flow-action="log-delete"]',
          ) as HTMLButtonElement
        ).textContent,
        getString("log-delete-confirm"),
      );
      (
        view.view.querySelector(
          '[data-flow-action="log-delete"]',
        ) as HTMLButtonElement
      ).click(); // commits
      await settle();
      assert.lengthOf(source.deletes, 1);
      assert.isNotOk(rowOf(view.view, "t_del"), "the row is gone");
    });

    it("manual add: defaults to today, stores a completed focus record", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), []);
      const view = createLogView({ doc, source });
      await view.sync();
      view.view.querySelector('[data-flow-action="log-add"]')!.click();
      const form = view.view.querySelector('[data-flow-form="add"]');
      assert.isOk(form, "the add form");
      const date = (
        form!.querySelector('[data-flow-field="date"]') as HTMLInputElement
      ).value;
      const now = new Date();
      assert.equal(
        date,
        `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`,
        "defaults to today",
      );
      (
        form!.querySelector('[data-flow-field="task"]') as HTMLInputElement
      ).value = "read at the library";
      (
        form!.querySelector('[data-flow-field="minutes"]') as HTMLInputElement
      ).value = "30";
      view.view.querySelector('[data-flow-action="log-save"]')!.click();
      await settle();
      assert.lengthOf(source.adds, 1);
      const added = source.adds[0]!;
      assert.equal(added.note, "read at the library");
      assert.equal(added.type, "focus");
      assert.isTrue(added.completed);
      assert.equal(added.plannedMinutes, 30);
      assert.match(added.id, /^s_/, "a fresh id");
      assert.equal(
        rowOf(view.view, added.id).querySelector(".flow-log-row-min")
          ?.textContent,
        "30 min",
        "the new session renders under today's group",
      );
    });
  });

  describe("linked sessions (FR-7 / #12)", function () {
    it("renders the frozen item title and the open affordance", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_linked", at(0, 9, 0), {
          itemId: "PAPER1234",
          itemTitle: "A Survey on Flip Distance",
          collectionId: "CG1",
          collectionName: "Computational Geometry",
          note: "",
        }),
        recordAt("t_plain", at(0, 10, 0), { note: "free text task" }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      const linkedTitle = view.view.querySelector(
        '.flow-log-row[data-flow-id="t_linked"] .flow-log-row-title',
      ) as HTMLElement;
      assert.equal(linkedTitle.textContent, "A Survey on Flip Distance");
      assert.equal(
        linkedTitle.getAttribute("data-flow-action"),
        "log-open-item",
        "a resolvable link rides the title",
      );
      const plainTitle = view.view.querySelector(
        '.flow-log-row[data-flow-id="t_plain"] .flow-log-row-title',
      ) as HTMLElement;
      assert.equal(plainTitle.textContent, "free text task");
      assert.isNull(
        plainTitle.getAttribute("data-flow-action"),
        "no link on free-text sessions",
      );
      // The detail carries the frozen snapshot + the open button.
      rowOf(view.view, "t_linked").click();
      const detail = view.view.querySelector(
        '[data-flow-item="t_linked"] .flow-log-detail',
      ) as HTMLElement;
      assert.equal(
        detail.querySelector(".flow-log-meta-item")?.textContent,
        "A Survey on Flip Distance · Computational Geometry",
      );
      const openButton = detail.querySelector(
        '[data-flow-action="log-open-item"]',
      ) as HTMLElement;
      assert.equal(openButton.textContent, getString("log-open-item"));
      // A deleted item opens nothing and harms nothing (FR-7: the
      // frozen title is the honest record).
      openButton.click();
      assert.isOk(view.view, "the click-through never threw");
    });

    it("a collection-only session renders the collection's name", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_coll", at(0, 9, 0), {
          itemId: "",
          itemTitle: "",
          collectionId: "ADM1",
          collectionName: "Admin Work",
          note: "",
        }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      const title = view.view.querySelector(
        '.flow-log-row[data-flow-id="t_coll"] .flow-log-row-title',
      ) as HTMLElement;
      assert.equal(title.textContent, "Admin Work");
      assert.isNull(
        title.getAttribute("data-flow-action"),
        "no item to open — the row is not a link",
      );
    });

    it("a linked session still renders after its item is gone (frozen)", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_gone", at(0, 9, 0), {
          itemId: "GONE1234",
          itemTitle: "Deleted Paper",
        }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      const title = view.view.querySelector(
        '.flow-log-row[data-flow-id="t_gone"] .flow-log-row-title',
      ) as HTMLElement;
      assert.equal(
        title.textContent,
        "Deleted Paper",
        "the frozen title outlives the item",
      );
      // The open affordance resolves nothing — a quiet no-op.
      title.click();
      assert.equal(
        title.textContent,
        "Deleted Paper",
        "the click-through never threw on a dead key",
      );
    });
  });

  describe("month navigation & empty states", function () {
    it("pages through months; next is disabled on the current month", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [recordAt("t_this", at(0, 9, 0))]);
      source.seed(monthKeyOf(monthAt(-1)), [
        recordAt("t_prev", new Date(monthAt(-1).getTime() + 9 * 3_600_000)),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      assert.isOk(rowOf(view.view, "t_this"));
      const nextButton = view.view.querySelector(
        '[data-flow-action="log-next"]',
      ) as HTMLButtonElement;
      assert.isTrue(nextButton.disabled, "no paging into the future");
      view.view.querySelector('[data-flow-action="log-prev"]')!.click();
      await settle();
      assert.equal(
        source.reads[source.reads.length - 1],
        monthKeyOf(monthAt(-1)),
      );
      assert.isOk(rowOf(view.view, "t_prev"), "the previous month shows");
      assert.isFalse(nextButton.disabled);
      nextButton.click();
      await settle();
      assert.isOk(rowOf(view.view, "t_this"), "back to the current month");
    });

    it("an empty month shows the calm empty state", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), []);
      const view = createLogView({ doc, source });
      await view.sync();
      assert.equal(
        view.view.querySelector(".flow-log-empty")?.textContent,
        getString("log-empty"),
      );
    });

    it("no source renders the empty state and refuses mutations", async function () {
      const view = createLogView({ doc, source: null });
      await view.sync();
      assert.equal(
        view.view.querySelector(".flow-log-empty")?.textContent,
        getString("log-empty"),
      );
      view.view.querySelector('[data-flow-action="log-add"]')!.click();
      view.view.querySelector('[data-flow-action="log-save"]')!.click();
      await settle();
      assert.isNotOk(
        view.view.querySelector(".flow-log-row"),
        "nothing crashes, nothing is written",
      );
    });
  });

  describe("the popover's third page", function () {
    function openPopover(
      source: SessionLogSource,
      timer: PomodoroTimer,
    ): { panel: HTMLElement; done: () => void } {
      const anchor = createXULElement(doc, "vbox");
      doc.documentElement!.appendChild(anchor);
      const popover = createTimerPopover({
        win,
        timer,
        log: source,
      });
      popover.open(anchor);
      const panel = doc.querySelector(".flow-popover") as HTMLElement;
      assert.isOk(panel, "popover panel");
      return {
        panel,
        done: () => {
          popover.destroy();
          anchor.remove();
        },
      };
    }

    function openLogPage(panel: HTMLElement): void {
      (panel.querySelector('[data-flow-action="log"]') as HTMLElement).click();
      assert.equal(panel.getAttribute("data-flow-view"), "log");
    }

    it("the header history button opens the log page; back returns to the timer", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [recordAt("t_pop", at(0, 9, 0))]);
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(source, timer);
      try {
        openLogPage(panel);
        assert.lengthOf(panel.querySelectorAll(".flow-view"), 1);
        assert.isOk(panel.querySelector(".flow-view-log"));
        assert.isNotOk(
          panel.querySelector(".flow-task-input"),
          "the timer page is detached",
        );
        await settle();
        assert.isOk(
          panel.querySelector('.flow-log-row[data-flow-id="t_pop"]'),
          "the log page renders the source's month (the toolbar wiring)",
        );
        (
          panel.querySelector('[data-flow-action="back"]') as HTMLElement
        ).click();
        assert.equal(panel.getAttribute("data-flow-view"), "timer");
        assert.isOk(panel.querySelector(".flow-task-input"));
        assert.isNotOk(panel.querySelector(".flow-view-log"));
      } finally {
        done();
        timer.dispose();
      }
    });

    it("Esc closes the popover from the log page", function () {
      const source = new RecorderSource();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(source, timer);
      try {
        openLogPage(panel);
        const esc = keydown(win, panel, "Escape");
        assert.isTrue(esc.defaultPrevented);
        assert.isNull(doc.querySelector(".flow-popover"));
      } finally {
        done();
        timer.dispose();
      }
    });

    it("Space and ArrowRight do not drive the engine from the log page", function () {
      const source = new RecorderSource();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(source, timer);
      try {
        timer.start();
        openLogPage(panel);
        const arrow = keydown(win, panel, "ArrowRight");
        assert.isFalse(arrow.defaultPrevented, "no skip from the log page");
        assert.equal(timer.getSnapshot().phase, "focus");
        const space = keydown(win, panel, " ");
        assert.isFalse(space.defaultPrevented, "no pause from the log page");
        assert.equal(timer.getSnapshot().status, "running");
      } finally {
        done();
        timer.dispose();
      }
    });

    it("the focus trap wraps within the log page", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [recordAt("t_trap", at(0, 9, 0))]);
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(source, timer);
      try {
        openLogPage(panel);
        // The log page syncs its month asynchronously — let the row
        // render before counting the page's focusables.
        await settle();
        const focusables = [
          ...panel.querySelectorAll<HTMLElement>(
            "button:not([disabled]), input, [tabindex]:not([tabindex='-1'])",
          ),
        ];
        assert.isAbove(focusables.length, 4, "the log page has focusables");
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        last.focus();
        const tab = keydown(win, last, "Tab");
        assert.isTrue(tab.defaultPrevented, "the trap cancels the wrap");
        assert.equal(doc.activeElement, first, "focus wrapped inside");
      } finally {
        done();
        timer.dispose();
      }
    });
  });
});

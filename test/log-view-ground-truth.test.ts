import "./globals";
import { assert } from "chai";
import { getPref, setPref } from "../src/store/prefs";
import { monthKeyOf, type SessionRecord } from "../src/store/session-store";
import { getString } from "../src/utils/locale";
import { createLogView, type SessionLogSource } from "../src/ui/logview";

/**
 * The session log's ground-truth fixes (#49, #50, #51, #52): the edit
 * form edits the measured duration and never inflates an ended-early
 * session, day groups honor `dayStartHour`, the broken outcome carries
 * a label, and a linked session's note is shown in the detail. A small
 * in-memory source keeps the large log-view suite untouched.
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
  readonly updates: Array<{ previous: SessionRecord; next: SessionRecord }> =
    [];

  seed(monthKey: string, records: SessionRecord[]): void {
    this.months.set(monthKey, records);
  }

  async listMonth(monthKey: string): Promise<SessionRecord[]> {
    return [...(this.months.get(monthKey) ?? [])];
  }

  async updateSession(
    previous: SessionRecord,
    next: SessionRecord,
  ): Promise<boolean> {
    this.updates.push({ previous, next });
    const list = this.months.get(monthKeyOf(new Date(previous.startedAt)));
    const at = list?.findIndex((record) => record.id === previous.id) ?? -1;
    if (at >= 0 && list) {
      list.splice(at, 1, next);
    }
    return true;
  }

  async deleteSession(): Promise<boolean> {
    return true;
  }

  async addSession(record: SessionRecord): Promise<void> {
    const to = monthKeyOf(new Date(record.startedAt));
    this.months.set(to, [...(this.months.get(to) ?? []), record]);
  }
}

const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

describe("session log — ground-truth fixes (#49, #50, #51, #52)", function () {
  let doc: Document;

  before(function () {
    doc = Zotero.getMainWindows()[0].document;
  });

  function rowOf(root: Element, id: string): HTMLButtonElement {
    return root.querySelector(
      `.flow-log-row[data-flow-id="${id}"]`,
    ) as HTMLButtonElement;
  }

  function openEdit(view: HTMLElement, id: string): HTMLElement {
    rowOf(view, id).click();
    view.querySelector('[data-flow-action="log-edit"]')!.click();
    return view.querySelector('[data-flow-form="edit"]')!;
  }

  function field(form: Element, name: string): HTMLInputElement {
    return form.querySelector(
      `[data-flow-field="${name}"]`,
    ) as HTMLInputElement;
  }

  describe("the edit form edits the measured duration (#49)", function () {
    it("a note-only edit of an ended-early session keeps its measured time and its plan", async function () {
      const source = new RecorderSource();
      const start = at(0, 9, 0);
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_early", start, {
          completed: false,
          plannedMinutes: 25,
          actualMinutes: 12,
          endedAt: new Date(start.getTime() + 12 * MIN).toISOString(),
        }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      const form = openEdit(view.view, "t_early");
      assert.equal(
        field(form, "minutes").value,
        "12",
        "the field shows the actual duration, not the plan",
      );
      field(form, "task").value = "typo fixed";
      view.view.querySelector('[data-flow-action="log-save"]')!.click();
      await settle();
      assert.lengthOf(source.updates, 1);
      const next = source.updates[0]!.next;
      assert.equal(next.note, "typo fixed");
      assert.equal(next.actualMinutes, 12, "the measured time survives");
      assert.equal(next.plannedMinutes, 25, "the plan survives");
      assert.equal(
        next.endedAt,
        new Date(start.getTime() + 12 * MIN).toISOString(),
        "the end stays start + actual",
      );
    });

    it("a duration edit of an ended-early session changes only the actual time", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_early", at(0, 9, 0), {
          completed: false,
          broken: true,
          actualMinutes: 12,
        }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      const form = openEdit(view.view, "t_early");
      field(form, "minutes").value = "15";
      view.view.querySelector('[data-flow-action="log-save"]')!.click();
      await settle();
      assert.equal(source.updates[0]!.next.actualMinutes, 15);
      assert.equal(
        source.updates[0]!.next.plannedMinutes,
        25,
        "a broken session's plan is history",
      );
    });

    it("a fractional measurement survives an untouched Save", async function () {
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("t_frac", at(0, 11, 0), { actualMinutes: 25.2 }),
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      const form = openEdit(view.view, "t_frac");
      assert.equal(field(form, "minutes").value, "25", "rounded for display");
      view.view.querySelector('[data-flow-action="log-save"]')!.click();
      await settle();
      assert.equal(source.updates[0]!.next.actualMinutes, 25.2);
    });
  });

  it("day groups honor dayStartHour — a 01:00 session joins yesterday's window (#50)", async function () {
    const today = new Date();
    if (today.getDate() < 2 || today.getHours() < 3) {
      this.skip(); // needs yesterday in the same month and a now past the boundary
    }
    const savedDayStart = getPref("dayStartHour");
    try {
      setPref("dayStartHour", 2);
      const source = new RecorderSource();
      source.seed(monthKeyOf(new Date()), [
        recordAt("night_owl", at(0, 1, 0)), // before today's 02:00 boundary
        recordAt("eve", at(-1, 23, 0)), // yesterday evening — same window
        recordAt("morning", at(0, 9, 0)), // today's window
      ]);
      const view = createLogView({ doc, source });
      await view.sync();
      // Headers and items are siblings in the body: walk them in order.
      const order = [
        ...view.view.querySelectorAll(".flow-log-day-date, .flow-log-item"),
      ].map((el) =>
        el.classList.contains("flow-log-day-date")
          ? `day:${el.textContent}`
          : `row:${el.getAttribute("data-flow-item")}`,
      );
      assert.deepEqual(order, [
        `day:${getString("log-day-today")}`,
        "row:morning",
        `day:${getString("log-day-yesterday")}`,
        "row:night_owl",
        "row:eve",
      ]);
    } finally {
      setPref("dayStartHour", savedDayStart);
    }
  });

  it("a broken session's outcome carries a label, never the glyph alone (#51)", async function () {
    const source = new RecorderSource();
    source.seed(monthKeyOf(new Date()), [
      recordAt("t_broken", at(0, 9, 0), {
        completed: false,
        broken: true,
        actualMinutes: 14,
      }),
    ]);
    const view = createLogView({ doc, source });
    await view.sync();
    rowOf(view.view, "t_broken").click();
    const broken = view.view.querySelector(".flow-log-meta-broken");
    assert.isOk(broken, "the broken outcome rendered");
    assert.include(broken!.textContent ?? "", getString("log-detail-broken"));
    // No interactive role nested inside the row button.
    assert.isNull(
      rowOf(view.view, "t_broken").querySelector('[role="link"]'),
      "the row title is plain text inside the button",
    );
  });

  it("a linked session's note rides the detail — the title is the item (#52)", async function () {
    const source = new RecorderSource();
    source.seed(monthKeyOf(new Date()), [
      recordAt("t_linked", at(0, 9, 0), {
        itemId: "ITEM1",
        itemTitle: "A Survey on Flip Distance",
        collectionId: "C1",
        collectionName: "Computational Geometry",
        note: "read the proof of Lemma 3",
      }),
    ]);
    const view = createLogView({ doc, source });
    await view.sync();
    assert.equal(
      rowOf(view.view, "t_linked").querySelector(".flow-log-row-title")
        ?.textContent,
      "A Survey on Flip Distance",
    );
    rowOf(view.view, "t_linked").click();
    assert.equal(
      view.view.querySelector("[data-flow-note]")?.textContent,
      "read the proof of Lemma 3",
    );
    // A free-text session's note is already the title — not repeated.
    source.seed(monthKeyOf(new Date()), [
      recordAt("t_plain", at(0, 9, 0), { note: "Grant proposal" }),
    ]);
    const plain = createLogView({ doc, source });
    await plain.sync();
    rowOf(plain.view, "t_plain").click();
    assert.isNotOk(plain.view.querySelector("[data-flow-note]"));
  });
});

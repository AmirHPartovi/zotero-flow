import type { FluentMessageId } from "../../typings/i10n";
import { openLinkedItem } from "../link/item-link";
import { getDayStartHour, getPref } from "../store/prefs";
import { dayKey } from "../stats/aggregate";
import { computeDayWindow } from "../store/session-service";
import { colorForTag, ensureTagColors, readTagColors } from "../store/tags";
import {
  createSessionId,
  monthKeyOf,
  SESSION_SCHEMA_VERSION,
  type SessionRecord,
  type SessionType,
} from "../store/session-store";
import { getString } from "../utils/locale";
import { htmlEl, icon } from "./dom";

/**
 * The session log view (FR-8 / #13 item 4, UI-UX-DESIGN.md §2.5): the
 * popover's third page. One month at a time behind a month navigator;
 * sessions are grouped by local day, each day header carrying the
 * per-day focus summary (focus minutes · focus sessions — breaks are
 * listed but never counted). A row expands inline — details first
 * (planned, interruptions, outcome), then the edit form (task, tags,
 * start date + time, duration) and a two-step delete. The footer's
 * "add session" form records sessions completed away from Zotero —
 * they count toward the day's totals like any logged focus.
 *
 * Everything flows through the injected `SessionLogSource` — the
 * production `SessionService` satisfies it structurally; the
 * acceptance suite drives an in-memory recorder. Pure DOM + the
 * source, no Zotero APIs, so the same code runs everywhere.
 */

/** The log-view surface of the session service (FR-1 / #13). */
export interface SessionLogSource {
  /** One month's records (`sessions-YYYY-MM`), as stored. */
  listMonth(monthKey: string): Promise<SessionRecord[]>;
  /** Edit one stored record — the atomic rewrite path. */
  updateSession(previous: SessionRecord, next: SessionRecord): Promise<boolean>;
  /** Remove one stored record. */
  deleteSession(record: SessionRecord): Promise<boolean>;
  /** Manually add a record (counts toward the day's totals). */
  addSession(record: SessionRecord): Promise<void>;
}

export interface LogViewUI {
  /** The log view (§2.5) — the popover's third page. */
  readonly view: HTMLElement;
  /** Re-read the visible month and re-render (also after mutations). */
  sync(): Promise<void>;
}

const PHASE_LABEL_KEY: Record<SessionType, FluentMessageId> = {
  focus: "interval-focus",
  shortBreak: "interval-short-break",
  longBreak: "interval-long-break",
};

/**
 * The row's task line (FR-7): the frozen item title — else the linked
 * collection's name — else the free-text note — else the interval type.
 * One definition for the row and for the detail's "is the note already
 * the title?" check (#52).
 */
function rowTitleOf(record: SessionRecord, typeLabel: string): string {
  return (
    record.itemTitle.trim() ||
    (record.collectionId ? record.collectionName.trim() : "") ||
    record.note.trim() ||
    typeLabel
  );
}

/**
 * "Today" / "Yesterday" / the local short date (§2.5) — the day is the
 * one FR-6 boundary (`computeDayWindow`), so a 01:00 session at
 * `dayStartHour` 2 labels as yesterday exactly where the streak counts
 * it (#50).
 */
function dayLabel(date: Date, dayStartHour: number): string {
  const now = new Date();
  const today = computeDayWindow(now, dayStartHour).start;
  const day = computeDayWindow(date, dayStartHour).start;
  const diffDays = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diffDays === 0) {
    return getString("log-day-today");
  }
  if (diffDays === 1) {
    return getString("log-day-yesterday");
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Local `HH:MM` (record timestamps are ISO with local offset). */
function clockOf(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Local `YYYY-MM-DD` for the date input. */
function dateValue(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** One decimal, no trailing `.0` (the record fields' convention). */
function minutesText(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded} min`;
}

/** The first of the month containing `date`. */
function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function previousMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() - 1, 1);
}

function nextMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 1);
}

/** Parse the form's date + time inputs into a local Date (or null). */
function parseDateTime(dateValue: string, timeValue: string): Date | null {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(dateValue) ||
    !/^\d{2}:\d{2}$/.test(timeValue)
  ) {
    return null;
  }
  const [year, month, day] = dateValue.split("-").map(Number);
  const [hours, minutes] = timeValue.split(":").map(Number);
  const date = new Date(year, month - 1, day, hours, minutes, 0, 0);
  if (
    !Number.isFinite(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

/** Duration in minutes: positive, at most one day (or null). */
function parseMinutes(rawValue: string): number | null {
  const value = Number(rawValue);
  if (!Number.isFinite(value) || value <= 0 || value > 24 * 60) {
    return null;
  }
  return Math.round(value * 10) / 10;
}

/** Comma-separated tags, trimmed and de-duplicated in order. */
function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)) {
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

/** The form's field values (null when the input is not usable). */
interface FormValues {
  task: string;
  tags: string;
  start: Date;
  minutes: number;
}

function readForm(form: Element): FormValues | null {
  const field = (name: string): string =>
    (
      form.querySelector(
        `[data-flow-field="${name}"]`,
      ) as HTMLInputElement | null
    )?.value ?? "";
  const start = parseDateTime(field("date"), field("time"));
  const minutes = parseMinutes(field("minutes"));
  if (!start || minutes === null) {
    return null;
  }
  return {
    task: field("task"),
    tags: field("tags"),
    start,
    minutes,
  };
}

/**
 * Build the log view. Pure DOM + the injected source — the popover
 * switches to it with `showView("log")`, which calls `sync()`.
 */
export function createLogView(options: {
  doc: Document;
  source: SessionLogSource | null;
}): LogViewUI {
  const { doc, source } = options;

  /** First of the month being displayed (local time). */
  let monthCursor = startOfMonth(new Date());
  /** The session whose row is expanded (null = collapsed). */
  let openId: string | null = null;
  /** The session being edited (its form replaces the detail). */
  let editingId: string | null = null;
  /** Delete is two-step: the armed row's id. */
  let armedId: string | null = null;
  /** The add form is open. */
  let adding = false;
  /** The displayed month's records (the last sync's read). */
  let records: SessionRecord[] = [];

  // ------------------------------------------------------------------
  // DOM
  // ------------------------------------------------------------------

  const view = htmlEl(doc, "div", { class: "flow-view flow-view-log" });

  const backButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost",
    type: "button",
    title: getString("mixer-back"),
    "aria-label": getString("mixer-back"),
    "data-flow-action": "back",
  });
  backButton.append(icon(doc, "chevronLeft", 16));
  const closeButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost",
    type: "button",
    title: getString("control-close"),
    "aria-label": getString("control-close"),
    "data-flow-action": "close",
  });
  closeButton.append(icon(doc, "close", 16));
  view.append(
    htmlEl(
      doc,
      "div",
      { class: "flow-popover-header" },
      backButton,
      htmlEl(
        doc,
        "div",
        { class: "flow-popover-title" },
        getString("log-title"),
      ),
      closeButton,
    ),
  );

  const prevButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost flow-log-month-btn",
    type: "button",
    title: getString("log-month-prev"),
    "aria-label": getString("log-month-prev"),
    "data-flow-action": "log-prev",
  });
  prevButton.append(icon(doc, "chevronLeft", 16));
  const monthLabel = htmlEl(doc, "span", { class: "flow-log-month-label" });
  const nextButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost flow-log-month-btn",
    type: "button",
    title: getString("log-month-next"),
    "aria-label": getString("log-month-next"),
    "data-flow-action": "log-next",
  });
  nextButton.append(icon(doc, "chevronRight", 16));
  view.append(
    htmlEl(
      doc,
      "div",
      { class: "flow-log-month" },
      prevButton,
      monthLabel,
      nextButton,
    ),
  );

  const body = htmlEl(doc, "div", { class: "flow-log-body" });
  view.append(body);

  const addButton = htmlEl(
    doc,
    "button",
    {
      class: "flow-log-add",
      type: "button",
      "aria-label": getString("log-add"),
      title: getString("log-add"),
      "data-flow-action": "log-add",
    },
    icon(doc, "plus", 16),
    getString("log-add"),
  );
  const footer = htmlEl(doc, "div", { class: "flow-log-footer" }, addButton);
  view.append(footer);

  // ------------------------------------------------------------------
  // Events — one delegated listener for the log's own actions;
  // back / close still bubble to the popover's data-flow-action switch.
  // ------------------------------------------------------------------

  view.addEventListener("click", (event) => {
    const target = event.target as Element;
    const action = target
      .closest("[data-flow-action]")
      ?.getAttribute("data-flow-action");
    // `?? null`: the optional chain leaves `undefined`; the open/edit
    // state below is strictly `string | null`.
    const id =
      target.closest("[data-flow-id]")?.getAttribute("data-flow-id") ?? null;
    // Any interaction disarms a pending delete, except the delete arm
    // itself.
    if (action !== "log-delete") {
      armedId = null;
    }
    switch (action) {
      case "log-prev":
        monthCursor = previousMonth(monthCursor);
        openId = null;
        editingId = null;
        adding = false;
        void sync();
        return;
      case "log-next": {
        const next = nextMonth(monthCursor);
        if (next.getTime() <= startOfMonth(new Date()).getTime()) {
          monthCursor = next;
          openId = null;
          editingId = null;
          adding = false;
          void sync();
        }
        return;
      }
      case "log-row":
        if (openId === id || editingId === id) {
          openId = null;
        } else {
          openId = id;
        }
        editingId = null;
        render();
        return;
      case "log-edit":
        editingId = id ?? null;
        render();
        return;
      case "log-delete":
        if (id && armedId === id) {
          void removeSession(id);
        } else {
          armedId = id ?? null;
          render();
        }
        return;
      case "log-save":
        if (id) {
          void submitEdit(id);
        } else {
          void submitAdd();
        }
        return;
      case "log-cancel":
        editingId = null;
        adding = false;
        render();
        return;
      case "log-add":
        adding = true;
        render();
        return;
      case "log-open-item":
        openLinkedRecord(id);
        return;
      default:
        return;
    }
  });

  /**
   * Click-through (FR-7): open the item a past session was linked to
   * — its reader tab if open, else selected in the library (all
   * feature-detected in `openLinkedItem`). A deleted item resolves to
   * nothing and the click quietly does no harm — the frozen title in
   * the row is the honest record.
   */
  function openLinkedRecord(id: string | null): void {
    if (!id) {
      return;
    }
    const record = records.find((entry) => entry.id === id);
    const itemId = record?.itemId ?? "";
    if (!itemId) {
      return;
    }
    void openLinkedItem(itemId).then((ok) => {
      if (!ok) {
        ztoolkit.log(
          `Linked item ${itemId} could not be opened (deleted or APIs absent)`,
        );
      }
    });
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  function render(): void {
    monthLabel.textContent = monthCursor.toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });
    nextButton.disabled =
      nextMonth(monthCursor).getTime() > startOfMonth(new Date()).getTime();

    body.replaceChildren();
    const sorted = [...records].sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt),
    );
    if (sorted.length === 0 || !source) {
      body.append(
        htmlEl(doc, "div", { class: "flow-log-empty" }, getString("log-empty")),
      );
    }

    // Day groups, newest first; records inside a day newest first too.
    const groups: Array<{
      key: string;
      label: string;
      records: SessionRecord[];
    }> = [];
    const dayStartHour = getDayStartHour();
    for (const record of sorted) {
      const started = new Date(record.startedAt);
      const key = dayKey(started, dayStartHour);
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.records.push(record);
      } else {
        groups.push({
          key,
          label: dayLabel(started, dayStartHour),
          records: [record],
        });
      }
    }
    for (const group of groups) {
      body.append(dayHeader(group));
      for (const record of group.records) {
        body.append(sessionItem(record));
      }
    }

    if (adding) {
      footer.replaceChildren(buildForm("add", null));
    } else {
      footer.replaceChildren(addButton);
    }
  }

  function dayHeader(group: {
    label: string;
    records: SessionRecord[];
  }): HTMLElement {
    const header = htmlEl(doc, "div", { class: "flow-log-day" });
    header.append(
      htmlEl(doc, "span", { class: "flow-log-day-date" }, group.label),
    );
    const focus = group.records.filter((record) => record.type === "focus");
    if (focus.length > 0) {
      const minutes =
        Math.round(
          focus.reduce((sum, record) => sum + record.actualMinutes, 0) * 10,
        ) / 10;
      header.append(
        htmlEl(
          doc,
          "span",
          { class: "flow-log-day-summary" },
          getString("log-day-summary", {
            args: { minutes, count: focus.length },
          }),
        ),
      );
    }
    return header;
  }

  function sessionItem(record: SessionRecord): HTMLElement {
    const item = htmlEl(doc, "div", {
      class: "flow-log-item",
      "data-flow-item": record.id,
    });
    item.append(sessionRow(record));
    if (record.id === editingId) {
      item.append(buildForm("edit", record));
    } else if (record.id === openId) {
      item.append(sessionDetail(record));
    }
    return item;
  }

  /** Color dots for a session's tags (FR-9) — names ride the detail. */
  function tagDots(record: SessionRecord): HTMLElement[] {
    if (record.tags.length === 0) {
      return [];
    }
    const colors = readTagColors();
    return record.tags.map((tag) => {
      return htmlEl(doc, "span", {
        class: "flow-log-tag-dot",
        title: tag,
        style: `--flow-tag-color: ${colorForTag(tag, colors)};`,
      });
    });
  }

  function sessionRow(record: SessionRecord): HTMLButtonElement {
    const started = new Date(record.startedAt);
    const ended = new Date(record.endedAt);
    const time = `${clockOf(started)}–${clockOf(ended)}`;
    const typeLabel = getString(PHASE_LABEL_KEY[record.type]);
    // The task line (FR-7) through `rowTitleOf` — titles survive item
    // deletion/rename by construction.
    const title = rowTitleOf(record, typeLabel);
    const row = htmlEl(doc, "button", {
      class: "flow-log-row",
      type: "button",
      "aria-expanded": String(record.id === openId || record.id === editingId),
      "aria-label": getString("log-row-aria", {
        args: {
          type: typeLabel,
          time,
          minutes: record.actualMinutes,
        },
      }),
      "data-flow-action": "log-row",
      "data-flow-id": record.id,
      "data-flow-type": record.type,
      "data-flow-completed": String(record.completed),
      "data-flow-broken": String(record.broken),
    });
    row.append(htmlEl(doc, "span", { class: "flow-log-dot" }));
    const main = htmlEl(doc, "span", { class: "flow-log-row-main" });
    // Click-through (FR-7): a linked session's title opens its item —
    // the already-open reader tab, else selected in the library. A
    // resolved affordance only: a deleted item renders frozen text and
    // no link, exactly the honest record. The title is plain text
    // inside the row button (#51: no interactive role nested in a
    // button); the keyboard path is the detail's "Open in library"
    // button.
    const titleAttrs: Record<string, string> = {
      class: "flow-log-row-title",
    };
    if (record.itemId) {
      titleAttrs["data-flow-action"] = "log-open-item";
      titleAttrs["data-flow-id"] = record.id;
    }
    main.append(
      htmlEl(doc, "span", titleAttrs, title),
      // The session's tags as color dots (FR-9): quiet markers riding
      // the row — names live in the detail (color never alone).
      ...tagDots(record),
      htmlEl(doc, "span", { class: "flow-log-row-time" }, time),
    );
    row.append(main);
    row.append(
      htmlEl(
        doc,
        "span",
        { class: "flow-log-row-min" },
        minutesText(record.actualMinutes),
      ),
    );
    return row;
  }

  function sessionDetail(record: SessionRecord): HTMLElement {
    const detail = htmlEl(doc, "div", { class: "flow-log-detail" });
    const meta = htmlEl(doc, "div", { class: "flow-log-meta" });
    meta.append(
      htmlEl(doc, "span", {}, getString(PHASE_LABEL_KEY[record.type])),
      htmlEl(
        doc,
        "span",
        {},
        getString("log-detail-planned", {
          args: { minutes: record.plannedMinutes },
        }),
      ),
    );
    if (record.interruptionsMinutes > 0) {
      meta.append(
        htmlEl(
          doc,
          "span",
          { class: "flow-log-meta-interrupted" },
          getString("log-detail-interrupted", {
            args: { minutes: record.interruptionsMinutes },
          }),
        ),
      );
    }
    if (record.broken) {
      // The commitment-mode exit marker (#10 sets it) — kept in the log,
      // honest but quiet (§3: no red flash). The glyph never carries the
      // meaning alone (FR-15 / #51): the label rides along.
      meta.append(
        htmlEl(
          doc,
          "span",
          { class: "flow-log-meta-broken" },
          `⚠ ${getString("log-detail-broken")}`,
        ),
      );
    } else if (record.completed) {
      meta.append(htmlEl(doc, "span", {}, getString("log-detail-completed")));
    } else {
      meta.append(htmlEl(doc, "span", {}, getString("log-detail-ended-early")));
    }
    detail.append(meta);

    // The session's note (#52): the row title falls through to the note
    // only when nothing is linked, so a linked session's note would
    // otherwise be editable yet never shown — it rides the detail.
    const typeLabel = getString(PHASE_LABEL_KEY[record.type]);
    if (
      record.note.trim() &&
      record.note.trim() !== rowTitleOf(record, typeLabel)
    ) {
      // A second muted meta line — the detail's existing row style.
      detail.append(
        htmlEl(
          doc,
          "div",
          { class: "flow-log-meta", "data-flow-note": "" },
          htmlEl(
            doc,
            "span",
            { class: "flow-log-meta-item" },
            record.note.trim(),
          ),
        ),
      );
    }

    // The linked line (FR-7 / #12): the frozen snapshot the record was
    // attributed to — item title · primary collection, both as stored.
    if (record.itemTitle.trim() || record.collectionName.trim()) {
      const linked = [record.itemTitle.trim(), record.collectionName.trim()]
        .filter(Boolean)
        .join(" · ");
      meta.append(htmlEl(doc, "span", { class: "flow-log-meta-item" }, linked));
    }

    // The tags as named chips (FR-9): the row carries only dots; the
    // detail carries the names the colors answer to.
    if (record.tags.length > 0) {
      const colors = readTagColors();
      const tagsLine = htmlEl(doc, "div", { class: "flow-log-meta-tags" });
      for (const tag of record.tags) {
        tagsLine.append(
          htmlEl(
            doc,
            "span",
            {
              class: "flow-log-tag-chip",
              style: `--flow-tag-color: ${colorForTag(tag, colors)};`,
            },
            htmlEl(doc, "span", {
              class: "flow-tag-dot",
              "aria-hidden": "true",
            }),
            tag,
          ),
        );
      }
      detail.append(tagsLine);
    }

    const actions = htmlEl(doc, "div", { class: "flow-log-actions" });
    if (record.itemId) {
      actions.append(
        htmlEl(
          doc,
          "button",
          {
            class: "flow-log-btn",
            type: "button",
            "data-flow-action": "log-open-item",
            "data-flow-id": record.id,
          },
          getString("log-open-item"),
        ),
      );
    }
    actions.append(
      htmlEl(
        doc,
        "button",
        {
          class: "flow-log-btn",
          type: "button",
          "data-flow-action": "log-edit",
          "data-flow-id": record.id,
        },
        getString("log-edit"),
      ),
      htmlEl(
        doc,
        "button",
        {
          class: "flow-log-btn flow-log-btn-danger",
          type: "button",
          "data-flow-action": "log-delete",
          "data-flow-id": record.id,
        },
        getString(armedId === record.id ? "log-delete-confirm" : "log-delete"),
      ),
    );
    detail.append(actions);
    return detail;
  }

  function buildForm(
    kind: "edit" | "add",
    record: SessionRecord | null,
  ): HTMLElement {
    const form = htmlEl(doc, "div", {
      class: "flow-log-form",
      "data-flow-form": kind,
    });
    const base = record ? new Date(record.startedAt) : new Date();
    const taskInput = htmlEl(doc, "input", {
      class: "flow-log-input",
      type: "text",
      value: record?.note ?? "",
      placeholder: getString("task-placeholder"),
      "aria-label": getString("task-label"),
      "data-flow-field": "task",
    });
    const tagsInput = htmlEl(doc, "input", {
      class: "flow-log-input",
      type: "text",
      value: record?.tags.join(", ") ?? "",
      placeholder: getString("log-tags-placeholder"),
      "aria-label": getString("log-field-tags"),
      "data-flow-field": "tags",
    });
    const dateInput = htmlEl(doc, "input", {
      class: "flow-log-input flow-log-input-date",
      type: "date",
      value: dateValue(base),
      "aria-label": getString("log-field-start"),
      "data-flow-field": "date",
    });
    const timeInput = htmlEl(doc, "input", {
      class: "flow-log-input flow-log-input-time",
      type: "time",
      value: clockOf(base),
      "aria-label": getString("log-field-start"),
      "data-flow-field": "time",
    });
    // The form's one "minutes" field edits the session's *actual*
    // duration (#49): the plan is history and never rewritten. The
    // engine's measurement can be fractional (25.2); the field shows
    // the rounded value, and an untouched field keeps the fraction.
    const minutesInput = htmlEl(doc, "input", {
      class: "flow-log-input flow-log-input-minutes",
      type: "number",
      min: "1",
      max: "480",
      step: "1",
      value: String(Math.round(record?.actualMinutes ?? 25)),
      "aria-label": getString("log-field-minutes"),
      "data-flow-field": "minutes",
    });
    const fields = htmlEl(
      doc,
      "div",
      { class: "flow-log-fields" },
      dateInput,
      timeInput,
      minutesInput,
    );
    const saveButton = htmlEl(
      doc,
      "button",
      {
        class: "flow-log-btn flow-log-btn-save",
        type: "button",
        "data-flow-action": "log-save",
        "data-flow-id": record?.id ?? "",
      },
      getString("log-save"),
    );
    const cancelButton = htmlEl(
      doc,
      "button",
      {
        class: "flow-log-btn",
        type: "button",
        "data-flow-action": "log-cancel",
      },
      getString("log-cancel"),
    );
    form.append(
      taskInput,
      tagsInput,
      fields,
      htmlEl(
        doc,
        "div",
        { class: "flow-log-form-actions" },
        saveButton,
        cancelButton,
      ),
    );
    return form;
  }

  // ------------------------------------------------------------------
  // Mutations (all through the source; every one re-syncs after)
  // ------------------------------------------------------------------

  async function submitEdit(id: string): Promise<void> {
    if (!source) {
      return;
    }
    const previous = records.find((record) => record.id === id);
    const form = view.querySelector('[data-flow-form="edit"]');
    if (!previous || !form) {
      return;
    }
    const values = readForm(form);
    if (!values) {
      return; // Invalid input — keep the form open, write nothing.
    }
    // #49: the minutes field edits `actualMinutes`. An untouched field
    // (the user only corrected the note or the tags) keeps the measured
    // fraction.
    const minutesChanged =
      values.minutes !== Math.round(previous.actualMinutes);
    const actualMinutes = minutesChanged
      ? values.minutes
      : previous.actualMinutes;
    // A completed session's duration *is* its plan (the interval ran to
    // its end), so correcting one corrects both; a session that ended
    // early — or was broken out of — keeps the plan the engine set.
    const plannedMinutes =
      minutesChanged && previous.completed
        ? values.minutes
        : previous.plannedMinutes;
    const next: SessionRecord = {
      ...previous,
      note: values.task.trim(),
      tags: parseTags(values.tags),
      startedAt: values.start.toISOString(),
      endedAt: new Date(
        values.start.getTime() + actualMinutes * 60_000,
      ).toISOString(),
      plannedMinutes,
      actualMinutes,
    };
    // #65: a tag first written here gets its automatic color too.
    ensureTagColors(next.tags);
    await source.updateSession(previous, next);
    editingId = null;
    openId = null;
    await sync();
  }

  async function submitAdd(): Promise<void> {
    if (!source) {
      return;
    }
    const form = view.querySelector('[data-flow-form="add"]');
    if (!form) {
      return;
    }
    const values = readForm(form);
    if (!values) {
      return;
    }
    const record: SessionRecord = {
      id: createSessionId(values.start.getTime()),
      schemaVersion: SESSION_SCHEMA_VERSION,
      type: "focus",
      startedAt: values.start.toISOString(),
      endedAt: new Date(
        values.start.getTime() + values.minutes * 60_000,
      ).toISOString(),
      plannedMinutes: values.minutes,
      actualMinutes: values.minutes,
      completed: true,
      broken: false,
      interruptionsMinutes: 0,
      itemId: "",
      itemTitle: "",
      collectionId: "",
      collectionName: "",
      tags: parseTags(values.tags),
      note: values.task.trim(),
      commitmentMode: getPref("commitmentMode"),
    };
    ensureTagColors(record.tags);
    await source.addSession(record);
    adding = false;
    await sync();
  }

  async function removeSession(id: string): Promise<void> {
    if (!source) {
      return;
    }
    const record = records.find((item) => item.id === id);
    if (!record) {
      return;
    }
    await source.deleteSession(record);
    armedId = null;
    editingId = null;
    if (openId === id) {
      openId = null;
    }
    await sync();
  }

  async function sync(): Promise<void> {
    if (!source) {
      records = [];
      render();
      return;
    }
    try {
      records = await source.listMonth(monthKeyOf(monthCursor));
    } catch (error) {
      ztoolkit.log(`Log view read failed: ${String(error)}`);
      records = [];
    }
    render();
  }

  render();

  return {
    view,
    sync,
  };
}

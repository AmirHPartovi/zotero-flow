import { config } from "../../package.json";
import { type PomodoroTimer, type TimerPhase } from "../core/timer";
import {
  getItemTagNames,
  searchLinkCandidates as defaultSearchCandidates,
  type LinkedCandidate,
  type LinkedItemSnapshot,
} from "../link/item-link";
import {
  formatShortcutDisplay,
  getPref,
  isFocusLocked,
  parseShortcutPref,
  setPref,
} from "../store/prefs";
import { colorForTag, ensureTagColors, readTagColors } from "../store/tags";
import type { GoalSnapshot } from "../store/session-service";
import { getString } from "../utils/locale";
import { createSoundscapeUI, type MixerHost, type SoundscapeUI } from "./mixer";
import {
  createLogView,
  type LogViewUI,
  type SessionLogSource,
} from "./logview";
import { showFlowToast } from "./toast";
import {
  createTagView,
  popoverTagDialogs,
  type TagDialogs,
  type TagLogSource,
  type TagViewUI,
} from "./tagview";
import { formatFocusDuration } from "./stats-view";
import { isZenActive, onZenChange, toggleZenForWindow } from "./zen";
import {
  dashOffset,
  flowStateOf,
  formatCountdown,
  htmlEl,
  icon,
  ringGeometry,
  svgEl,
  type FlowState,
} from "./dom";

/**
 * The timer popover (FR-2 / UI-UX-DESIGN.md §2.2): anchored to the
 * toolbar chip, ~340 × 460 — interval header, task row, the 120 px
 * progress ring with the 40 px countdown, session dots, interval
 * switcher and skip / pause / stop controls.
 *
 * One popover per window; built lazily on first open, appended to the
 * window document, removed on close. Keyboard: Space pause/resume,
 * ArrowRight skip, Esc close, Tab trapped inside (focus trap).
 *
 * The popover has four pages (§2.4 "popover tab from the soundscape
 * strip", §2.5 and §2.8): the timer view, the mixer view, the session
 * log view and the tag manager view — exactly one is attached to the
 * panel at a time, so the focus trap and tab order always match what is
 * on screen.
 *
 * Commitment mode (FR-5 / #10): while a focus interval is locked
 * (`isFocusLocked` — pref on, interval running or paused), skip / stop /
 * the switcher are disabled, the stop button hides (§2.2 item 5), the
 * lock glyph rides the header, and the only exit is the deliberate
 * 3-second hold on "End session early" — which honestly logs the
 * session as broken.
 */

const RING_SIZE = 120;
const RING_STROKE = 8;

/** The emergency-exit hold (FR-5): 3 seconds, deliberately slow. */
export const COMMITMENT_HOLD_MS = 3000;

/**
 * The goal/streak provider the footer reads (FR-6 / #11): the
 * production session service satisfies it structurally; the
 * acceptance suite injects a scripted snapshot.
 */
export interface GoalStatsSource {
  getGoalSnapshot(): Promise<GoalSnapshot>;
}

export interface TimerPopoverOptions {
  win: _ZoteroTypes.MainWindow;
  timer: PomodoroTimer;
  /** The sound engine driving the soundscape strip & mixer (FR-4). */
  engine?: MixerHost | null;
  /** The session-log sink fed by the task row (FR-1 / #13). */
  session?: TaskRowSink | null;
  /** The log view's data source (FR-8 / #13 item 4). */
  log?: SessionLogSource | null;
  /**
   * The tag manager page's log (FR-9): the usage counts and the rename
   * / delete flows; null lists the palette alone.
   */
  tags?: TagLogSource | null;
  /** The tag manager's two questions and notices; defaults to the popover's own. */
  tagDialogs?: TagDialogs;
  /** The goal/streak snapshot provider (FR-6 / #11). */
  stats?: GoalStatsSource | null;
  /**
   * The task row's picker search (FR-7 / #12) — defaults to the
   * Zotero adapter (`searchLinkCandidates`); the acceptance suite
   * scripts it.
   */
  searchCandidates?: (
    query: string,
    limit: number,
  ) => Promise<LinkedCandidate[]>;
  /**
   * Emergency-exit hold duration (FR-5); the acceptance suite
   * shortens it to drive the completion without waiting 3 real
   * seconds.
   */
  holdMs?: number;
  /**
   * The header's statistics button (FR-12 / #20) — the toolbar wires
   * it to the window's dashboard overlay (`stats-panel.ts`).
   */
  onOpenStats?: () => void;
  /**
   * The header's To-Do button (FR-17 / #87) — the toolbar wires it to
   * the window's To-Do overlay (`todo-panel.ts`).
   */
  onOpenTodo?: () => void;
}

/** The popover's pages (§2.2, §2.4, §2.5, §2.8) — one attached at a time. */
export type PopoverView = "timer" | "mixer" | "log" | "tags";

export interface TimerPopover {
  /** Open anchored below `anchor` (the chip button). */
  open: (anchor: Element) => void;
  close: () => void;
  toggle: (anchor: Element) => void;
  isOpen: () => boolean;
  /** Land on a page — the pane's "Manage tags…" door opens the tags page this way. */
  showView: (name: PopoverView) => void;
  destroy: () => void;
}

/**
 * The minimal surface the task row feeds: the session service's
 * `currentTask`/`currentLink` (the free-text note and the FR-7 link a
 * logged session carries), plus the commitment-exit marker (FR-5 / #10)
 * the 3-second hold asks for right before ending the interval.
 */
export interface TaskRowSink {
  currentTask: string;
  /** The linked item/collection (FR-7 / #12); null while free text. */
  readonly currentLink: LinkedItemSnapshot | null;
  /** The session's tags (FR-9 / #14); always normalized. */
  readonly currentTags: readonly string[];
  /**
   * Link the session to an item key (the picker's item row): resolves
   * and freezes the snapshot. False when the key no longer resolves.
   */
  linkItem(key: string): Promise<boolean>;
  /** Link to a collection alone (the picker's collection row). */
  linkCollection(collection: { key: string; name: string }): void;
  /** Drop the link — the task row falls back to free text. */
  clearLink(): void;
  /** Set the session's tags (the chips row). */
  setTags(tags: readonly string[]): void;
  /**
   * Recently used session tags (FR-9 suggestions): derived from the
   * log, most-recent-first, never repeating the chips already shown.
   */
  suggestTags(): Promise<string[]>;
  /**
   * Mark the current focus interval as the deliberate commitment exit
   * (FR-5): the record written when it is next left gets `broken:
   * true` and logs unconditionally (even below the 1-minute floor).
   */
  markNextSessionBroken(): void;
}

/**
 * Free-text task label; survives close/reopen (the linked item's
 * title takes the display while a link is active, FR-7 / #12). The
 * input mirrors it into the session sink — the text becomes each
 * logged session's note (FR-1 / #13).
 */
let taskText = "";

/** Search debounce (FR-7's picker): quiet typing, calm results. */
const PICKER_DEBOUNCE_MS = 200;
/** Candidate rows rendered at once — a popover-sized list, not a grid. */
const PICKER_LIMIT = 8;

/**
 * The task row's tags (FR-9 / #14), surviving close/reopen exactly like
 * the free-text task; the chips render a color dot per tag through the
 * tagColors pref (the FR-12/13 contract).
 */
let taskTags: string[] = [];

/**
 * The add-tag editor's list length (#66): the palette always fits — only
 * the recently used tail is cut, so a long log never hides a palette tag.
 */
const TAG_SUGGEST_LIMIT = 8;

const PHASE_LABEL_KEY = {
  focus: "interval-focus",
  shortBreak: "interval-short-break",
  longBreak: "interval-long-break",
} as const;

export function createTimerPopover(options: TimerPopoverOptions): TimerPopover {
  const {
    win,
    timer,
    engine = null,
    session = null,
    log = null,
    tags = null,
    tagDialogs,
    stats = null,
    searchCandidates = defaultSearchCandidates,
    holdMs = COMMITMENT_HOLD_MS,
    onOpenStats,
    onOpenTodo,
  } = options;
  const doc = win.document;
  const { radius: ringRadius, circumference: ringLength } = ringGeometry(
    RING_SIZE,
    RING_STROKE,
  );

  let panel: HTMLElement | null = null;
  let anchor: Element | null = null;
  let previouslyFocused: Element | null = null;
  let timerView: HTMLElement;
  let soundscapeUI: SoundscapeUI;
  let logView: LogViewUI;
  let tagView: TagViewUI;

  // ------------------------------------------------------------------
  // DOM (built lazily on first open)
  // ------------------------------------------------------------------

  let title: HTMLElement;
  let taskInput: HTMLInputElement;
  let countdown: HTMLElement;
  let ringSub: HTMLElement;
  let dotsRow: HTMLElement;
  let switcherButtons: Map<TimerPhase, HTMLButtonElement>;
  let skipButton: HTMLButtonElement;
  let mainButton: HTMLButtonElement;
  let stopButton: HTMLButtonElement;
  let holdButton: HTMLButtonElement;
  let goalStreak: HTMLElement;
  let autopilotToggle: HTMLElement;
  /** The zen mode toggle (FR-14 / #23) — the autopilot chip's neighbor. */
  let zenToggle: HTMLButtonElement;
  let goalProgress: HTMLElement;
  /** Today's completed focus sessions under the ring (#73). */
  let todayCount: HTMLElement;
  let todayTime: HTMLElement;
  /** The header's commitment-mode toggle (#71). */
  let commitmentToggle: HTMLButtonElement;
  /**
   * The pref observer that keeps the toggle in step with the pane's
   * checkbox while the popover is open (#71) — null while closed.
   */
  let commitmentObserver: symbol | null = null;
  /** The zen change subscription (FR-14) — null while closed. */
  let unsubscribeZen: (() => void) | null = null;

  /** The emergency hold's pending window timer (FR-5), if any. */
  let holdHandle: number | null = null;
  /** True between press and release while the 3 seconds run. */
  let holdActive = false;

  /** True while a goal-snapshot fetch is in flight (refresh guard). */
  let goalPending = false;

  // ------------------------------------------------------------------
  // The task row's picker (FR-7 / #12): the input stays free text; a
  // dropdown under it searches items & collections and links the
  // session. Rows adopt on pointerdown (focus stays in the input, so
  // no blur race), ArrowUp/Down walk the list, Enter adopts the active
  // row, Esc closes the picker — the popover itself stays open.
  // ------------------------------------------------------------------

  let taskRow: HTMLElement;
  let pickerEl: HTMLElement;
  let pickerList: HTMLElement;
  let pickerOpen = false;
  let pickerBusy = false;
  let pickerActive = -1;
  let pickerCandidates: LinkedCandidate[] = [];
  /** Monotonic search sequence — stale results render nothing. */
  let searchSeq = 0;
  /** The debounce timer handle (null = idle). */
  let searchHandle: number | null = null;

  // ------------------------------------------------------------------
  // The task row's tag chips (FR-9 / #14): a chips line under the task
  // input — color dot + name per tag, a remove glyph each, an "add tag"
  // affordance that turns into a mini input with suggestions (the
  // linked item's own Zotero tags first, then recently used ones from
  // the log). Colors resolve through the tagColors pref; unknown tags
  // carry the neutral dot — names always ride along, color never
  // carries meaning alone (§5 accessibility).
  // ------------------------------------------------------------------

  let tagsRow: HTMLElement;
  let tagInput: HTMLInputElement;
  let tagSuggest: HTMLElement;
  let tagEditorOpen = false;
  /** Rendered suggestion rows (rebuilt on open/typ). */
  let tagSuggestions: string[] = [];

  /** Push the current tags through the sink and re-render the chips. */
  function commitTags(next: string[]): void {
    taskTags = next;
    session?.setTags(taskTags);
    // #65: a tag the palette does not know yet gets its automatic
    // color written in, so the manager lists it and every surface
    // (chips, log, chart) shows the same color from the first moment.
    ensureTagColors(taskTags);
    renderTags();
  }

  function addTag(tag: string): void {
    const name = tag.trim();
    if (!name) {
      return;
    }
    if (
      taskTags.some((t) => t.toLocaleLowerCase() === name.toLocaleLowerCase())
    ) {
      return; // a duplicate (any spelling) is a no-op
    }
    commitTags([...taskTags, name]);
  }

  function removeTag(tag: string): void {
    commitTags(taskTags.filter((t) => t !== tag));
  }

  /**
   * A suggestion row was taken (press or keyboard): the tag joins the
   * chips — and so the global tag list (#65: `commitTags` registers
   * its color) — and the list re-renders without it. Idempotent, so the
   * press and the click that follows it can both arrive here.
   */
  function adoptSuggestion(tag: string): void {
    if (!tag) {
      return;
    }
    addTag(tag);
    void refreshTagSuggestions();
  }

  /** The suggestion rows in list order (the manage row rides along). */
  function suggestionRows(): HTMLElement[] {
    return [...tagSuggest.querySelectorAll<HTMLElement>(".flow-tag-suggest")];
  }

  function openTagEditor(): void {
    if (tagEditorOpen) {
      return;
    }
    tagEditorOpen = true;
    tagsRow.setAttribute("data-flow-tag-edit", "true");
    void refreshTagSuggestions();
    tagInput.focus();
  }

  function closeTagEditor(): void {
    tagEditorOpen = false;
    tagInput.value = "";
    tagSuggestions = [];
    tagsRow.removeAttribute("data-flow-tag-edit");
    renderTagSuggest();
  }

  /**
   * Suggestions for the add-tag editor (FR-9 / #66): the linked item's own
   * Zotero tags first (reading about what you are reading), then every
   * tag of the palette — the `tagColors` keys, the plugin's own tags, so
   * the first tag of a session is one click and never a keystroke — then
   * the log's recently used ones, minus what the chips already carry.
   * The palette is never truncated; only the recently used tail is, so
   * the list stays short however long the log grows.
   */
  async function refreshTagSuggestions(): Promise<void> {
    const itemTagNames = session?.currentLink?.itemId
      ? getItemTagNames(session.currentLink.itemId)
      : [];
    let used: string[] = [];
    try {
      used = (await session?.suggestTags()) ?? [];
    } catch (error) {
      ztoolkit.log(`Tag suggestions failed: ${String(error)}`);
    }
    const present = new Set(taskTags.map((tag) => tag.toLocaleLowerCase()));
    const ordered: string[] = [];
    const offer = (raw: string): void => {
      const name = raw.trim();
      if (name === "" || present.has(name.toLocaleLowerCase())) {
        return;
      }
      if (
        !ordered.some((t) => t.toLocaleLowerCase() === name.toLocaleLowerCase())
      ) {
        ordered.push(name);
      }
    };
    for (const tag of itemTagNames) {
      offer(tag);
    }
    for (const tag of Object.keys(readTagColors()).sort((a, b) =>
      a.localeCompare(b),
    )) {
      offer(tag);
    }
    for (const tag of used) {
      if (ordered.length >= TAG_SUGGEST_LIMIT) {
        break;
      }
      offer(tag);
    }
    tagSuggestions = ordered;
    renderTagSuggest();
  }

  function renderTags(): void {
    if (!tagsRow) {
      return;
    }
    const colors = readTagColors();
    const chips = taskTags.map((tag) => {
      const chip = htmlEl(doc, "span", {
        class: "flow-tag-chip",
        style: `--flow-tag-color: ${colorForTag(tag, colors)};`,
      });
      chip.append(
        htmlEl(doc, "span", { class: "flow-tag-dot", "aria-hidden": "true" }),
        htmlEl(doc, "span", { class: "flow-tag-name" }, tag),
      );
      const remove = htmlEl(doc, "button", {
        class: "flow-tag-remove",
        type: "button",
        title: getString("tag-remove"),
        "aria-label": getString("tag-remove"),
        "data-flow-tag": tag,
        "data-flow-action": "tag-remove",
      });
      chip.append(remove);
      return chip;
    });
    const add = htmlEl(
      doc,
      "button",
      {
        class: "flow-tag-add",
        type: "button",
        "aria-label": getString("tag-add"),
        title: getString("tag-add"),
        "data-flow-action": "tag-add",
      },
      getString("tag-add"),
    );
    // The editor input + suggestion rows always ride along; CSS
    // reveals them only while editing (data-flow-tag-edit). They are
    // never re-inserted — a focused node that leaves and re-enters the
    // document loses its focus (Gecko even blurs it), and the editor
    // would close on every chip it renders — so only the chips and the
    // add affordance ahead of them are replaced.
    for (const child of [...tagsRow.children]) {
      if (child !== tagInput && child !== tagSuggest) {
        child.remove();
      }
    }
    tagsRow.prepend(...chips, add);
  }

  function renderTagSuggest(): void {
    if (!tagSuggest) {
      return;
    }
    if (!tagEditorOpen) {
      tagSuggest.replaceChildren();
      return;
    }
    // #65: the list always ends with the way into the tag manager.
    const manage = htmlEl(
      doc,
      "button",
      {
        class: "flow-tag-suggest flow-tag-manage",
        type: "button",
        "data-flow-action": "tag-manage",
      },
      getString("tag-manage"),
    );
    if (tagSuggestions.length === 0) {
      tagSuggest.replaceChildren(manage);
      return;
    }
    tagSuggest.replaceChildren(
      htmlEl(
        doc,
        "span",
        { class: "flow-tag-suggest-label" },
        getString("tag-suggestions-label"),
      ),
      ...tagSuggestions.map((tag) =>
        htmlEl(
          doc,
          "button",
          {
            class: "flow-tag-suggest",
            type: "button",
            "data-flow-tag": tag,
            "data-flow-action": "tag-suggest",
          },
          tag,
        ),
      ),
      manage,
    );
  }

  /** The display text of a link (or the free-text task). */
  function linkDisplay(link: LinkedItemSnapshot | null): string {
    return link ? link.itemTitle || link.collectionName : "";
  }

  /**
   * Sync the task row's display with the sink: the link's frozen title
   * (or the free-text task) and the row's `data-flow-linked` state,
   * which styles the clear affordance. Never while the user is typing
   * free text — the input is the truth there, and the link is already
   * dropped by the input handler.
   */
  function syncTaskRow(): void {
    const link = session?.currentLink ?? null;
    if (link) {
      taskRow.setAttribute("data-flow-linked", "true");
      const display = linkDisplay(link);
      if (taskInput.value !== display) {
        taskInput.value = display;
      }
    } else {
      taskRow.removeAttribute("data-flow-linked");
      if (taskInput.value !== taskText) {
        taskInput.value = taskText;
      }
    }
  }

  function openPicker(): void {
    if (pickerOpen) {
      return;
    }
    pickerOpen = true;
    pickerEl.removeAttribute("hidden");
    scheduleSearch(taskInput.value);
  }

  function closePicker(): void {
    pickerOpen = false;
    pickerBusy = false;
    pickerActive = -1;
    searchSeq += 1; // drops any in-flight result
    if (searchHandle !== null) {
      win.clearTimeout(searchHandle);
      searchHandle = null;
    }
    pickerEl.setAttribute("hidden", "true");
    renderPicker();
  }

  function scheduleSearch(query: string): void {
    if (searchHandle !== null) {
      win.clearTimeout(searchHandle);
    }
    searchHandle = win.setTimeout(() => {
      searchHandle = null;
      void runSearch(query);
    }, PICKER_DEBOUNCE_MS);
  }

  async function runSearch(query: string): Promise<void> {
    const seq = (searchSeq += 1);
    if (query.trim() === "") {
      pickerCandidates = [];
      pickerBusy = false;
      renderPicker();
      return;
    }
    pickerBusy = true;
    renderPicker();
    try {
      const found = await searchCandidates(query, PICKER_LIMIT);
      if (seq !== searchSeq) {
        return; // a newer keystroke (or a close) owns the list now
      }
      pickerCandidates = found;
      pickerBusy = false;
      pickerActive = -1;
      renderPicker();
    } catch (error) {
      if (seq !== searchSeq) {
        return;
      }
      ztoolkit.log(`Picker search failed: ${String(error)}`);
      pickerCandidates = [];
      pickerBusy = false;
      renderPicker();
    }
  }

  function renderPicker(): void {
    if (!pickerOpen) {
      pickerList.replaceChildren();
      return;
    }
    if (pickerBusy) {
      pickerList.replaceChildren(
        pickerRow(getString("task-picker-searching"), -1, "hint"),
      );
      return;
    }
    if (pickerCandidates.length === 0) {
      // Empty input → the how-to hint; a query with no rows → "No
      // matches" (the calm, honest empty states).
      const message =
        taskInput.value.trim() === ""
          ? getString("task-picker-hint")
          : getString("task-picker-empty");
      pickerList.replaceChildren(pickerRow(message, -1, "hint"));
      return;
    }
    pickerList.replaceChildren(
      ...pickerCandidates.map((candidate, index) =>
        pickerRow(candidate.title, index, candidate.kind),
      ),
    );
  }

  function pickerRow(
    title: string,
    index: number,
    kind: "hint" | "item" | "collection",
  ): HTMLElement {
    const row = htmlEl(doc, "div", {
      class: "flow-task-candidate",
      role: "option",
      "data-flow-candidate-kind": kind,
    });
    if (kind === "hint") {
      row.classList.add("flow-task-candidate-hint");
      row.append(
        htmlEl(doc, "span", { class: "flow-task-candidate-title" }, title),
      );
    } else {
      row.setAttribute("data-flow-candidate", String(index));
      if (index === pickerActive) {
        row.setAttribute("data-flow-active", "true");
      }
      row.append(
        icon(doc, kind === "item" ? "document" : "collection", 14),
        htmlEl(doc, "span", { class: "flow-task-candidate-title" }, title),
      );
    }
    return row;
  }

  function moveActive(step: number): void {
    if (pickerCandidates.length === 0) {
      return;
    }
    const count = pickerCandidates.length;
    let next = pickerActive + step;
    if (next < 0) {
      next = count - 1; // wrap: the last row
    } else if (next >= count) {
      next = 0; // wrap: the first row
    }
    pickerActive = next;
    renderPicker();
  }

  /**
   * Adopt a candidate row: item keys resolve through the sink (frozen
   * snapshot); collections link directly with their frozen name. Either
   * way the free-text task resets — the link's title is the display.
   */
  async function adoptCandidate(index: number): Promise<void> {
    const candidate = pickerCandidates[index];
    if (!candidate || !session) {
      return;
    }
    closePicker();
    if (candidate.kind === "item") {
      if (!(await session.linkItem(candidate.key))) {
        return; // the item vanished mid-pick — keep the free text
      }
    } else {
      session.linkCollection({
        key: candidate.key,
        name: candidate.title,
      });
    }
    taskText = "";
    session.currentTask = "";
    syncTaskRow();
  }

  function buildPanel(): HTMLElement {
    const root = htmlEl(doc, "div", {
      class: "flow-popover",
      role: "dialog",
      "aria-modal": "false",
      tabindex: "-1",
      "data-flow-view": "timer",
    });

    title = htmlEl(doc, "div", { class: "flow-popover-title" });
    // The commitment toggle (FR-5 / §2.1 / #71): the header's one lock —
    // closed while commitment mode is on, open while it is off — and the
    // switch itself. `aria-pressed` mirrors the pref; the panel's
    // data-flow-commitment attribute (the engaged lock) lights it.
    const titleLock = htmlEl(doc, "button", {
      class: "flow-title-lock",
      type: "button",
      "data-flow-action": "commitment",
    });
    commitmentToggle = titleLock;
    const logButton = htmlEl(doc, "button", {
      class: "flow-btn-ghost",
      type: "button",
      title: getString("log-title"),
      "aria-label": getString("log-title"),
      "data-flow-action": "log",
    });
    logButton.append(icon(doc, "history", 16));
    // The statistics dashboard (FR-12 / #20): its own window overlay,
    // wider than the popover — the button hands over to the toolbar.
    const statsButton = htmlEl(doc, "button", {
      class: "flow-btn-ghost",
      type: "button",
      title: getString("stats-open"),
      "aria-label": getString("stats-open"),
      "data-flow-action": "stats",
    });
    statsButton.append(icon(doc, "chart", 16));
    // The To-Do window (FR-17 / #87): its own window overlay too — the
    // button hands over the same way.
    const todoButton = htmlEl(doc, "button", {
      class: "flow-btn-ghost",
      type: "button",
      title: getString("todo-open"),
      "aria-label": getString("todo-open"),
      "data-flow-action": "todo",
    });
    todoButton.append(icon(doc, "check", 16));
    const prefsButton = htmlEl(doc, "button", {
      class: "flow-btn-ghost",
      type: "button",
      title: getString("control-preferences"),
      "aria-label": getString("control-preferences"),
      "data-flow-action": "preferences",
    });
    prefsButton.append(icon(doc, "gear", 16));
    const closeButton = htmlEl(doc, "button", {
      class: "flow-btn-ghost",
      type: "button",
      title: getString("control-close"),
      "aria-label": getString("control-close"),
      "data-flow-action": "close",
    });
    closeButton.append(icon(doc, "close", 16));
    const header = htmlEl(
      doc,
      "div",
      { class: "flow-popover-header" },
      title,
      titleLock,
      logButton,
      statsButton,
      todoButton,
      prefsButton,
      closeButton,
    );

    taskInput = htmlEl(doc, "input", {
      class: "flow-task-input",
      type: "text",
      placeholder: getString("task-placeholder"),
      "aria-label": getString("task-label"),
      autocomplete: "off",
    }) as HTMLInputElement;
    taskInput.value = taskText;
    if (session) {
      session.currentTask = taskText;
    }
    taskInput.addEventListener("input", () => {
      taskText = taskInput.value;
      if (session) {
        session.currentTask = taskText;
        // Typing over a link is free-text intent — the link drops
        // (FR-7): the input is the task now, not the item's title.
        if (session.currentLink) {
          session.clearLink();
        }
      }
      if (!pickerOpen) {
        openPicker();
      }
      scheduleSearch(taskInput.value);
    });
    taskInput.addEventListener("focus", () => {
      openPicker();
    });
    // A pointer press opens the picker too: a programmatic focus()
    // in a window the OS does not consider focused (headless CI is
    // exactly that) dispatches no focus event at all on the Zotero 11
    // base — the event-driven paths need an interaction event that
    // does not depend on window focus (#12).
    taskInput.addEventListener("pointerdown", () => {
      openPicker();
    });
    taskInput.addEventListener("blur", () => {
      closePicker();
    });
    // The picker's keys live on the input (the list has no tab stops —
    // the focus trap and Tab order stay exactly the timer page's):
    // arrows walk, Enter adopts the active row, Esc closes the picker
    // alone. Everything propagates to the panel only when closed.
    taskInput.addEventListener("keydown", (event: KeyboardEvent) => {
      if (!pickerOpen) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePicker();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        moveActive(event.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (event.key === "Enter" && pickerActive >= 0) {
        event.preventDefault();
        event.stopPropagation();
        void adoptCandidate(pickerActive);
      }
    });
    // The clear affordance (FR-7): drop the link, keep the free-text
    // task — hidden unless a link is active (data-flow-linked styles).
    const taskClear = htmlEl(doc, "button", {
      class: "flow-task-clear",
      type: "button",
      title: getString("task-picker-clear"),
      "aria-label": getString("task-picker-clear"),
      "data-flow-action": "clear-link",
    });
    taskClear.append(icon(doc, "close", 10));
    // Candidate rows adopt on pointerdown — before any blur, and with
    // the default suppressed the input keeps focus: no blur-close
    // race, no scroll jump, the click never needs to land.
    pickerList = htmlEl(doc, "div", { class: "flow-task-picker-list" });
    pickerList.addEventListener("pointerdown", (event) => {
      const row = (event.target as Element).closest("[data-flow-candidate]");
      if (!row) {
        return;
      }
      event.preventDefault();
      void adoptCandidate(Number(row.getAttribute("data-flow-candidate")));
    });
    pickerEl = htmlEl(
      doc,
      "div",
      {
        class: "flow-task-picker",
        role: "listbox",
        "aria-label": getString("task-picker-label"),
        hidden: "true",
      },
      pickerList,
    );
    taskRow = htmlEl(
      doc,
      "div",
      { class: "flow-task-row" },
      taskInput,
      taskClear,
      pickerEl,
    );

    // The tag chips line (FR-9 / #14): color-dot chips + the add-tag
    // affordance; the editor input and its suggestion rows live in the
    // same line, revealed while editing (data-flow-tag-edit styles).
    if (session) {
      session.setTags(taskTags);
    }
    tagSuggest = htmlEl(doc, "div", {
      class: "flow-tag-suggest-list",
      role: "listbox",
      "aria-label": getString("tag-suggestions-label"),
    });
    tagInput = htmlEl(doc, "input", {
      class: "flow-tag-input",
      type: "text",
      placeholder: getString("tag-input-placeholder"),
      "aria-label": getString("tag-add"),
      "data-flow-field": "tag",
    }) as HTMLInputElement;
    tagInput.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeTagEditor();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        addTag(tagInput.value);
        tagInput.value = "";
        void refreshTagSuggestions();
        return;
      }
      // The picker's keys (FR-7): the arrows walk into the suggestion
      // rows — real buttons, so Enter on one adopts it natively — and
      // the editor stays open while focus is inside its own list.
      if (
        tagEditorOpen &&
        (event.key === "ArrowDown" || event.key === "ArrowUp")
      ) {
        const rows = suggestionRows();
        const row = event.key === "ArrowDown" ? rows[0] : rows[rows.length - 1];
        if (row) {
          event.preventDefault();
          event.stopPropagation();
          row.focus();
        }
      }
    });
    tagInput.addEventListener("blur", (event: FocusEvent) => {
      // The editor closes when the caret leaves the tags row — except
      // into the row's own list: a press on a suggestion moves focus to
      // the pressed button (Gecko runs pointerdown's focus default even
      // when the press is canceled), and that press must still land.
      // `relatedTarget` names where focus goes; the check duck-types
      // the node (cross-realm instanceof is unreliable in the sandbox).
      const next = event.relatedTarget as { nodeType?: number } | null;
      if (
        next &&
        next.nodeType === 1 &&
        tagsRow.contains(next as unknown as Node)
      ) {
        return;
      }
      closeTagEditor();
    });
    // A suggestion row adopts on the press itself — the picker's rule:
    // before any focus move can blur the input and empty the list, so
    // the click that follows only finds the work done. (Waiting for the
    // click is what made a real press adopt nothing: the blur closed
    // the editor and detached the row first — a synthetic event pair
    // never shows it, a real pointer does.) The default is suppressed
    // as well, which keeps the caret in the input on engines that honor
    // it; the mousedown twin covers the engines that dispatch it anyway.
    const pressKeepsCaret = (event: Event): void => {
      if ((event.target as Element).closest("button")) {
        event.preventDefault();
      }
    };
    tagSuggest.addEventListener("pointerdown", (event) => {
      const row = (event.target as Element).closest("[data-flow-action]");
      if (!row) {
        return;
      }
      pressKeepsCaret(event);
      if (row.getAttribute("data-flow-action") === "tag-suggest") {
        adoptSuggestion(row.getAttribute("data-flow-tag") ?? "");
      }
    });
    tagSuggest.addEventListener("mousedown", pressKeepsCaret);
    // The click is the keyboard's door (Enter / Space on a focused row)
    // and the pointer's harmless echo; the caret returns to the input so
    // the next tag is a keystroke away.
    tagSuggest.addEventListener("click", (event) => {
      const row = (event.target as Element).closest(
        '[data-flow-action="tag-suggest"]',
      );
      if (!row) {
        return;
      }
      adoptSuggestion(row.getAttribute("data-flow-tag") ?? "");
      tagInput.focus();
    });
    tagSuggest.addEventListener("keydown", (event: KeyboardEvent) => {
      const rows = suggestionRows();
      const index = rows.indexOf(event.target as HTMLElement);
      if (index < 0) {
        return;
      }
      if (event.key === "Escape") {
        // The editor's Escape (the input's own rule): the editor closes
        // alone, the popover stays, and the caret comes back.
        event.preventDefault();
        event.stopPropagation();
        closeTagEditor();
        tagInput.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const next =
          event.key === "ArrowDown" ? rows[index + 1] : rows[index - 1];
        if (next) {
          next.focus();
        } else {
          tagInput.focus(); // walked off the end: back to the input
        }
      }
    });
    tagsRow = htmlEl(
      doc,
      "div",
      { class: "flow-task-tags" },
      tagInput,
      tagSuggest,
    );
    renderTags();

    const ring = svgEl(
      doc,
      "svg",
      {
        class: "flow-ring",
        width: RING_SIZE,
        height: RING_SIZE,
        viewBox: `0 0 ${RING_SIZE} ${RING_SIZE}`,
        "aria-hidden": "true",
      },
      svgEl(doc, "circle", {
        class: "flow-ring-track",
        cx: RING_SIZE / 2,
        cy: RING_SIZE / 2,
        r: ringRadius,
        fill: "none",
        "stroke-width": RING_STROKE,
      }),
      svgEl(doc, "circle", {
        class: "flow-ring-progress",
        cx: RING_SIZE / 2,
        cy: RING_SIZE / 2,
        r: ringRadius,
        fill: "none",
        "stroke-width": RING_STROKE,
        "stroke-linecap": "round",
        "stroke-dasharray": ringLength,
        "stroke-dashoffset": ringLength,
      }),
    );
    countdown = htmlEl(doc, "div", { class: "flow-countdown" }, "25:00");
    ringSub = htmlEl(doc, "div", { class: "flow-ring-sub" });
    const ringCenter = htmlEl(
      doc,
      "div",
      { class: "flow-ring-center" },
      countdown,
      ringSub,
    );
    const ringWrap = htmlEl(
      doc,
      "div",
      { class: "flow-ring-wrap" },
      ring,
      ringCenter,
    );
    // Today's tally under the ring (#73): the completed focus sessions
    // of the FR-6 day and the day's focus time, both from the goal
    // snapshot the footer already reads — one definition of "today",
    // one definition of "completed", never a second read. One calm,
    // centered line beneath the countdown: the count carries the state
    // accent, the caption and the time stay quiet.
    todayCount = htmlEl(doc, "span", { class: "flow-today-count" }, "0");
    const today = htmlEl(
      doc,
      "div",
      { class: "flow-today" },
      todayCount,
      htmlEl(
        doc,
        "span",
        { class: "flow-today-caption" },
        getString("today-caption"),
      ),
      (todayTime = htmlEl(doc, "span", { class: "flow-today-time" }, "0m")),
    );
    const ringBlock = htmlEl(
      doc,
      "div",
      { class: "flow-ring-block" },
      ringWrap,
      today,
    );

    dotsRow = htmlEl(doc, "div", { class: "flow-dots" });

    switcherButtons = new Map();
    const switcher = htmlEl(
      doc,
      "div",
      {
        class: "flow-switcher",
        role: "group",
        "aria-label": getString("switcher-label"),
      },
      ...(["focus", "shortBreak", "longBreak"] as TimerPhase[]).map((phase) => {
        const button = htmlEl(doc, "button", {
          class: "flow-switcher-btn",
          type: "button",
          "aria-pressed": "false",
          "data-flow-phase": phase,
        });
        button.textContent = getString(PHASE_LABEL_KEY[phase]);
        switcherButtons.set(phase, button);
        return button;
      }),
    );

    skipButton = htmlEl(doc, "button", {
      class: "flow-btn-sec",
      type: "button",
      title: getString("control-skip"),
      "aria-label": getString("control-skip"),
      "data-flow-action": "skip",
    });
    skipButton.append(icon(doc, "skip", 18));
    mainButton = htmlEl(doc, "button", {
      class: "flow-btn-main",
      type: "button",
      "aria-label": getString("control-start"),
      "data-flow-action": "toggle",
    });
    mainButton.append(icon(doc, "play", 22));
    stopButton = htmlEl(doc, "button", {
      class: "flow-btn-sec",
      type: "button",
      title: getString("control-stop"),
      "aria-label": getString("control-stop"),
      "data-flow-action": "stop",
    });
    stopButton.append(icon(doc, "stop", 18));
    // The emergency exit (FR-5): visible only while a focus interval
    // is locked, and completed only by holding it for the full 3 s —
    // a click (or any early release) never ends a session.
    holdButton = htmlEl(doc, "button", {
      class: "flow-btn-hold",
      type: "button",
      title: getString("commitment-hold-hint"),
      "aria-label": getString("commitment-hold"),
      "data-flow-action": "hold",
    });
    holdButton.append(
      icon(doc, "exit", 18),
      htmlEl(doc, "span", { class: "flow-hold-fill" }),
    );
    holdButton.addEventListener("pointerdown", startHold);
    holdButton.addEventListener("pointerup", cancelHold);
    holdButton.addEventListener("pointerleave", cancelHold);
    holdButton.addEventListener("pointercancel", cancelHold);
    holdButton.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === " " || event.key === "Enter") {
        // No native click activation — the hold, not a press, ends it.
        event.preventDefault();
        startHold();
      }
    });
    holdButton.addEventListener("keyup", cancelHold);
    holdButton.addEventListener("blur", cancelHold);
    const controls = htmlEl(
      doc,
      "div",
      { class: "flow-controls" },
      skipButton,
      mainButton,
      stopButton,
      holdButton,
    );

    // The goal footer (FR-6 / #11, §2.2 item 6): streak label + the
    // day's progress bar. Empty until the first snapshot resolves;
    // refreshed on open and on every interval end (a phase change is
    // exactly when the log gains a record) — never per tick.
    goalStreak = htmlEl(doc, "span", { class: "flow-goal-streak" });
    goalProgress = htmlEl(doc, "span", { class: "flow-goal-progress" });
    const goalBar = htmlEl(
      doc,
      "div",
      { class: "flow-goal-bar", role: "progressbar" },
      htmlEl(doc, "div", { class: "flow-goal-fill" }),
    );
    // The reading autopilot toggle (FR-11 / #19): one click flips the
    // `autopilot` pref; the autopilot's own pref observer follows.
    autopilotToggle = htmlEl(
      doc,
      "button",
      {
        class: "flow-log-btn flow-autopilot-toggle",
        type: "button",
        "data-flow-action": "autopilot-toggle",
        "aria-pressed": "false",
        title: getString("autopilot-toggle-hint"),
      },
      getString("autopilot-toggle"),
    );
    // Zen mode (FR-14 / #23) sits beside the autopilot: the two reading
    // modes together are the plugin's "deep reading" composition (with
    // the soundscape strip right below). The same pref-free shape as
    // the autopilot chip: `aria-pressed` mirrors the window's zen state.
    zenToggle = htmlEl(
      doc,
      "button",
      {
        class: "flow-log-btn flow-zen-toggle",
        type: "button",
        "data-flow-action": "zen-toggle",
        "aria-pressed": "false",
      },
      getString("zen-toggle"),
    ) as HTMLButtonElement;
    // The two reading modes share their own line under the goal — their
    // content widths never fit beside the readout in a 340 px popover.
    const modeRow = htmlEl(
      doc,
      "div",
      { class: "flow-mode-row" },
      autopilotToggle,
      zenToggle,
    );
    const goalFooter = htmlEl(
      doc,
      "div",
      { class: "flow-goal-footer" },
      goalStreak,
      goalBar,
      goalProgress,
      modeRow,
    );

    // The soundscape strip (§2.2 item 7) closes the timer view; the
    // mixer view it opens is the popover's second page (§2.4). The strip's
    // metronome toggle lights only while ticks sound — the sound service's
    // rule: the pref and a running focus interval (#69).
    soundscapeUI = createSoundscapeUI({
      doc,
      engine,
      metronomeSounding: () => {
        const snapshot = timer.getSnapshot();
        return snapshot.status === "running" && snapshot.phase === "focus";
      },
    });
    // The session log view (§2.5) is the third page; its source is the
    // session service passed by the toolbar (FR-8 / #13 item 4).
    logView = createLogView({ doc, source: log });
    // The tag manager page (§2.8) is the fourth page; it counts and
    // rewrites the session service's log (FR-9), and a rename reaches
    // the live chips so the current session follows the new name too.
    tagView = createTagView({
      doc,
      service: tags,
      dialogs: tagDialogs ?? popoverTagDialogs(win),
      onRenamed: (from, to) => {
        if (
          taskTags.some(
            (tag) => tag.toLocaleLowerCase() === from.toLocaleLowerCase(),
          )
        ) {
          commitTags(
            taskTags.map((tag) =>
              tag.toLocaleLowerCase() === from.toLocaleLowerCase() ? to : tag,
            ),
          );
        }
      },
    });

    timerView = htmlEl(
      doc,
      "div",
      { class: "flow-view flow-view-timer" },
      header,
      taskRow,
      tagsRow,
      ringBlock,
      dotsRow,
      switcher,
      controls,
      goalFooter,
    );
    // No mixer (no AudioContext — the spike #4 fallback) → no strip:
    // the popover stays exactly the FR-2 surface, focus trap included,
    // and the mixer page is unreachable.
    if (engine?.mixer) {
      timerView.append(soundscapeUI.strip);
    }

    root.append(timerView);
    root.addEventListener("click", onCommand);
    root.addEventListener("keydown", onKeyDown);
    return root;
  }

  function onCommand(event: Event): void {
    const target = event.target as Element;
    const action = target
      .closest("[data-flow-action]")
      ?.getAttribute("data-flow-action");
    const phase = target
      .closest("[data-flow-phase]")
      ?.getAttribute("data-flow-phase");
    // Defense in depth (FR-5): the locked state is also reflected on the
    // controls themselves, but every path that could end a focus
    // interval early re-checks the lock here.
    const locked = isFocusLocked(timer);
    if (phase === "focus" || phase === "shortBreak" || phase === "longBreak") {
      // Switching intervals mid-focus behaves exactly like skip — the
      // commitment lock gates it the same way.
      if (!locked) {
        timer.startPhase(phase);
      }
      return;
    }
    switch (action) {
      case "toggle":
        toggleRun();
        break;
      case "commitment":
        // The pref is the single truth (#71): turning it on locks a
        // running focus interval at once; turning it off leaves an
        // engaged lock in place until the interval ends (isFocusLocked).
        setPref("commitmentMode", !getPref("commitmentMode"));
        applyState();
        break;
      case "skip":
        if (!locked) {
          timer.skip();
        }
        break;
      case "stop":
        if (!locked) {
          timer.reset();
        }
        break;
      case "hold":
        // Press-and-hold only (FR-5): the button's pointer/key handlers
        // own the hold; a click is always an early release and cancels.
        break;
      case "clear-link":
        // The task row's clear affordance (FR-7): drop the link, keep
        // the free-text task. The input stays the truth it already is.
        session?.clearLink();
        syncTaskRow();
        break;
      case "autopilot-toggle":
        // FR-11: the pref is the single truth; the autopilot observer
        // starts or leaves the run the moment it flips.
        setPref("autopilot", !getPref("autopilot"));
        applyState();
        break;
      case "zen-toggle": {
        // FR-14: the window's zen UI owns the state. Entering zen makes
        // the popover close — the HUD is the timer surface in zen; a
        // toggle that could not act (no reader) keeps the popover open
        // and says why in its toast.
        const wasActive = isZenActive(win);
        toggleZenForWindow(win);
        if (!wasActive && isZenActive(win)) {
          close();
        } else {
          applyState();
        }
        break;
      }
      case "tag-add":
        openTagEditor();
        break;
      case "tag-remove": {
        // The chip's × glyph — the closest chip's tag comes along.
        const chip = target.closest(".flow-tag-chip");
        const tag = chip?.querySelector(".flow-tag-name")?.textContent ?? "";
        if (tag) {
          removeTag(tag);
        }
        break;
      }
      case "tag-suggest": {
        // A click that did not begin with a press on the row (a
        // script's `.click()`): the same adoption the press performs.
        const row = target.closest('[data-flow-action="tag-suggest"]');
        adoptSuggestion(row?.getAttribute("data-flow-tag") ?? "");
        break;
      }
      case "tag-manage":
        // The tag manager is the popover's own page (§2.8) — one click
        // from the editor, never a trip to the preferences.
        showView("tags");
        break;
      case "preferences":
        openPreferences();
        break;
      case "close":
        close();
        break;
      case "mixer":
        showView("mixer");
        break;
      case "log":
        showView("log");
        break;
      case "stats":
        // FR-12: the dashboard is a window overlay, so the popover
        // makes room — the host window owns what opens next.
        onOpenStats?.();
        close();
        break;
      case "todo":
        // FR-17: the To-Do window is a window overlay as well.
        onOpenTodo?.();
        close();
        break;
      case "back":
        showView("timer");
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------
  // Views (§2.4, §2.5, §2.8): the timer page, the mixer page, the log
  // page and the tag manager page — exactly one attached at a time, so
  // tab order and the focus trap always match the visible page.
  // ------------------------------------------------------------------

  function showView(name: PopoverView): void {
    if (!panel) {
      return;
    }
    // Leaving the timer page closes its tag editor — the input goes
    // with the page, and the chips keep the session's tags.
    if (name !== "timer") {
      closeTagEditor();
    }
    panel.setAttribute("data-flow-view", name);
    if (name === "tags") {
      panel.replaceChildren(tagView.view);
      panel.setAttribute("aria-label", getString("tags-title"));
      void tagView.sync();
      (
        tagView.view.querySelector(
          '[data-flow-action="back"]',
        ) as HTMLElement | null
      )?.focus();
      return;
    }
    if (name === "mixer") {
      panel.replaceChildren(soundscapeUI.view);
      panel.setAttribute("aria-label", getString("mixer-title"));
      soundscapeUI.sync();
      (
        soundscapeUI.view.querySelector(
          '[data-flow-action="back"]',
        ) as HTMLElement | null
      )?.focus();
      return;
    }
    if (name === "log") {
      panel.replaceChildren(logView.view);
      panel.setAttribute("aria-label", getString("log-title"));
      logView.sync();
      (
        logView.view.querySelector(
          '[data-flow-action="back"]',
        ) as HTMLElement | null
      )?.focus();
      return;
    }
    panel.replaceChildren(timerView);
    applyState(); // restores the timer aria-label too
    (
      timerView.querySelector(".flow-strip-mixer") as HTMLElement | null
    )?.focus();
  }

  function toggleRun(): void {
    const { status } = timer.getSnapshot();
    if (status === "idle") {
      timer.startPhase("focus");
    } else if (status === "running") {
      timer.pause();
    } else {
      timer.resume();
    }
  }

  function openPreferences(): void {
    const open = (
      Zotero.Utilities.Internal as unknown as {
        openPreferences?: (paneID: string) => void;
      }
    ).openPreferences;
    if (typeof open === "function") {
      open.call(Zotero.Utilities.Internal, config.addonID);
    }
  }

  // ------------------------------------------------------------------
  // The emergency hold (FR-5 / #10): 3 seconds, deliberately slow
  // ------------------------------------------------------------------

  /**
   * Start the hold: press (pointer or Space/Enter) begins it, and the
   * window timer alone decides when it completes — the fill animation
   * is decoration, never the mechanism (prefers-reduced-motion keeps
   * the hold working with the animation off). The button's title and
   * aria-label carry the requirement up front.
   */
  function startHold(): void {
    if (holdActive || !isFocusLocked(timer)) {
      return;
    }
    holdActive = true;
    holdButton.setAttribute("data-flow-hold", "active");
    holdHandle = win.setTimeout(() => {
      finishHold();
    }, holdMs);
  }

  /** Let go early (release, leave, key up, focus loss, close, unlock). */
  function cancelHold(): void {
    if (!holdActive) {
      return;
    }
    holdActive = false;
    if (holdHandle !== null) {
      win.clearTimeout(holdHandle);
      holdHandle = null;
    }
    holdButton.removeAttribute("data-flow-hold");
  }

  /**
   * The full 3 s elapsed: end the interval honestly. The record is
   * marked broken *before* `reset()` — the marker rides the phaseChange
   * the engine emits while leaving the interval — and the quiet toast
   * reports what was actually logged. If the interval completed during
   * the hold, it ended on its own: nothing to break, nothing to reset.
   */
  function finishHold(): void {
    if (!holdActive) {
      return;
    }
    cancelHold();
    if (!isFocusLocked(timer)) {
      return;
    }
    const { elapsedMs } = timer.getSnapshot();
    session?.markNextSessionBroken();
    timer.reset();
    if (getPref("toastNotifications")) {
      showFlowToast({
        win,
        title: getString("commitment-broken-toast-title"),
        body: getString("commitment-broken-toast-body", {
          args: { minutes: Math.round((elapsedMs / 60_000) * 10) / 10 },
        }),
      });
    }
  }

  // ------------------------------------------------------------------
  // Keyboard (§2.2): Space / ArrowRight / Esc / focus trap
  // ------------------------------------------------------------------

  function onKeyDown(event: KeyboardEvent): void {
    if (!panel) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    const target = event.target as HTMLElement;
    const interactive = target.closest("button, input");
    // #51: a focused button keeps its native Space, but it has no use
    // for → — after clicking a control, the skip key still skips.
    const textEntry = Boolean(
      target.closest("input, textarea, select, [contenteditable=true]"),
    );
    // Space and ArrowRight drive the engine only on the timer page —
    // the page actually on screen owns its keys, the same parity rule
    // the focus trap applies to tab order.
    const onTimerView = panel.getAttribute("data-flow-view") === "timer";
    if (event.key === "ArrowRight" && !textEntry && onTimerView) {
      event.preventDefault();
      // Commitment lock (FR-5): the skip key is inert while focus is
      // locked — swallowed, not merely ignored, so the key cannot drift
      // focus out of the trap. Only the 3-second hold ends the interval.
      if (!isFocusLocked(timer)) {
        timer.skip();
      }
      return;
    }
    if (
      (event.key === " " || event.code === "Space") &&
      !interactive &&
      onTimerView
    ) {
      event.preventDefault();
      toggleRun();
      return;
    }
    if (event.key === "Tab") {
      trapFocus(event);
    }
  }

  function focusables(): HTMLElement[] {
    if (!panel) {
      return [];
    }
    // Exactly one view is attached (showView) — scope the trap to it.
    const scope = (panel.querySelector(".flow-view") as HTMLElement) ?? panel;
    return [
      ...scope.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input, [tabindex]:not([tabindex='-1'])",
      ),
      // #51: a control the page keeps in the DOM but hides — the tag
      // editor's input and suggestion rows while the editor is closed,
      // the task row's clear button while nothing is linked — is no stop
      // at all. The browser's Tab steps over it; a trap that counted it
      // could move focus onto a control nobody can see, or wrap at a
      // hidden end and leave the visible end open to the chrome behind.
      // `checkVisibility` reads the styles (no layout needed).
    ].filter((el) => el.checkVisibility());
  }

  function trapFocus(event: KeyboardEvent): void {
    const items = focusables();
    if (items.length === 0) {
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = doc.activeElement;
    // #51: the panel root itself holds focus on open — a Shift+Tab from
    // there must wrap too, or focus escapes to the chrome behind it.
    const outside = !active || !items.includes(active as HTMLElement);
    if (event.shiftKey && (active === first || outside)) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (active === last || (outside && active === panel))
    ) {
      event.preventDefault();
      first.focus();
    }
  }

  // ------------------------------------------------------------------
  // Rendering (driven by engine events; 1 Hz while running)
  // ------------------------------------------------------------------

  function applyState(): void {
    if (!panel) {
      return;
    }
    const snapshot = timer.getSnapshot();
    const cfg = timer.getConfig();
    const flowState: FlowState = flowStateOf(snapshot.phase, snapshot.status);
    const idle = snapshot.status === "idle";
    const locked = isFocusLocked(timer);
    autopilotToggle?.setAttribute(
      "aria-pressed",
      String(Boolean(getPref("autopilot"))),
    );
    // The zen chip (FR-14) mirrors the window's zen state; its hint
    // names the two ways out — Escape, and the shortcut when one is set.
    if (zenToggle) {
      const zenOn = isZenActive(win);
      zenToggle.setAttribute("aria-pressed", String(zenOn));
      const spec = parseShortcutPref("shortcutZen");
      zenToggle.title = spec
        ? getString("zen-toggle-hint", {
            args: { key: formatShortcutDisplay(spec, Boolean(Zotero.isMac)) },
          })
        : getString("zen-toggle-hint-no-key");
    }

    panel.setAttribute("data-flow-state", flowState);
    // One attribute carries the commitment lock (FR-5) for every surface
    // CSS manages: the hidden stop, the revealed hold button, the header
    // lock glyph. Any transition that unlocks also cancels an in-flight
    // hold — the interval ended on its own, so there is nothing left to
    // exit.
    if (locked) {
      panel.setAttribute("data-flow-commitment", "true");
    } else {
      panel.removeAttribute("data-flow-commitment");
      cancelHold();
    }

    // Header
    title.textContent = getString(
      idle
        ? "popover-title-idle"
        : snapshot.phase === "focus"
          ? "popover-title-focus"
          : snapshot.phase === "shortBreak"
            ? "popover-title-short-break"
            : "popover-title-long-break",
    );
    // While the mixer or log page is attached, the panel carries that
    // page's label (set by showView) — engine events must not rewrite it.
    if (panel.getAttribute("data-flow-view") === "timer") {
      panel.setAttribute("aria-label", title.textContent);
    }
    // The commitment toggle (#71): the pref decides the glyph and the
    // label; the engaged lock (above) adds the accent through CSS.
    const commitmentOn = Boolean(getPref("commitmentMode"));
    commitmentToggle.setAttribute("aria-pressed", String(commitmentOn));
    const commitmentLabel = getString(
      commitmentOn ? "commitment-toggle-on" : "commitment-toggle-off",
    );
    commitmentToggle.setAttribute("aria-label", commitmentLabel);
    commitmentToggle.title = commitmentLabel;
    commitmentToggle.replaceChildren(
      icon(doc, commitmentOn ? "lock" : "lockOpen", 14),
    );

    // Ring + countdown
    const previewMs = idle ? cfg.focusMinutes * 60_000 : snapshot.remainingMs;
    countdown.textContent = formatCountdown(previewMs);
    const progress = idle
      ? 0
      : snapshot.plannedMs > 0
        ? snapshot.elapsedMs / snapshot.plannedMs
        : 0;
    panel
      .querySelector(".flow-ring-progress")
      ?.setAttribute(
        "stroke-dashoffset",
        String(dashOffset(ringLength, progress)),
      );

    // Sub-label: "focus · 3 of 4" ("paused — …" while paused)
    const dots = snapshot.dots;
    const phaseName = getString(
      idle ? "interval-focus" : PHASE_LABEL_KEY[snapshot.phase ?? "focus"],
    );
    ringSub.textContent = getString(
      snapshot.status === "paused" ? "ring-label-paused" : "ring-label",
      { args: { phase: phaseName, done: dots.filled, total: dots.total } },
    );

    // Session dots
    renderDots(dots);

    // Switcher
    for (const [phase, button] of switcherButtons) {
      button.setAttribute(
        "aria-pressed",
        String(!idle && snapshot.phase === phase),
      );
      // Locked focus gates the switcher too (FR-5): switching intervals
      // mid-focus ends the focus early — the same lock as skip / stop.
      button.disabled = locked;
    }

    // Controls
    skipButton.disabled = idle || locked;
    stopButton.disabled = idle || locked;
    // The hold exists only while locked — disabled otherwise so the
    // focus trap (button:not([disabled])) never targets a hidden control.
    holdButton.disabled = !locked;
    if (idle) {
      mainButton.setAttribute("aria-label", getString("control-start"));
      mainButton.title = getString("control-start");
      mainButton.replaceChildren(icon(doc, "play", 22));
    } else if (snapshot.status === "running") {
      mainButton.setAttribute("aria-label", getString("control-pause"));
      mainButton.title = getString("control-pause");
      mainButton.replaceChildren(icon(doc, "pause", 22));
    } else {
      mainButton.setAttribute("aria-label", getString("control-resume"));
      mainButton.title = getString("control-resume");
      mainButton.replaceChildren(icon(doc, "play", 22));
    }

    // Soundscape surfaces (FR-4): reflect the live mixer state —
    // interval switches apply remembered mixes between ticks.
    soundscapeUI.sync();

    // Task row (FR-7 / #12): the link's frozen title — picked up here
    // so a late auto-detect or a rebuild lands without its own event;
    // never while free text is being typed (the input is the truth).
    if (doc.activeElement !== taskInput) {
      syncTaskRow();
    } else if (session && !session.currentLink) {
      taskRow.removeAttribute("data-flow-linked");
    }
  }

  function renderDots(dots: {
    total: number;
    filled: number;
    current: boolean;
  }): void {
    dotsRow.replaceChildren();
    dotsRow.setAttribute(
      "aria-label",
      getString("dots-label", {
        args: { filled: dots.filled, total: dots.total },
      }),
    );
    for (let i = 0; i < dots.total; i += 1) {
      const state =
        i < dots.filled
          ? "filled"
          : dots.current && i === dots.filled
            ? "current"
            : "future";
      dotsRow.append(
        htmlEl(doc, "span", {
          class: "flow-dot",
          "data-flow-dot": state,
        }),
      );
    }
  }

  // ------------------------------------------------------------------
  // The goal footer (FR-6 / #11): refreshed on open + interval ends
  // ------------------------------------------------------------------

  /**
   * Re-read the goal snapshot and render the footer: the streak
   * label (only from a 2-day run — a 1-day streak is noise), the
   * day's progress text, and the 4 px bar (full + the streak line in
   * the accent once the goal is met). Failures are logged — the
   * footer simply keeps its last rendered state.
   */
  async function refreshGoal(): Promise<void> {
    if (!panel || !stats || goalPending) {
      return;
    }
    goalPending = true;
    try {
      const goal = await stats.getGoalSnapshot();
      if (!panel) {
        return; // the popover closed while the read was in flight
      }
      const sessionsMode = getPref("goalMode") === "sessions";
      const target = sessionsMode
        ? Math.max(1, Math.round(Number(getPref("goalSessions")) || 1))
        : Math.max(1, Math.round(Number(getPref("goalMinutes")) || 1));
      const done = sessionsMode
        ? goal.completedFocusSessions
        : Math.round(goal.focusMinutes);
      const fraction = Math.min(1, Math.max(0, done / target));
      goalStreak.textContent =
        goal.streak.current >= 2
          ? getString("goal-streak", { args: { count: goal.streak.current } })
          : "";
      goalProgress.textContent = getString(
        sessionsMode ? "goal-progress-sessions" : "goal-progress-minutes",
        { args: { done, total: target } },
      );
      // The tally under the ring (#73) rides the same snapshot: the
      // sessions-goal rule (focus records with completed: true) over
      // the one FR-6 day window, so it equals the sessions-mode footer
      // and the dashboard's Today card by construction.
      todayCount.textContent = String(goal.completedFocusSessions);
      todayCount.setAttribute(
        "aria-label",
        getString("today-count-aria", {
          args: { count: goal.completedFocusSessions },
        }),
      );
      todayTime.textContent = formatFocusDuration(goal.focusMinutes);
      const bar = panel.querySelector(".flow-goal-bar");
      const fill = bar?.querySelector(".flow-goal-fill");
      if (bar && fill) {
        bar.setAttribute("aria-valuemin", "0");
        bar.setAttribute("aria-valuemax", String(target));
        bar.setAttribute("aria-valuenow", String(done));
        (fill as HTMLElement).style.width = `${Math.round(fraction * 100)}%`;
      }
      if (goal.streak.goalMetToday) {
        (bar?.parentElement as HTMLElement | null)?.setAttribute(
          "data-flow-goal-met",
          "true",
        );
      } else {
        (bar?.parentElement as HTMLElement | null)?.removeAttribute(
          "data-flow-goal-met",
        );
      }
    } catch (error) {
      ztoolkit.log(`Goal snapshot failed: ${String(error)}`);
    } finally {
      goalPending = false;
    }
  }

  // ------------------------------------------------------------------
  // Open / close / positioning
  // ------------------------------------------------------------------

  function open(forAnchor: Element): void {
    if (panel) {
      position(forAnchor);
      applyState();
      void refreshGoal();
      return;
    }
    anchor = forAnchor;
    panel = buildPanel();
    doc.documentElement!.appendChild(panel);
    position(forAnchor);
    applyState();
    timer.on("tick", applyState);
    timer.on("phaseChange", applyState);
    timer.on("statusChange", applyState);
    // A phase change is exactly when the log gains a record — the
    // goal footer rides it (FR-6), never the 1 Hz tick.
    timer.on("phaseChange", refreshGoal);
    // The pane's checkbox (or a restore) flips the pref without an engine
    // event: the toggle re-renders the moment that happens (#71).
    if (commitmentObserver === null) {
      commitmentObserver = Zotero.Prefs.registerObserver(
        `${config.prefsPrefix}.commitmentMode`,
        applyState,
        true,
      );
    }
    // The zen chip follows the mode however it flips (FR-14) — the
    // shortcut and the HUD's × are not this chip.
    if (unsubscribeZen === null) {
      unsubscribeZen = onZenChange((changedWin, _active) => {
        if (changedWin === win) {
          applyState();
        }
      });
    }
    void refreshGoal();
    previouslyFocused = doc.activeElement;
    panel.focus();
  }

  function unwatchCommitmentPref(): void {
    if (commitmentObserver !== null) {
      Zotero.Prefs.unregisterObserver(commitmentObserver);
      commitmentObserver = null;
    }
  }

  function position(forAnchor: Element): void {
    if (!panel) {
      return;
    }
    const rect = forAnchor.getBoundingClientRect();
    const viewportWidth = doc.documentElement!.clientWidth;
    const viewportHeight = doc.documentElement!.clientHeight;
    let left = Math.round(rect.left);
    let top = Math.round(rect.bottom + 8);
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    const box = panel.getBoundingClientRect();
    if (box.right > viewportWidth - 8) {
      left = Math.max(8, viewportWidth - 8 - box.width);
    }
    if (box.bottom > viewportHeight - 8) {
      top = Math.max(8, Math.round(rect.top) - box.height - 8);
    }
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  function close(): void {
    if (!panel) {
      return;
    }
    // The picker dies with the popover (FR-7): closing is a release of
    // the search, not a decision — the in-flight search is dropped.
    closePicker();
    closeTagEditor();
    // An in-flight hold dies with the popover (FR-5): closing is a
    // release, not a held decision.
    cancelHold();
    timer.off("tick", applyState);
    timer.off("phaseChange", applyState);
    timer.off("statusChange", applyState);
    timer.off("phaseChange", refreshGoal);
    unwatchCommitmentPref();
    unsubscribeZen?.();
    unsubscribeZen = null;
    panel.remove();
    panel = null;
    anchor = null;
    // Cross-realm instanceof is unreliable in the bootstrap sandbox —
    // duck-type the focus capability instead.
    if (
      previouslyFocused &&
      previouslyFocused.isConnected &&
      typeof (previouslyFocused as HTMLElement).focus === "function"
    ) {
      (previouslyFocused as HTMLElement).focus();
    }
    previouslyFocused = null;
  }

  function onWindowMouseDown(event: Event): void {
    if (!panel || !anchor) {
      return;
    }
    const target = event.target as Element | null;
    if (!target) {
      return;
    }
    if (
      panel.contains(target) ||
      anchor.contains(target) ||
      target === anchor
    ) {
      return;
    }
    close();
  }

  win.addEventListener("mousedown", onWindowMouseDown, true);

  return {
    open,
    close,
    toggle(forAnchor: Element) {
      if (panel) {
        close();
      } else {
        open(forAnchor);
      }
    },
    isOpen: () => panel !== null,
    showView,
    destroy() {
      close();
      win.removeEventListener("mousedown", onWindowMouseDown, true);
    },
  };
}

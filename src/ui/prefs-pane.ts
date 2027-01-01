import { config } from "../../package.json";
import { clampTimerConfig, TIMER_LIMITS } from "../core/timer";
import {
  eventToShortcutPref,
  formatShortcutDisplay,
  getPercentPref,
  getPref,
  getScrollPresets,
  parseShortcutPref,
  setPref,
  SHORTCUT_PREFS,
  type ShortcutPrefKey,
  type ShortcutSpec,
} from "../store/prefs";
import { getString } from "../utils/locale";
import { zoteroDataHost } from "./file-dialogs";
import { bindDataSection } from "./prefs-data";
import { bindTagSection } from "./prefs-tags";
import { findKeyConflict, SHORTCUT_KEYSET_ID } from "./shortcut-helpers";
import { openTagsPageForWindow } from "./toolbar";

/**
 * The preference pane (FR-1–FR-3 / #9): real controls replacing the
 * Phase 0 placeholders.
 *
 * Zotero parses `addon/content/preferences.xhtml` (as XUL) into its
 * Preferences window and fires `load` on the pane root; the markup's
 * `onload` calls `hooks.onPrefsEvent`, which lands here with the pane's
 * window. Everything is bound manually — reads through `getPref`,
 * writes through `setPref` (typed src/store/prefs.ts), never Zotero's
 * verbatim `preference=` binding — and every write takes effect at
 * once: timer prefs reconfigure the engine (`watchTimerPrefs`), sound
 * prefs ride the sound service's pref observers, behavior prefs are
 * read where they matter.
 *
 * The markup contract: a control carrying `data-flow-pref="<key>"` is
 * bound to that pref; `[data-flow-preview]` is a chime preview button;
 * `[data-flow-shortcut]` is a shortcut row (combo display, record and
 * clear buttons, conflict status); `[data-flow-action]` is a Data
 * section button (prefs-data.ts).
 */

const PANE_ID = `zotero-prefpane-${config.addonRef}`;
const STYLESHEET_HREF = `chrome://${config.addonRef}/content/preferences.css`;

/** The documented chime ids (addon/prefs.js / ARCHITECTURE §4). */
const CHIME_IDS = ["bell", "digital", "woodblock", "chime", "none"] as const;
type ChimeId = (typeof CHIME_IDS)[number];

/** Number inputs and their FR-1 ranges (the engine's own limits). */
type NumberPref = keyof typeof TIMER_LIMITS;
const NUMBER_LIMITS = TIMER_LIMITS;

/** The auto-scroll inputs and their FR-10 ranges (§2.1: 1–200 px/s). */
export const SCROLL_LIMITS = {
  scrollDefaultSpeed: { min: 1, max: 200 },
} as const;
/** The scroll inputs' documented defaults (addon/prefs.js). */
const SCROLL_FALLBACKS: Record<keyof typeof SCROLL_LIMITS, number> = {
  scrollDefaultSpeed: 8,
};
/** The pill's preset chips: three speeds stored as one comma string. */
const SCROLL_PRESET_COUNT = 3;
/** The documented presets (addon/prefs.js): Slow / Steady / Brisk. */
const SCROLL_PRESET_DEFAULTS = [4, 8, 12] as const;

/** The goal inputs and their FR-6 ranges. */
export const GOAL_LIMITS = {
  goalMinutes: { min: 15, max: 480 },
  goalSessions: { min: 1, max: 16 },
  dayStartHour: { min: 0, max: 6 },
} as const;
/** The goal inputs' documented defaults (addon/prefs.js). */
const GOAL_FALLBACKS: Record<keyof typeof GOAL_LIMITS, number> = {
  goalMinutes: 120,
  goalSessions: 8,
  dayStartHour: 0,
};

type ChimePref = "chimeFocus" | "chimeBreak";
type VolumePref = "chimeVolume" | "metronomeVolume";
type BoolPref =
  | "autoStartBreaks"
  | "autoStartFocus"
  | "resumeOnRestart"
  | "metronome"
  | "muteAll"
  | "titleCountdown"
  | "toastNotifications"
  | "systemNotifications"
  | "commitmentMode"
  | "autopilot"
  | "scrollPillAutoShow";

const BOOL_PREFS = new Set<string>([
  "autoStartBreaks",
  "autoStartFocus",
  "resumeOnRestart",
  "metronome",
  "muteAll",
  "titleCountdown",
  "toastNotifications",
  "systemNotifications",
  "commitmentMode",
  "autopilot",
  "scrollPillAutoShow",
]);

function isChimeId(value: string): value is ChimeId {
  return (CHIME_IDS as readonly string[]).includes(value);
}

/**
 * Initialize the pane inside `win` (the Zotero Preferences window).
 * Idempotent — Zotero loads a pane once per window session, the guard
 * covers double dispatch.
 */
export function onPrefsPaneLoad(win: Window): void {
  const doc = win.document;
  const root = doc.getElementById(PANE_ID);
  if (!root || root.hasAttribute("data-flow-pane-ready")) {
    return;
  }
  root.setAttribute("data-flow-pane-ready", "true");
  injectStylesheet(win);

  for (const el of root.querySelectorAll("[data-flow-pref]")) {
    const pref = el.getAttribute("data-flow-pref") ?? "";
    if (pref in NUMBER_LIMITS) {
      bindNumberInput(
        el,
        pref,
        NUMBER_LIMITS[pref as NumberPref],
        clampTimerConfig({})[pref as NumberPref],
      );
    } else if (pref in GOAL_LIMITS) {
      const goalPref = pref as keyof typeof GOAL_LIMITS;
      bindNumberInput(
        el,
        pref,
        GOAL_LIMITS[goalPref],
        GOAL_FALLBACKS[goalPref],
      );
    } else if (pref === "goalMode") {
      bindGoalModePicker(el);
    } else if (pref === "chimeFocus" || pref === "chimeBreak") {
      bindChimePicker(el, pref);
    } else if (pref === "chimeVolume" || pref === "metronomeVolume") {
      bindVolumeSlider(root, el, pref);
    } else if (BOOL_PREFS.has(pref)) {
      bindCheckbox(el, pref as BoolPref);
    }
  }

  // The auto-scroll section (#46 item 2): the default speed rides its
  // own hook so the generic pref loop stays the data-model mirror.
  for (const el of root.querySelectorAll("[data-flow-scroll-default]")) {
    bindNumberInput(
      el,
      "scrollDefaultSpeed",
      SCROLL_LIMITS.scrollDefaultSpeed,
      SCROLL_FALLBACKS.scrollDefaultSpeed,
    );
  }

  for (const el of root.querySelectorAll("[data-flow-preset]")) {
    bindScrollPreset(root, el, Number(el.getAttribute("data-flow-preset")));
  }

  for (const button of root.querySelectorAll("[data-flow-preview]")) {
    bindChimePreview(
      root,
      button,
      (button.getAttribute("data-flow-preview") ?? "") as ChimePref,
    );
  }

  // The metronome volume slider rides along with the metronome toggle.
  const metronomeBox = root.querySelector('[data-flow-pref="metronome"]');
  const metronomeVolume = root.querySelector(
    '[data-flow-pref="metronomeVolume"]',
  );
  if (metronomeBox && metronomeVolume) {
    const sync = () => {
      (metronomeVolume as unknown as HTMLInputElement).disabled = !(
        metronomeBox as unknown as { checked: boolean }
      ).checked;
    };
    metronomeBox.addEventListener("command", sync);
    sync();
  }

  for (const pref of SHORTCUT_PREFS) {
    bindShortcutRow(win, root, pref);
  }

  // The Data section (FR-13 / #22): folder, CSV export, backup, restore.
  bindDataSection(root, zoteroDataHost(win));

  // The Session tags section (FR-9 / #65): the door into the tag
  // manager page, which opens in this window's popover.
  bindTagSection(root, () => openTagsPageForWindow(win));
}

/**
 * The pane stylesheet, injected as an `xml-stylesheet` processing
 * instruction — the bootstrap-safe way to style chrome documents (the
 * same technique as the main-window styles). Idempotent per window.
 */
function injectStylesheet(win: Window): void {
  const doc = win.document;
  let node = doc.firstChild;
  while (node && node !== doc.documentElement) {
    if (
      node.nodeType === 7 /* Node.PROCESSING_INSTRUCTION_NODE */ &&
      node.nodeValue?.includes(STYLESHEET_HREF)
    ) {
      return;
    }
    node = node.nextSibling;
  }
  doc.insertBefore(
    doc.createProcessingInstruction(
      "xml-stylesheet",
      `href="${STYLESHEET_HREF}" type="text/css"`,
    ),
    doc.documentElement,
  );
}

// ---------------------------------------------------------------------
// Timer (FR-1)
// ---------------------------------------------------------------------

/**
 * A minutes/cycle/goal input: initialized from the pref, and on
 * `change` the value is parsed and clamped to its documented range
 * before it is written — the input shows the clamped result, so the
 * UI can never disagree with the stored pref.
 */
function bindNumberInput(
  el: Element,
  pref: string,
  limits: { min: number; max: number },
  fallback: number,
): void {
  const input = el as unknown as HTMLInputElement;
  const { min, max } = limits;
  const show = (value: number): void => {
    input.value = String(value);
  };
  const read = (): void => {
    const raw = Number(getPref(pref as never));
    show(Number.isFinite(raw) ? raw : fallback);
  };
  read();
  input.addEventListener("change", () => {
    const parsed = Number.parseInt(String(input.value ?? ""), 10);
    if (!Number.isFinite(parsed)) {
      read(); // Not a number — revert to the stored pref.
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    show(clamped);
    setPref(pref as never, clamped as never);
  });
}

/**
 * One of the pill's three preset speeds (FR-10 §2.1, #46 item 2): the
 * `scrollPresets` pref is a comma string (`4,8,12`); each input edits
 * its own slot, clamped to 1–200, and every sibling re-reads after a
 * write so a clamped value shows clamped everywhere.
 */
function bindScrollPreset(root: Element, el: Element, index: number): void {
  const input = el as unknown as HTMLInputElement;
  const limits = SCROLL_LIMITS.scrollDefaultSpeed;
  const fallback = SCROLL_FALLBACKS.scrollDefaultSpeed;
  const show = (): void => {
    const presets = getScrollPresets();
    input.value = String(
      presets[index] ?? SCROLL_PRESET_DEFAULTS[index] ?? fallback,
    );
  };
  show();
  input.addEventListener("change", () => {
    const parsed = Number.parseInt(String(input.value ?? ""), 10);
    if (!Number.isFinite(parsed)) {
      show(); // Not a number — revert to the stored presets.
      return;
    }
    const presets = getScrollPresets();
    while (presets.length < SCROLL_PRESET_COUNT) {
      presets.push(fallback);
    }
    presets[index] = Math.min(limits.max, Math.max(limits.min, parsed));
    setPref("scrollPresets", presets.slice(0, SCROLL_PRESET_COUNT).join(","));
    for (const sibling of root.querySelectorAll("[data-flow-preset]")) {
      const slot = Number(sibling.getAttribute("data-flow-preset"));
      (sibling as unknown as HTMLInputElement).value = String(
        getScrollPresets()[slot] ?? fallback,
      );
    }
  });
}

/** The goal-mode `<menulist>`: minutes/sessions, written on select. */
function bindGoalModePicker(el: Element): void {
  const list = el as unknown as { value: string };
  list.value = getPref("goalMode") === "sessions" ? "sessions" : "minutes";
  el.addEventListener("command", () => {
    if (list.value === "sessions" || list.value === "minutes") {
      setPref("goalMode", list.value);
    }
  });
}

// ---------------------------------------------------------------------
// Sounds (FR-3)
// ---------------------------------------------------------------------

/** A chime `<menulist>`: five documented ids, written on select. */
function bindChimePicker(el: Element, pref: ChimePref): void {
  const list = el as unknown as { value: string };
  const raw = String(getPref(pref));
  // Out-of-model values display as "none" (the engine's silent
  // fallback); the pref itself is only rewritten on user action.
  list.value = isChimeId(raw) ? raw : "none";
  el.addEventListener("command", () => {
    if (isChimeId(list.value)) {
      setPref(pref, list.value);
    }
  });
}

/** A chime preview button: plays the picker's current id right now. */
function bindChimePreview(
  root: Element,
  button: Element,
  pref: ChimePref,
): void {
  button.setAttribute("label", getString("prefpane-chime-preview"));
  button.addEventListener("command", () => {
    const picker = root.querySelector(`[data-flow-pref="${pref}"]`);
    const kind = picker
      ? String((picker as unknown as { value: string }).value)
      : "none";
    if (!isChimeId(kind) || kind === "none") {
      return;
    }
    // The shared engine — muteAll and chimeVolume apply inside it.
    addon.api.sound?.engine.playChime(kind);
  });
}

/** A 0–100 volume slider with its live percentage label. */
function bindVolumeSlider(root: Element, el: Element, pref: VolumePref): void {
  const input = el as unknown as HTMLInputElement;
  const label = root.querySelector(`[data-flow-value-for="${pref}"]`);
  const fallback = pref === "chimeVolume" ? 70 : 40;
  const show = (value: number): void => {
    if (label) {
      label.textContent = `${value}%`;
    }
  };
  const initial = getPercentPref(pref, fallback);
  input.value = String(initial);
  show(initial);
  input.addEventListener("input", () => {
    const value = Math.min(
      100,
      Math.max(0, Math.round(Number(input.value) || 0)),
    );
    input.value = String(value);
    show(value);
    setPref(pref, value);
  });
}

/** A XUL `<checkbox>` bound to a boolean pref. */
function bindCheckbox(el: Element, pref: BoolPref): void {
  const box = el as unknown as { checked: boolean };
  box.checked = Boolean(getPref(pref));
  el.addEventListener("command", () => {
    setPref(pref, box.checked);
  });
}

// ---------------------------------------------------------------------
// Keyboard shortcuts (#9)
// ---------------------------------------------------------------------

interface ShortcutRow {
  row: Element | null;
  combo: Element | null;
  record: Element | null;
  clear: Element | null;
  status: Element | null;
}

function setHidden(el: Element | null, hidden: boolean): void {
  if (!el) {
    return;
  }
  if (hidden) {
    el.setAttribute("hidden", "true");
  } else {
    el.removeAttribute("hidden");
  }
}

function shortcutRow(root: Element, pref: ShortcutPrefKey): ShortcutRow {
  const row = root.querySelector(`[data-flow-shortcut="${pref}"]`);
  return {
    row,
    combo: row?.querySelector(".flow-shortcut-combo") ?? null,
    record: row?.querySelector(".flow-shortcut-record") ?? null,
    clear: row?.querySelector(".flow-shortcut-clear") ?? null,
    status: row?.querySelector(".flow-shortcut-status") ?? null,
  };
}

/** A key that conflicts with Zotero's own, in any main window. */
function shortcutConflict(spec: ShortcutSpec): Element | null {
  for (const win of Zotero.getMainWindows()) {
    const conflict = findKeyConflict(win.document, spec, {
      skipKeysetIds: [SHORTCUT_KEYSET_ID],
    });
    if (conflict) {
      return conflict;
    }
  }
  return null;
}

function renderShortcutRow(row: ShortcutRow, pref: ShortcutPrefKey): void {
  const spec = parseShortcutPref(pref);
  if (row.combo) {
    row.combo.textContent = spec
      ? formatShortcutDisplay(spec, Boolean(Zotero.isMac))
      : getString("prefpane-shortcut-disabled");
  }
  if (row.clear) {
    row.clear.setAttribute("label", getString("prefpane-shortcut-clear"));
    setHidden(row.clear, !spec);
  }
  if (row.status) {
    setHidden(row.status, !(spec && shortcutConflict(spec)));
  }
}

/**
 * One shortcut row: the live combo display, a recorder (the next
 * qualifying key press becomes the shortcut — Ctrl/⌘ required, plain
 * typing never triggers anything), a clear button ("none") and the
 * conflict warning against Zotero's own keys.
 */
function bindShortcutRow(
  win: Window,
  root: Element,
  pref: ShortcutPrefKey,
): void {
  const row = shortcutRow(root, pref);
  if (!row.row) {
    return;
  }
  const render = (): void => {
    renderShortcutRow(row, pref);
  };

  row.record?.addEventListener("command", () => {
    startRecording(win, row, pref, render);
  });
  row.clear?.addEventListener("command", () => {
    setPref(pref, "none");
    render();
  });
  render();
}

function startRecording(
  win: Window,
  row: ShortcutRow,
  pref: ShortcutPrefKey,
  render: () => void,
): void {
  const button = row.record;
  if (!button || button.hasAttribute("data-flow-recording")) {
    return;
  }
  button.setAttribute("data-flow-recording", "true");
  button.setAttribute("label", getString("prefpane-shortcut-recording"));

  const stop = (): void => {
    win.removeEventListener("keydown", onKey, true);
    button.removeAttribute("data-flow-recording");
    button.setAttribute("label", getString("prefpane-shortcut-record"));
  };
  const onKey = (event: KeyboardEvent): void => {
    // Cross-realm event — read the facts, never instanceof.
    if (
      event.key === "Escape" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      stop();
      return;
    }
    const tokens = eventToShortcutPref({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
    });
    // Incomplete (modifier-only, no Ctrl/⌘) — keep listening.
    event.preventDefault();
    event.stopPropagation();
    if (!tokens) {
      return;
    }
    stop();
    setPref(pref, tokens);
    render();
  };

  win.addEventListener("keydown", onKey, true);
}

import { config } from "../../package.json";
import type { PomodoroTimer } from "../core/timer";
import { isFocusLocked } from "../store/prefs";
import { getString } from "../utils/locale";
import { type MixerHost } from "./mixer";
import { toggleStatsPanel } from "./stats-panel";
import { toggleTodoPanel } from "./todo-panel";
import {
  createTimerPopover,
  type GoalStatsSource,
  type TimerPopover,
} from "./popover";
import { WindowTitleCountdown } from "./title-countdown";
import {
  dashOffset,
  flowStateOf,
  formatCountdown,
  htmlEl,
  icon,
  ringGeometry,
  svgEl,
} from "./dom";

const BUTTON_ID = `${config.addonRef}-toolbar-button`;
const STYLESHEET_HREF = `chrome://${config.addonRef}/content/styles.css`;

/** Per-window record so every surface cleans up on unload/shutdown. */
interface WindowUI {
  win: _ZoteroTypes.MainWindow;
  chip: TimerChipController;
  popover: TimerPopover;
  titleCountdown: WindowTitleCountdown;
  stylesheet: ProcessingInstruction;
}

const _windows = new Map<Window, WindowUI>();

/**
 * Register the FR-2 surfaces in a main window: the countdown chip, its
 * popover and the optional window-title countdown. Multi-window safe —
 * every window gets its own chip bound to the shared engine
 * (`addon.api.timer`).
 */
export function registerTimerUI(win: _ZoteroTypes.MainWindow): void {
  if (_windows.has(win)) {
    return;
  }
  const timer = addon.api.timer;
  if (!timer) {
    ztoolkit.log("Timer engine missing; skipping timer UI registration.");
    return;
  }
  // Heal the pathological reload case (module state lost, DOM kept): a
  // chip whose controller no longer exists must not survive.
  win.document.getElementById(BUTTON_ID)?.remove();
  const stylesheet = injectStylesheet(win);
  if (!stylesheet) {
    ztoolkit.log("Stylesheet injection failed; skipping timer UI.");
    return;
  }

  const popover = createTimerPopover({
    win,
    timer,
    // The soundscape strip & mixer (FR-4) drive the shared engine.
    // The service types its engine as the narrower AlarmEngine; the
    // production instance is a SoundEngine, which satisfies the
    // MixerHost surface structurally (tests inject recorders).
    engine: (addon.api.sound?.engine ?? null) as MixerHost | null,
    // The task row feeds the session log's note (FR-1 / #13).
    session: addon.api.session ?? null,
    // The log view reads and edits the same service (FR-8 / #13 item 4).
    log: addon.api.session ?? null,
    // The goal footer reads the same service (FR-6 / #11).
    stats: addon.api.session ?? null,
    // The tag manager page counts and rewrites the same log (FR-9).
    tags: addon.api.session ?? null,
    // The header's statistics button opens the window's dashboard
    // overlay (FR-12 / #20).
    onOpenStats: () => toggleStatsPanel(win),
    // The header's To-Do button opens the window's To-Do overlay
    // (FR-17 / #87).
    onOpenTodo: () => toggleTodoPanel(win),
  });
  let chipButton: Element | null = null;
  const chip = createTimerChip({
    doc: win.document,
    timer,
    stats: addon.api.session ?? null,
    onCommand: () => {
      if (chipButton) {
        popover.toggle(chipButton);
      }
    },
  });
  if (!chip) {
    ztoolkit.log("createXULElement unavailable; skipping timer UI.");
    stylesheet.remove();
    popover.destroy();
    return;
  }
  chipButton = chip.button;
  _windows.set(win, {
    win,
    chip,
    popover,
    titleCountdown: new WindowTitleCountdown(win, timer),
    stylesheet,
  });
}

/** Remove one window's surfaces (onMainWindowUnload). */
export function unregisterTimerUI(win: Window): void {
  const ui = _windows.get(win);
  if (!ui) {
    return;
  }
  ui.titleCountdown.destroy();
  ui.popover.destroy();
  ui.chip.destroy();
  ui.stylesheet.remove();
  _windows.delete(win);
}

/**
 * Close the timer popover of a window if it is open — zen mode's
 * entrance (FR-14 / #23) makes the popover give way to the HUD.
 */
export function closePopoverForWindow(win: Window): void {
  const ui = _windows.get(win);
  if (ui?.popover.isOpen()) {
    ui.popover.close();
  }
}

/**
 * Toggle the timer popover of a window, anchored at its chip — the
 * popover shortcut's action (#9). No-op when the window has no timer
 * UI (engine missing at registration time).
 */
export function togglePopoverForWindow(win: Window): void {
  const ui = _windows.get(win);
  if (ui) {
    ui.popover.toggle(ui.chip.button);
  }
}

/**
 * Open a window's popover on the tag manager page — the preference
 * pane's "Manage tags…" door (FR-9). The popover opens on its chip when
 * closed, and lands on the tags page either way; a window without timer
 * UI (engine missing at registration time) is left alone.
 */
export function openTagsPageForWindow(win: Window): void {
  const ui = _windows.get(win);
  if (ui) {
    ui.popover.open(ui.chip.button);
    ui.popover.showView("tags");
  }
}

/** Remove every window's surfaces (onShutdown). */
export function unregisterAllTimerUI(): void {
  for (const [win] of _windows) {
    unregisterTimerUI(win);
  }
}

/**
 * Inject the design-system stylesheet as an `xml-stylesheet`
 * processing instruction — the bootstrap-safe way to style chrome
 * documents. Returns the PI, or the existing one if already present.
 */
function injectStylesheet(
  win: _ZoteroTypes.MainWindow,
): ProcessingInstruction | null {
  const doc = win.document;
  // Zotero ships its own leading PIs — scan all of them up to the
  // root element before deciding ours is missing.
  let node = doc.firstChild;
  while (node && node !== doc.documentElement) {
    if (
      node.nodeType === 7 /* Node.PROCESSING_INSTRUCTION_NODE */ &&
      node.nodeValue?.includes(STYLESHEET_HREF)
    ) {
      return node as ProcessingInstruction;
    }
    node = node.nextSibling;
  }
  const pi = doc.createProcessingInstruction(
    "xml-stylesheet",
    `href="${STYLESHEET_HREF}" type="text/css"`,
  );
  doc.insertBefore(pi, doc.documentElement);
  return pi;
}

// ----------------------------------------------------------------------
// The chip
// ----------------------------------------------------------------------

export interface TimerChipOptions {
  doc: Document;
  timer: PomodoroTimer;
  /** Host element; defaults to the main-window toolbar containers. */
  host?: Element;
  /** `command` handler — popover toggle in production. */
  onCommand?: () => void;
  /** The goal/streak provider behind the tooltip's streak line (FR-6). */
  stats?: GoalStatsSource | null;
}

export interface TimerChipController {
  /** The injected toolbarbutton (the popover's anchor). */
  readonly button: Element;
  /** Recompute from the engine snapshot (also driven by events). */
  sync: () => void;
  /** Drop listeners and remove the element. */
  destroy: () => void;
}

/**
 * The toolbar countdown chip (FR-2 / UI-UX-DESIGN.md §2.1): a 76 × 28
 * pill showing idle ("• Flow"), a live `mm:ss` with a 24 px micro arc
 * while focusing, the break accents, and 50 % opacity while paused.
 * Updates ride the engine's 1 Hz tick — no extra timers.
 */
export function createTimerChip(
  options: TimerChipOptions,
): TimerChipController | null {
  const { doc, timer, host, onCommand, stats = null } = options;
  const createXULElement = (
    doc as Document & {
      createXULElement?: (name: string) => Element;
    }
  ).createXULElement;
  if (typeof createXULElement !== "function") {
    return null;
  }

  /** The streak behind the tooltip's line (null = no streak yet). */
  let streakCount: number | null = null;
  /** True while a goal-snapshot fetch is in flight (refresh guard). */
  let goalPending = false;

  const arcSize = 24;
  const arcStroke = 2.5;
  const { radius: arcRadius, circumference: arcLength } = ringGeometry(
    arcSize,
    arcStroke,
  );

  const button = createXULElement.call(doc, "toolbarbutton");
  button.id = BUTTON_ID;
  button.className = "zotero-tb-button flow-tb-button";
  button.setAttribute("tooltiptext", getString("toolbar-tooltip"));
  button.setAttribute("aria-label", getString("chip-aria-idle"));

  const dot = htmlEl(doc, "span", { class: "flow-chip-dot" });
  const arc = svgEl(
    doc,
    "svg",
    {
      class: "flow-chip-arc",
      width: arcSize,
      height: arcSize,
      viewBox: `0 0 ${arcSize} ${arcSize}`,
    },
    svgEl(doc, "circle", {
      class: "flow-arc-track",
      cx: arcSize / 2,
      cy: arcSize / 2,
      r: arcRadius,
      fill: "none",
      "stroke-width": arcStroke,
    }),
    svgEl(doc, "circle", {
      class: "flow-arc-progress",
      cx: arcSize / 2,
      cy: arcSize / 2,
      r: arcRadius,
      fill: "none",
      "stroke-width": arcStroke,
      "stroke-linecap": "round",
      "stroke-dasharray": arcLength,
      "stroke-dashoffset": arcLength,
    }),
  );
  arc.style.transform = "rotate(-90deg)";
  const time = htmlEl(doc, "span", { class: "flow-chip-time" }, "Flow");
  // The commitment lock glyph (FR-5 / §2.1 "small lock glyph appended"):
  // display-managed by the chip's data-flow-commitment attribute, set
  // in applyState while a focus interval is locked.
  const lockGlyph = htmlEl(
    doc,
    "span",
    { class: "flow-chip-lock", "aria-hidden": "true" },
    icon(doc, "lock", 12),
  );
  button.append(dot, arc, time, lockGlyph);

  if (onCommand) {
    button.addEventListener("command", onCommand);
  }

  const applyState = (): void => {
    const snapshot = timer.getSnapshot();
    const flowState = flowStateOf(snapshot.phase, snapshot.status);
    const running = snapshot.status !== "idle" && snapshot.phase !== null;
    const paused = snapshot.status === "paused";
    const locked = isFocusLocked(timer);
    button.setAttribute("data-flow-state", flowState);
    if (locked) {
      button.setAttribute("data-flow-commitment", "true");
    } else {
      button.removeAttribute("data-flow-commitment");
    }
    if (paused) {
      button.setAttribute("data-flow-paused", "true");
    } else {
      button.removeAttribute("data-flow-paused");
    }
    dot.style.display = running ? "none" : "";
    arc.style.display = running ? "" : "none";
    time.textContent = running
      ? formatCountdown(snapshot.remainingMs)
      : getString("chip-idle-label");
    button.setAttribute(
      "aria-label",
      running
        ? getString(
            snapshot.phase === "focus" ? "chip-aria-focus" : "chip-aria-break",
            { args: { time: formatCountdown(snapshot.remainingMs) } },
          )
        : getString("chip-aria-idle"),
    );
    button.setAttribute(
      "tooltiptext",
      paused
        ? getString("chip-paused-tooltip")
        : locked
          ? getString("commitment-lock")
          : (streakCount ?? 0) >= 2
            ? getString("chip-streak", {
                args: { count: streakCount ?? 0 },
              })
            : getString("toolbar-tooltip"),
    );
    const progress =
      snapshot.plannedMs > 0 ? snapshot.elapsedMs / snapshot.plannedMs : 0;
    arc.lastElementChild?.setAttribute(
      "stroke-dashoffset",
      String(dashOffset(arcLength, progress)),
    );
  };

  const onTick = applyState;
  const onPhaseChange = applyState;
  const onStatusChange = applyState;
  timer.on("tick", onTick);
  timer.on("phaseChange", onPhaseChange);
  timer.on("statusChange", onStatusChange);
  // The glyph follows the pref the moment it flips (#71): the popover's
  // toggle can engage a lock between engine events (a paused focus
  // interval ticks nothing), and the chip's glyph is the indicator.
  const commitmentObserver = Zotero.Prefs.registerObserver(
    `${config.prefsPrefix}.commitmentMode`,
    applyState,
    true,
  );
  const detach = (): void => {
    timer.off("tick", onTick);
    timer.off("phaseChange", onPhaseChange);
    timer.off("statusChange", onStatusChange);
    timer.off("phaseChange", onPhaseChangeGoal);
    Zotero.Prefs.unregisterObserver(commitmentObserver);
  };

  /**
   * Re-read the goal snapshot when the log gains a record (a phase
   * change — the same refresh point as the popover footer, FR-6) and
   * re-render the tooltip with the streak it reports.
   */
  const onPhaseChangeGoal = (): void => {
    if (!stats || goalPending) {
      return;
    }
    goalPending = true;
    stats
      .getGoalSnapshot()
      .then((goal) => {
        streakCount = goal.streak.current;
        applyState();
      })
      .catch((error: unknown) => {
        ztoolkit.log(`Goal snapshot failed: ${String(error)}`);
      })
      .finally(() => {
        goalPending = false;
      });
  };
  timer.on("phaseChange", onPhaseChangeGoal);
  onPhaseChangeGoal();

  const mountHost =
    host ??
    doc.getElementById("zotero-pq-buttons") ??
    doc.getElementById("zotero-tabs-toolbar");
  if (!mountHost) {
    ztoolkit.log("Main window toolbar not found; skipping toolbar button.");
    detach();
    return null;
  }
  mountHost.appendChild(button);
  applyState();

  return {
    button,
    sync: applyState,
    destroy: () => {
      detach();
      button.remove();
    },
  };
}

export { BUTTON_ID };

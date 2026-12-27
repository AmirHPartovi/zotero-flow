import { config } from "../../package.json";
import { type PomodoroTimer, type TimerPhase } from "../core/timer";
import { getString } from "../utils/locale";
import { createSoundscapeUI, type MixerHost, type SoundscapeUI } from "./mixer";
import {
  createLogView,
  type LogViewUI,
  type SessionLogSource,
} from "./logview";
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
 * The popover has three pages (§2.4 "popover tab from the soundscape
 * strip" + §2.5): the timer view, the mixer view and the session log
 * view — exactly one is attached to the panel at a time, so the focus
 * trap and tab order always match what is on screen.
 */

const RING_SIZE = 120;
const RING_STROKE = 8;

export interface TimerPopoverOptions {
  win: _ZoteroTypes.MainWindow;
  timer: PomodoroTimer;
  /** The sound engine driving the soundscape strip & mixer (FR-4). */
  engine?: MixerHost | null;
  /** The session-log sink fed by the task row (FR-1 / #13). */
  session?: TaskRowSink | null;
  /** The log view's data source (FR-8 / #13 item 4). */
  log?: SessionLogSource | null;
}

export interface TimerPopover {
  /** Open anchored below `anchor` (the chip button). */
  open: (anchor: Element) => void;
  close: () => void;
  toggle: (anchor: Element) => void;
  isOpen: () => boolean;
  destroy: () => void;
}

/**
 * The minimal surface the task row feeds: the session service's
 * `currentTask`, recorded as each logged session's note.
 */
export interface TaskRowSink {
  currentTask: string;
}

/**
 * Free-text task label; survives close/reopen (P2 links real items).
 * The input mirrors it into the session sink — the text becomes each
 * logged session's note (FR-1 / #13).
 */
let taskText = "";

const PHASE_LABEL_KEY = {
  focus: "interval-focus",
  shortBreak: "interval-short-break",
  longBreak: "interval-long-break",
} as const;

export function createTimerPopover(options: TimerPopoverOptions): TimerPopover {
  const { win, timer, engine = null, session = null, log = null } = options;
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

  function buildPanel(): HTMLElement {
    const root = htmlEl(doc, "div", {
      class: "flow-popover",
      role: "dialog",
      "aria-modal": "false",
      tabindex: "-1",
      "data-flow-view": "timer",
    });

    title = htmlEl(doc, "div", { class: "flow-popover-title" });
    const logButton = htmlEl(doc, "button", {
      class: "flow-btn-ghost",
      type: "button",
      title: getString("log-title"),
      "aria-label": getString("log-title"),
      "data-flow-action": "log",
    });
    logButton.append(icon(doc, "history", 16));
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
      logButton,
      prefsButton,
      closeButton,
    );

    taskInput = htmlEl(doc, "input", {
      class: "flow-task-input",
      type: "text",
      placeholder: getString("task-placeholder"),
      "aria-label": getString("task-label"),
    }) as HTMLInputElement;
    taskInput.value = taskText;
    if (session) {
      session.currentTask = taskText;
    }
    taskInput.addEventListener("input", () => {
      taskText = taskInput.value;
      if (session) {
        session.currentTask = taskText;
      }
    });
    const taskRow = htmlEl(doc, "div", { class: "flow-task-row" }, taskInput);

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
    const ringBlock = htmlEl(
      doc,
      "div",
      { class: "flow-ring-block" },
      ringWrap,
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
    const controls = htmlEl(
      doc,
      "div",
      { class: "flow-controls" },
      skipButton,
      mainButton,
      stopButton,
    );

    // The soundscape strip (§2.2 item 7) closes the timer view; the
    // mixer view it opens is the popover's second page (§2.4).
    soundscapeUI = createSoundscapeUI({ doc, engine });
    // The session log view (§2.5) is the third page; its source is the
    // session service passed by the toolbar (FR-8 / #13 item 4).
    logView = createLogView({ doc, source: log });

    timerView = htmlEl(
      doc,
      "div",
      { class: "flow-view flow-view-timer" },
      header,
      taskRow,
      ringBlock,
      dotsRow,
      switcher,
      controls,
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
    if (phase === "focus" || phase === "shortBreak" || phase === "longBreak") {
      timer.startPhase(phase);
      return;
    }
    switch (action) {
      case "toggle":
        toggleRun();
        break;
      case "skip":
        timer.skip();
        break;
      case "stop":
        timer.reset();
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
      case "back":
        showView("timer");
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------
  // Views (§2.4–§2.5): the timer page, the mixer page and the log
  // page — exactly one attached at a time, so tab order and the focus
  // trap always match the visible page.
  // ------------------------------------------------------------------

  function showView(name: "timer" | "mixer" | "log"): void {
    if (!panel) {
      return;
    }
    panel.setAttribute("data-flow-view", name);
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
    // Space and ArrowRight drive the engine only on the timer page —
    // the page actually on screen owns its keys, the same parity rule
    // the focus trap applies to tab order.
    const onTimerView = panel.getAttribute("data-flow-view") === "timer";
    if (event.key === "ArrowRight" && !interactive && onTimerView) {
      event.preventDefault();
      timer.skip();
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
    ];
  }

  function trapFocus(event: KeyboardEvent): void {
    const items = focusables();
    if (items.length === 0) {
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = doc.activeElement;
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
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

    panel.setAttribute("data-flow-state", flowState);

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
    }

    // Controls
    skipButton.disabled = idle;
    stopButton.disabled = idle;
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
  // Open / close / positioning
  // ------------------------------------------------------------------

  function open(forAnchor: Element): void {
    if (panel) {
      position(forAnchor);
      applyState();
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
    previouslyFocused = doc.activeElement;
    panel.focus();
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
    timer.off("tick", applyState);
    timer.off("phaseChange", applyState);
    timer.off("statusChange", applyState);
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
    destroy() {
      close();
      win.removeEventListener("mousedown", onWindowMouseDown, true);
    },
  };
}

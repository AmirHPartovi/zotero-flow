import { config } from "../../package.json";
import { type PomodoroTimer, type TimerPhase } from "../core/timer";
import { getPref, isFocusLocked } from "../store/prefs";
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
  /** The goal/streak snapshot provider (FR-6 / #11). */
  stats?: GoalStatsSource | null;
  /**
   * Emergency-exit hold duration (FR-5); the acceptance suite
   * shortens it to drive the completion without waiting 3 real
   * seconds.
   */
  holdMs?: number;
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
 * `currentTask`, recorded as each logged session's note, plus the
 * commitment-exit marker (FR-5 / #10) the 3-second hold asks for right
 * before ending the interval.
 */
export interface TaskRowSink {
  currentTask: string;
  /**
   * Mark the current focus interval as the deliberate commitment exit
   * (FR-5): the record written when it is next left gets `broken:
   * true` and logs unconditionally (even below the 1-minute floor).
   */
  markNextSessionBroken(): void;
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
  const {
    win,
    timer,
    engine = null,
    session = null,
    log = null,
    stats = null,
    holdMs = COMMITMENT_HOLD_MS,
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
  let goalProgress: HTMLElement;

  /** The emergency hold's pending window timer (FR-5), if any. */
  let holdHandle: number | null = null;
  /** True between press and release while the 3 seconds run. */
  let holdActive = false;

  /** True while a goal-snapshot fetch is in flight (refresh guard). */
  let goalPending = false;

  function buildPanel(): HTMLElement {
    const root = htmlEl(doc, "div", {
      class: "flow-popover",
      role: "dialog",
      "aria-modal": "false",
      tabindex: "-1",
      "data-flow-view": "timer",
    });

    title = htmlEl(doc, "div", { class: "flow-popover-title" });
    // The commitment lock glyph (FR-5 / §2.1): hidden by default,
    // revealed by the panel's data-flow-commitment attribute while a
    // focus interval is locked.
    const titleLock = htmlEl(
      doc,
      "span",
      {
        class: "flow-title-lock",
        role: "img",
        "aria-label": getString("commitment-lock"),
      },
      icon(doc, "lock", 14),
    );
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
      titleLock,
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
    const goalFooter = htmlEl(
      doc,
      "div",
      { class: "flow-goal-footer" },
      goalStreak,
      goalBar,
      goalProgress,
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
    // Space and ArrowRight drive the engine only on the timer page —
    // the page actually on screen owns its keys, the same parity rule
    // the focus trap applies to tab order.
    const onTimerView = panel.getAttribute("data-flow-view") === "timer";
    if (event.key === "ArrowRight" && !interactive && onTimerView) {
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
    const locked = isFocusLocked(timer);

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
    void refreshGoal();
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
    // An in-flight hold dies with the popover (FR-5): closing is a
    // release, not a held decision.
    cancelHold();
    timer.off("tick", applyState);
    timer.off("phaseChange", applyState);
    timer.off("statusChange", applyState);
    timer.off("phaseChange", refreshGoal);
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

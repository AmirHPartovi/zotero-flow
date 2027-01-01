import { type PomodoroTimer, type TimerPhase } from "../core/timer";
import { getString } from "../utils/locale";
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
 * The focus HUD (FR-14 / #23, UI-UX-DESIGN §2.9): the timer, reduced to
 * what a reader glances at — a mini progress ring, the 28 px countdown
 * (§1.2's compact size), the session dots and the phase, floating in
 * the corner of the reading area while zen mode dims the Zotero chrome.
 * It is the only timer surface on screen in zen (the chip rides the
 * dimmed tab strip), so it carries the one control a reader reaches for
 * mid-session: the ring itself is the start / pause / resume button,
 * and its × is zen's own door — the mode never traps the user (the
 * same principle as FR-5's emergency exit).
 *
 * Pure DOM over an injected engine, the one-way render rule every FR-2
 * surface follows: `sync()` reads `timer.getSnapshot()` and nothing
 * else, driven by the engine's `tick` / `phaseChange` / `statusChange`
 * events while mounted — so "entering zen during a focus session keeps
 * the timer running and the HUD accurate" holds by construction: the
 * engine is never touched by the HUD, and every engine event re-renders
 * it. The accent follows `data-flow-state` (§1.1's one accent per
 * state), a paused interval dims like the chip does (§2.1), and meaning
 * never rides on color alone — the caption names the phase and the
 * pause, the group's label names everything.
 */

/** §1.2: the HUD's countdown is the compact 28 px. */
export const HUD_TIME_PX = 28;
/** The mini ring: a 36 px button with a 4 px stroke. */
export const HUD_RING_SIZE = 36;
const HUD_RING_STROKE = 4;

const PHASE_LABEL_KEY = {
  focus: "interval-focus",
  shortBreak: "interval-short-break",
  longBreak: "interval-long-break",
} as const satisfies Record<TimerPhase, string>;

export interface FocusHudOptions {
  doc: Document;
  timer: PomodoroTimer;
  /** The × — zen mode's own exit (FR-14: Escape is the other). */
  onExit?: () => void;
}

export interface FocusHud {
  /** The card; the host positions it (zen.ts docks it to the reader). */
  readonly root: HTMLElement;
  /** Re-read the engine and re-render (also driven by engine events). */
  sync(): void;
  /** Unsubscribe from the engine and drop the DOM. */
  destroy(): void;
}

export function createFocusHud(options: FocusHudOptions): FocusHud {
  const { doc, timer, onExit } = options;
  const { radius, circumference } = ringGeometry(
    HUD_RING_SIZE,
    HUD_RING_STROKE,
  );

  let destroyed = false;

  // ------------------------------------------------------------------
  // DOM (§2.9's anatomy: ring · time · ×, then caption + dots)
  // ------------------------------------------------------------------

  const root = htmlEl(doc, "div", {
    class: "flow-hud",
    role: "group",
    "data-flow-state": "idle",
  });

  const ringTrack = svgEl(doc, "circle", {
    class: "flow-hud-ring-track",
    cx: HUD_RING_SIZE / 2,
    cy: HUD_RING_SIZE / 2,
    r: radius,
    fill: "none",
    "stroke-width": HUD_RING_STROKE,
  });
  const ringProgress = svgEl(doc, "circle", {
    class: "flow-hud-ring-progress",
    cx: HUD_RING_SIZE / 2,
    cy: HUD_RING_SIZE / 2,
    r: radius,
    fill: "none",
    "stroke-width": HUD_RING_STROKE,
    "stroke-linecap": "round",
    "stroke-dasharray": circumference,
    "stroke-dashoffset": circumference,
  });
  const ringSvg = svgEl(
    doc,
    "svg",
    {
      class: "flow-hud-ring-svg",
      width: HUD_RING_SIZE,
      height: HUD_RING_SIZE,
      viewBox: `0 0 ${HUD_RING_SIZE} ${HUD_RING_SIZE}`,
      "aria-hidden": "true",
    },
    ringTrack,
    ringProgress,
  );
  // The dash math starts at 12 o'clock (dom.ts's ringGeometry contract).
  ringSvg.style.transform = "rotate(-90deg)";
  const ringGlyph = htmlEl(doc, "span", {
    class: "flow-hud-ring-glyph",
    "aria-hidden": "true",
  });
  const ringButton = htmlEl(doc, "button", {
    class: "flow-hud-ring",
    type: "button",
    "data-flow-hud-action": "toggle",
  }) as HTMLButtonElement;
  ringButton.append(ringSvg, ringGlyph);

  const time = htmlEl(doc, "span", { class: "flow-hud-time" });
  const exitButton = htmlEl(doc, "button", {
    class: "flow-hud-exit",
    type: "button",
    "data-flow-hud-action": "exit",
  }) as HTMLButtonElement;
  exitButton.append(icon(doc, "close", 14));

  const main = htmlEl(
    doc,
    "div",
    { class: "flow-hud-main" },
    ringButton,
    time,
    exitButton,
  );

  const caption = htmlEl(doc, "span", { class: "flow-hud-caption" });
  const dots = htmlEl(doc, "span", { class: "flow-hud-dots" });
  const meta = htmlEl(doc, "div", { class: "flow-hud-meta" }, caption, dots);

  root.append(main, meta);

  // ------------------------------------------------------------------
  // Commands
  // ------------------------------------------------------------------

  /** Same run semantics as the popover's main button (FR-2). */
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

  root.addEventListener("click", (event) => {
    const action = (event.target as Element)
      .closest("[data-flow-hud-action]")
      ?.getAttribute("data-flow-hud-action");
    if (action === "toggle") {
      toggleRun();
    } else if (action === "exit") {
      onExit?.();
    }
  });

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  function renderDots(snapshot: {
    total: number;
    filled: number;
    current: boolean;
  }): void {
    dots.replaceChildren();
    dots.setAttribute(
      "aria-label",
      getString("dots-label", {
        args: { filled: snapshot.filled, total: snapshot.total },
      }),
    );
    for (let index = 0; index < snapshot.total; index += 1) {
      const state =
        index < snapshot.filled
          ? "filled"
          : snapshot.current && index === snapshot.filled
            ? "current"
            : "future";
      dots.append(
        htmlEl(doc, "span", {
          class: "flow-dot",
          "data-flow-dot": state,
        }),
      );
    }
  }

  function sync(): void {
    if (destroyed) {
      return;
    }
    const snapshot = timer.getSnapshot();
    const cfg = timer.getConfig();
    const flowState: FlowState = flowStateOf(snapshot.phase, snapshot.status);
    const idle = snapshot.status === "idle";
    const paused = snapshot.status === "paused";

    root.setAttribute("data-flow-state", flowState);
    if (paused) {
      root.setAttribute("data-flow-paused", "true");
    } else {
      root.removeAttribute("data-flow-paused");
    }

    // Time: the live countdown, or the focus preview while idle (the
    // popover's rule) — the HUD shows what a press on the ring starts.
    const remaining = idle ? cfg.focusMinutes * 60_000 : snapshot.remainingMs;
    const timeText = formatCountdown(remaining);
    time.textContent = timeText;

    // The ring: progress fills clockwise from 12 o'clock.
    const progress = idle
      ? 0
      : snapshot.plannedMs > 0
        ? snapshot.elapsedMs / snapshot.plannedMs
        : 0;
    ringProgress.setAttribute(
      "stroke-dashoffset",
      String(dashOffset(circumference, progress)),
    );

    // The ring is the one control: its glyph and label name the action.
    const actionKey = idle
      ? "control-start"
      : snapshot.status === "running"
        ? "control-pause"
        : "control-resume";
    const actionLabel = getString(actionKey);
    ringButton.setAttribute("aria-label", actionLabel);
    ringButton.title = actionLabel;
    ringGlyph.replaceChildren(
      icon(doc, snapshot.status === "running" ? "pause" : "play", 12),
    );

    // The caption names the phase in words (color never carries it
    // alone), and the pause when there is one.
    const phaseName = getString(
      idle ? "popover-title-idle" : PHASE_LABEL_KEY[snapshot.phase ?? "focus"],
    );
    caption.textContent = paused
      ? `${phaseName} · ${getString("hud-paused")}`
      : phaseName;

    renderDots(snapshot.dots);

    // The group's label reads the whole surface at once.
    root.setAttribute(
      "aria-label",
      idle
        ? getString("chip-aria-idle")
        : getString(
            snapshot.phase === "focus" ? "chip-aria-focus" : "chip-aria-break",
            { args: { time: timeText } },
          ),
    );
    exitButton.setAttribute("aria-label", getString("hud-exit"));
    exitButton.title = getString("hud-exit-hint");
  }

  // ------------------------------------------------------------------
  // Engine events — the HUD can never disagree with the timer
  // ------------------------------------------------------------------

  timer.on("tick", sync);
  timer.on("phaseChange", sync);
  timer.on("statusChange", sync);
  sync();

  return {
    root,
    sync,
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      timer.off("tick", sync);
      timer.off("phaseChange", sync);
      timer.off("statusChange", sync);
      root.remove();
    },
  };
}

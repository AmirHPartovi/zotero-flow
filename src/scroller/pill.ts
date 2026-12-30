import { getString } from "../utils/locale";
import { htmlEl, icon } from "../ui/dom";
import type { ScrollDirection, ScrollStatus } from "./controller";

/**
 * The floating reader control pill (FR-10 / #16, UI-UX-DESIGN §2.3 —
 * binding): bottom-center of the reader, ~40 px tall — the round
 * play/pause button, the 1–200 px/s speed slider (wheel = ±1 fine
 * tuning), the live "45 px/s" readout, the preset chips (20 / 45 / 80
 * by default — Slow / Steady / Brisk), the direction flip and close,
 * with a status line beneath (the paused resume hint, the reached-the-
 * end note, or "not available here"). Auto-fades to 60 % after 3 s of
 * idleness, full opacity on hover; drag the body vertically to lift
 * the pill out of the reading line; double-click resumes a paused run.
 *
 * Pure DOM + an injected `ScrollPillHost` — the production manager
 * binds the host to the scroller service for one reader tab; the
 * acceptance suite scripts the host. All state renders through
 * `sync()` from `host.status()`, so the pill can never disagree with
 * the engine (the same one-way render rule the timer surfaces follow).
 *
 * ARIA (§5): the root is a labelled toolbar; every control carries its
 * own accessible label; the hint line is plain text — meaning never
 * rides on color alone.
 */

/** §2.3: the idle fade kicks in after this long without interaction. */
export const PILL_IDLE_MS = 3000;

/** §2.3: the pill body is 40 px tall (the hint floats beneath it). */
export const PILL_HEIGHT_PX = 40;

/** How far a drag may lift the pill from its anchored bottom. */
const MAX_LIFT_PX = 400;

/** The commands the pill issues — the manager binds them to a tab. */
export interface ScrollPillHost {
  /**
   * The tab's current state: the engine status, the synthetic
   * "ended" (the run completed and its controller was dropped), or
   * null (no reader — the manager unmounts the pill).
   */
  status(): ScrollStatus | "ended" | null;
  /** The speed the tab runs at (or would restart at). */
  getSpeed(): number;
  /** Live speed change (clamped + persisted by the host). */
  setSpeed(px: number): void;
  /** The current scroll direction. */
  getDirection(): ScrollDirection;
  /** Flip the direction (never stops the run, §2.1). */
  setDirection(direction: ScrollDirection): void;
  /** Play/pause in one call — the round button and double-click. */
  toggle(): "started" | "resumed" | "paused" | false;
  /** Close: stop the run and unmount (the pill's close glyph). */
  close(): void;
  /**
   * Whether reading autopilot is on (FR-11): the status line then
   * reads "autopilot · following the timer" while the run is live.
   * Optional — a host without it never shows the line.
   */
  autopilot?(): boolean;
}

/**
 * Why a mounted pill has nothing to scroll (§3.2's graceful state,
 * #18). `paginated`: an EPUB in the reader's paginated flow lays the
 * text out in columns behind `overflow: hidden` — nothing scrolls
 * until the reader switches to its Scrolled view, and the hint says
 * so instead of a bare "not available".
 */
export type PillUnavailableReason = "paginated";

export interface ScrollPillOptions {
  doc: Document;
  host: ScrollPillHost;
  /** Preset speeds in display order (the `scrollPresets` pref). */
  presets: readonly number[];
  /**
   * The human form of the resume shortcut (`Ctrl+Alt+S`), for the
   * paused hint. Empty/undefined → the hint renders without it.
   */
  resumeKey?: string;
  /**
   * Mounted for a reader with no scroll container: the controls hide
   * and the "not available here" hint shows (§3.2's graceful state).
   */
  unavailable?: boolean;
  /**
   * The known cause behind `unavailable` — names the hint the status
   * line shows (the generic one when absent).
   */
  unavailableReason?: PillUnavailableReason | null;
  /** Idle-fade delay (default 3000 ms; the suite shortens it). */
  idleMs?: number;
}

export interface ScrollPill {
  readonly root: HTMLElement;
  /** Re-read the host state and re-render (also after commands). */
  sync(): void;
  /** Any interaction resets the idle fade (hover, keys via the manager). */
  markInteraction(): void;
  /** The pill's current vertical lift (the manager positions by it). */
  getLift(): number;
  /** Drop timers and window listeners; the root is removed too. */
  destroy(): void;
}

/** The §2.1 preset names, by display index (Slow / Steady / Brisk). */
const PRESET_NAME_KEYS = [
  "pill-preset-slow",
  "pill-preset-steady",
  "pill-preset-brisk",
] as const;

export function createScrollPill(options: ScrollPillOptions): ScrollPill {
  const {
    doc,
    host,
    presets,
    resumeKey = "",
    unavailable = false,
    unavailableReason = null,
    idleMs = PILL_IDLE_MS,
  } = options;
  const win = doc.defaultView;

  let destroyed = false;
  let idleHandle: number | null = null;
  let lift = 0;

  // ------------------------------------------------------------------
  // DOM (§2.3's anatomy, left → right like the wireframe)
  // ------------------------------------------------------------------

  const root = htmlEl(doc, "div", {
    class: "flow-pill",
    role: "toolbar",
    "aria-label": getString("pill-label"),
    "data-flow-pill-state": "idle",
  });

  const toggleButton = htmlEl(doc, "button", {
    class: "flow-pill-toggle",
    type: "button",
    "aria-label": getString("pill-play"),
    "data-flow-pill-action": "toggle",
  });
  const slider = htmlEl(doc, "input", {
    class: "flow-pill-speed",
    type: "range",
    min: "1",
    max: "200",
    step: "1",
    "aria-label": getString("pill-speed-label"),
    "data-flow-pill-action": "speed",
  }) as HTMLInputElement;
  const readout = htmlEl(doc, "span", {
    class: "flow-pill-readout",
    "aria-hidden": "true",
  });
  const presetRow = htmlEl(doc, "div", { class: "flow-pill-presets" });
  const directionButton = htmlEl(doc, "button", {
    class: "flow-pill-direction",
    type: "button",
    "aria-label": getString("pill-direction-down"),
    "data-flow-pill-action": "direction",
  });
  const closeButton = htmlEl(doc, "button", {
    class: "flow-pill-close",
    type: "button",
    "aria-label": getString("pill-close"),
    "data-flow-pill-action": "close",
  });
  closeButton.append(icon(doc, "close", 14));
  const hint = htmlEl(doc, "div", { class: "flow-pill-hint" });

  // The preset chips: one per configured speed, the matching one lit.
  const presetButtons: HTMLButtonElement[] = [];
  for (const [index, value] of presets.entries()) {
    const nameKey = PRESET_NAME_KEYS[index];
    const name =
      nameKey !== undefined ? getString(nameKey) : String(Math.round(value));
    const button = htmlEl(
      doc,
      "button",
      {
        class: "flow-pill-preset",
        type: "button",
        "aria-label": getString("pill-preset-title", {
          args: { name, speed: Math.round(value) },
        }),
        title: getString("pill-preset-title", {
          args: { name, speed: Math.round(value) },
        }),
        "data-flow-pill-preset": String(Math.round(value)),
      },
      String(Math.round(value)),
    ) as HTMLButtonElement;
    presetButtons.push(button);
    presetRow.append(button);
  }

  root.append(
    toggleButton,
    slider,
    readout,
    presetRow,
    directionButton,
    closeButton,
    hint,
  );

  // ------------------------------------------------------------------
  // Idle fade (§2.3: 60 % after 3 s, full on hover)
  // ------------------------------------------------------------------

  function markInteraction(): void {
    if (destroyed) {
      return;
    }
    root.removeAttribute("data-flow-pill-idle");
    if (idleHandle !== null && win) {
      win.clearTimeout(idleHandle);
    }
    if (idleMs > 0 && win) {
      idleHandle = win.setTimeout(() => {
        idleHandle = null;
        if (!destroyed) {
          root.setAttribute("data-flow-pill-idle", "true");
        }
      }, idleMs);
    }
  }

  root.addEventListener("pointerover", markInteraction);
  root.addEventListener("focusin", markInteraction);

  // ------------------------------------------------------------------
  // Drag-to-reposition vertically (§2.3) — the body only; controls
  // keep their own pointer semantics.
  // ------------------------------------------------------------------

  let dragStartY: number | null = null;
  let dragStartLift = 0;

  function onPointerDown(event: Event): void {
    if (
      dragStartY !== null ||
      (event.target as Element).closest("button, input")
    ) {
      return;
    }
    const pointer = event as PointerEvent;
    dragStartY = pointer.clientY;
    dragStartLift = lift;
    markInteraction();
  }

  function onPointerMove(event: Event): void {
    if (dragStartY === null) {
      return;
    }
    const pointer = event as PointerEvent;
    // Dragging up lifts the pill away from the page's bottom edge.
    lift = Math.min(
      MAX_LIFT_PX,
      Math.max(0, dragStartLift + (dragStartY - pointer.clientY)),
    );
    root.style.setProperty("--flow-pill-lift", `${lift}px`);
  }

  function onPointerUp(): void {
    dragStartY = null;
  }

  root.addEventListener("pointerdown", onPointerDown);
  win?.addEventListener("pointermove", onPointerMove);
  win?.addEventListener("pointerup", onPointerUp);

  // ------------------------------------------------------------------
  // Commands — one delegated click listener + the two input-specific
  // ones (slider input / wheel fine-tuning, §2.3).
  // ------------------------------------------------------------------

  root.addEventListener("click", (event: Event) => {
    const action = (event.target as Element)
      .closest("[data-flow-pill-action]")
      ?.getAttribute("data-flow-pill-action");
    markInteraction();
    switch (action) {
      case "toggle":
        host.toggle();
        sync();
        return;
      case "direction":
        host.setDirection(host.getDirection() === "down" ? "up" : "down");
        sync();
        return;
      case "close":
        host.close();
        return;
      default:
        break;
    }
    const preset = (event.target as Element)
      .closest("[data-flow-pill-preset]")
      ?.getAttribute("data-flow-pill-preset");
    if (preset !== null && preset !== undefined) {
      host.setSpeed(Number(preset));
      sync();
    }
  });

  slider.addEventListener("input", () => {
    host.setSpeed(Number(slider.value));
    markInteraction();
    sync();
  });

  // Wheel = ±1 fine tuning (§2.3) — never let it scroll the document.
  slider.addEventListener("wheel", (event: Event) => {
    const wheel = event as WheelEvent;
    wheel.preventDefault();
    const step = wheel.deltaY > 0 ? 1 : -1;
    host.setSpeed(host.getSpeed() + step);
    markInteraction();
    sync();
  });

  // Double-click resumes a paused run (§2.2) — anywhere on the pill.
  root.addEventListener("dblclick", (event: Event) => {
    markInteraction();
    if (host.status() === "paused") {
      host.toggle();
      sync();
    }
    // Swallow the double-click so it never reaches the document.
    event.preventDefault();
  });

  // ------------------------------------------------------------------
  // Rendering — one-way from the host (§2.2's parity rule)
  // ------------------------------------------------------------------

  function sync(): void {
    if (destroyed) {
      return;
    }
    const status = unavailable ? "unavailable" : (host.status() ?? "idle");
    root.setAttribute("data-flow-pill-state", status);

    const running = status === "running";
    const paused = status === "paused";
    const ended = status === "ended";

    // The round button: pause glyph while running, play otherwise —
    // after the end, play restarts from wherever the page sits.
    toggleButton.replaceChildren(icon(doc, running ? "pause" : "play", 16));
    const toggleLabel = getString(running ? "pill-pause" : "pill-play");
    toggleButton.setAttribute("aria-label", toggleLabel);
    toggleButton.title = toggleLabel;
    toggleButton.disabled = unavailable;

    // The slider + readout reflect the live speed, clamped in the host.
    const speed = Math.round(host.getSpeed());
    slider.value = String(speed);
    readout.textContent = getString("pill-speed-value", {
      args: { speed },
    });
    slider.disabled = unavailable;

    // The preset chip matching the current speed is lit (§2.3).
    for (const button of presetButtons) {
      const match =
        Number(button.getAttribute("data-flow-pill-preset")) === speed;
      if (match) {
        button.setAttribute("data-flow-active", "true");
        button.setAttribute("aria-pressed", "true");
      } else {
        button.removeAttribute("data-flow-active");
        button.setAttribute("aria-pressed", "false");
      }
      button.disabled = unavailable;
    }

    // The direction glyph: the pair of chevrons (the wireframe), the
    // title naming the current direction and the flip.
    directionButton.replaceChildren(
      icon(doc, "chevronUp", 11),
      icon(doc, "chevronDown", 11),
    );
    const direction = host.getDirection();
    const directionLabel = getString(
      direction === "down" ? "pill-direction-down" : "pill-direction-up",
    );
    directionButton.setAttribute("aria-label", directionLabel);
    directionButton.title = directionLabel;
    directionButton.setAttribute("data-flow-direction", direction);
    directionButton.disabled = unavailable;

    // The status line beneath (§2.3): paused → the resume hint with
    // the configured key; ended → the calm end note; unavailable →
    // §3.2's graceful state; hidden while running.
    if (paused) {
      hint.textContent =
        resumeKey.trim() !== ""
          ? getString("pill-paused-hint", { args: { key: resumeKey } })
          : getString("pill-paused");
    } else if (running && host.autopilot?.()) {
      // FR-11 / §2.3: the autopilot status line while the run follows
      // the timer.
      hint.textContent = getString("pill-autopilot-hint");
    } else if (ended) {
      hint.textContent = getString("pill-ended-hint");
    } else if (unavailable) {
      // #18: a paginated EPUB names its fix; everything else reads the
      // generic "not available here".
      hint.textContent = getString(
        unavailableReason === "paginated"
          ? "pill-paginated-hint"
          : "pill-unavailable-hint",
      );
    } else {
      hint.textContent = "";
    }
    hint.setAttribute("aria-hidden", String(hint.textContent === ""));

    if (!unavailable) {
      // The whole pill still carries its lift (the manager reads it).
      root.style.setProperty("--flow-pill-lift", `${lift}px`);
    }
  }

  markInteraction();
  sync();

  return {
    root,
    sync,
    markInteraction,
    getLift: () => lift,
    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      if (idleHandle !== null && win) {
        win.clearTimeout(idleHandle);
        idleHandle = null;
      }
      win?.removeEventListener("pointermove", onPointerMove);
      win?.removeEventListener("pointerup", onPointerUp);
      root.remove();
    },
  };
}

import { getString } from "../utils/locale";
import { htmlEl, icon } from "../ui/dom";
import type { ScrollDirection, ScrollStatus } from "./controller";

/**
 * The floating reader control pill (FR-10 / #16, UI-UX-DESIGN §2.3 —
 * binding): an island floating bottom-center of the reader, ~40 px
 * tall — the round play/pause button, a − / + stepper around the live
 * "8 px/s" readout, the 1–200 px/s speed slider (wheel = ±1 fine
 * tuning), the preset chips (4 / 8 / 12 by default — Slow / Steady /
 * Brisk), the direction flip, and close. A status line floats beneath
 * (the paused resume hint, the reached-the-end note, or "not available
 * here"). The island auto-fades to 60 % after 3 s of idleness, is
 * fully opaque on hover, drags vertically to lift out of the reading
 * line, and resumes a paused run on double-click.
 *
 * Collapse (the "edge"): a press on the chevron-down button sinks the
 * island behind the reader's bottom edge, leaving only a small tab —
 * the island's edge — with the running dot and a chevron-up; one press
 * brings the island back. The scroll itself is untouched by either.
 *
 * Structure: `root` is the dock — `.flow-pill`, sized and positioned to
 * the reader's on-screen rect by the manager, clipping whatever sinks
 * below its bottom edge; `.flow-pill-body` is the island (the toolbar);
 * `.flow-pill-edge` is the collapsed tab. Pure DOM + an injected
 * `ScrollPillHost` — the production manager binds the host to the
 * scroller service for one reader tab; the acceptance suite scripts
 * the host. All state renders through `sync()` from `host.status()`,
 * so the pill can never disagree with the engine (the same one-way
 * render rule the timer surfaces follow).
 *
 * ARIA (§5): the island is a labelled toolbar; every control carries
 * its own accessible label; the hint line is plain text — meaning never
 * rides on color alone (the edge tab's label names it; its dot is
 * decoration).
 */

/** §2.3: the idle fade kicks in after this long without interaction. */
export const PILL_IDLE_MS = 3000;

/** §2.3: the island body is 40 px tall (the hint floats beneath it). */
export const PILL_HEIGHT_PX = 40;

/** How far a drag may lift the island from its anchored bottom. */
const MAX_LIFT_PX = 400;

/** The − / + stepper: ±1 px/s a press, repeating after a held press. */
const STEP_PX = 1;
const STEP_HOLD_MS = 420;
const STEP_REPEAT_MS = 70;

/** A double-click straddling an expand is not a resume (§2.2). */
const EXPAND_DBLCLICK_MS = 350;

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
  /**
   * Whether the run was paused because the focus interval ended
   * (FR-11's always-on tie): the paused hint then says so. Optional.
   */
  pausedByTimer?(): boolean;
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
  /**
   * Open collapsed to the bottom-edge tab (the caller remembers the
   * user's choice). An unavailable reader always opens expanded — its
   * notice must be read.
   */
  collapsed?: boolean;
  /** The user collapsed or expanded the island — the caller persists it. */
  onCollapseChange?: (collapsed: boolean) => void;
  /** Idle-fade delay (default 3000 ms; the suite shortens it). */
  idleMs?: number;
}

export interface ScrollPill {
  /** The dock: position it over the reader's rect; it holds the island. */
  readonly root: HTMLElement;
  /** Re-read the host state and re-render (also after commands). */
  sync(): void;
  /** Any interaction resets the idle fade (hover, keys via the manager). */
  markInteraction(): void;
  /** The island's current vertical lift (dragged by the body). */
  getLift(): number;
  /** Sink the island to its edge tab (true) or raise it (false). */
  setCollapsed(collapsed: boolean): void;
  isCollapsed(): boolean;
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
    collapsed = false,
    onCollapseChange,
    idleMs = PILL_IDLE_MS,
  } = options;
  const win = doc.defaultView;

  let destroyed = false;
  let idleHandle: number | null = null;
  let lift = 0;
  // An unavailable reader must show its notice: it never opens collapsed.
  let isCollapsed = collapsed && !unavailable;
  let lastExpandAt = -Infinity;

  // ------------------------------------------------------------------
  // DOM (§2.3's anatomy, left → right like the wireframe)
  // ------------------------------------------------------------------

  const root = htmlEl(doc, "div", {
    class: "flow-pill",
    "data-flow-pill-state": "idle",
    "data-flow-pill-collapsed": String(isCollapsed),
  });

  // The dock is geometry only — it never paints and never takes a
  // pointer (the island and the edge tab re-enable their own). Said
  // inline, not just in the stylesheet: the sheet arrives by URI, and a
  // plugin update that leaves Zotero serving a stale one would
  // otherwise paint this whole-reader-rect dock with the pill styles
  // of the previous version — a giant blob over the reader (the
  // hot-reload breakage seen right after the island landed).
  root.style.backgroundColor = "transparent";
  root.style.borderStyle = "none";
  root.style.borderRadius = "0";
  root.style.boxShadow = "none";
  root.style.pointerEvents = "none";

  const body = htmlEl(doc, "div", {
    class: "flow-pill-body",
    role: "toolbar",
    "aria-label": getString("pill-label"),
  });

  const toggleButton = htmlEl(doc, "button", {
    class: "flow-pill-toggle",
    type: "button",
    "aria-label": getString("pill-play"),
    "data-flow-pill-action": "toggle",
  });

  // The − / + stepper around the live readout: a press steps ±1 px/s;
  // a held press repeats (the slider sweeps, this aims).
  const slowerButton = htmlEl(doc, "button", {
    class: "flow-pill-step",
    type: "button",
    "aria-label": getString("pill-slower"),
    title: getString("pill-slower"),
    "data-flow-pill-action": "slower",
  }) as HTMLButtonElement;
  slowerButton.append(icon(doc, "minus", 13));
  const readout = htmlEl(doc, "span", {
    class: "flow-pill-readout",
    "aria-hidden": "true",
  });
  const fasterButton = htmlEl(doc, "button", {
    class: "flow-pill-step",
    type: "button",
    "aria-label": getString("pill-faster"),
    title: getString("pill-faster"),
    "data-flow-pill-action": "faster",
  }) as HTMLButtonElement;
  fasterButton.append(icon(doc, "plus", 13));
  const stepper = htmlEl(doc, "div", { class: "flow-pill-stepper" });
  stepper.append(slowerButton, readout, fasterButton);

  const slider = htmlEl(doc, "input", {
    class: "flow-pill-speed",
    type: "range",
    min: "1",
    max: "200",
    step: "1",
    "aria-label": getString("pill-speed-label"),
    "data-flow-pill-action": "speed",
  }) as HTMLInputElement;
  const presetRow = htmlEl(doc, "div", { class: "flow-pill-presets" });
  const directionButton = htmlEl(doc, "button", {
    class: "flow-pill-direction",
    type: "button",
    "aria-label": getString("pill-direction-down"),
    "data-flow-pill-action": "direction",
  });
  const collapseButton = htmlEl(doc, "button", {
    class: "flow-pill-collapse",
    type: "button",
    "aria-label": getString("pill-collapse"),
    title: getString("pill-collapse"),
    "data-flow-pill-action": "collapse",
  });
  collapseButton.append(icon(doc, "chevronDown", 14));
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

  body.append(
    toggleButton,
    stepper,
    slider,
    presetRow,
    directionButton,
    collapseButton,
    closeButton,
    hint,
  );

  // The edge tab left at the reader's bottom edge while collapsed.
  const edgeDot = htmlEl(doc, "span", {
    class: "flow-pill-edge-dot",
    "aria-hidden": "true",
  });
  const edgeButton = htmlEl(doc, "button", {
    class: "flow-pill-edge",
    type: "button",
    "aria-label": getString("pill-expand"),
    title: getString("pill-expand"),
    "data-flow-pill-action": "expand",
  }) as HTMLButtonElement;
  edgeButton.append(edgeDot, icon(doc, "chevronUp", 13));

  root.append(body, edgeButton);

  // ------------------------------------------------------------------
  // Idle fade (§2.3: 60 % after 3 s, full on hover) — the island only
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
        if (!destroyed && !isCollapsed) {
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
    // Dragging up lifts the island away from the page's bottom edge.
    lift = Math.min(
      MAX_LIFT_PX,
      Math.max(0, dragStartLift + (dragStartY - pointer.clientY)),
    );
    body.style.setProperty("--flow-pill-lift", `${lift}px`);
  }

  function onPointerUp(): void {
    dragStartY = null;
  }

  root.addEventListener("pointerdown", onPointerDown);
  win?.addEventListener("pointermove", onPointerMove);
  win?.addEventListener("pointerup", onPointerUp);

  // ------------------------------------------------------------------
  // Collapse ↔ expand (the edge) — CSS animates the sink / raise
  // ------------------------------------------------------------------

  function setCollapsed(next: boolean): void {
    if (destroyed || next === isCollapsed) {
      return;
    }
    isCollapsed = next;
    if (!next) {
      lastExpandAt = Date.now();
    }
    root.setAttribute("data-flow-pill-collapsed", String(isCollapsed));
    // The sunken island leaves the tab order and the accessibility
    // tree; the edge tab is the one control left.
    if (isCollapsed) {
      root.removeAttribute("data-flow-pill-idle");
      body.setAttribute("inert", "");
      body.setAttribute("aria-hidden", "true");
    } else {
      body.removeAttribute("inert");
      body.removeAttribute("aria-hidden");
      // The island re-appears fully opaque; the idle clock restarts.
      markInteraction();
    }
    onCollapseChange?.(isCollapsed);
  }

  // ------------------------------------------------------------------
  // Commands — one delegated click listener + the input-specific ones
  // (slider input / wheel fine-tuning, §2.3; the stepper's hold).
  // ------------------------------------------------------------------

  function step(delta: number): void {
    host.setSpeed(host.getSpeed() + delta);
    sync();
  }

  root.addEventListener("click", (event: Event) => {
    const target = event.target as Element;
    const action = target
      .closest("[data-flow-pill-action]")
      ?.getAttribute("data-flow-pill-action");
    markInteraction();
    switch (action) {
      case "toggle":
        host.toggle();
        sync();
        return;
      case "slower":
        step(-STEP_PX);
        return;
      case "faster":
        step(STEP_PX);
        return;
      case "direction":
        host.setDirection(host.getDirection() === "down" ? "up" : "down");
        sync();
        return;
      case "collapse":
        setCollapsed(true);
        return;
      case "expand":
        setCollapsed(false);
        return;
      case "close":
        host.close();
        return;
      default:
        break;
    }
    const preset = target
      .closest("[data-flow-pill-preset]")
      ?.getAttribute("data-flow-pill-preset");
    if (preset !== null && preset !== undefined) {
      host.setSpeed(Number(preset));
      sync();
    }
  });

  /** A held − / + press repeats its step (pointer capture keeps the
   * release reachable even when the pointer leaves the button). */
  function bindHold(button: HTMLButtonElement, delta: number): void {
    if (!win) {
      return;
    }
    const view = win;
    let holdHandle: number | null = null;
    let repeatHandle: number | null = null;
    const stop = (): void => {
      if (holdHandle !== null) {
        view.clearTimeout(holdHandle);
      }
      if (repeatHandle !== null) {
        view.clearInterval(repeatHandle);
      }
      holdHandle = null;
      repeatHandle = null;
    };
    holdStops.push(stop);
    button.addEventListener("pointerdown", (event: Event) => {
      const pointer = event as PointerEvent;
      if (button.disabled) {
        return;
      }
      stop();
      try {
        (pointer.target as Element | null)?.setPointerCapture?.(
          pointer.pointerId,
        );
      } catch {
        // capture unsupported — pointerup on the button still stops it
      }
      holdHandle = view.setTimeout(() => {
        holdHandle = null;
        repeatHandle = view.setInterval(() => {
          if (button.disabled || destroyed) {
            stop();
            return;
          }
          step(delta);
        }, STEP_REPEAT_MS);
      }, STEP_HOLD_MS);
    });
    button.addEventListener("pointerup", stop);
    button.addEventListener("pointercancel", stop);
    view.addEventListener("blur", stop);
  }
  const holdStops: Array<() => void> = [];
  bindHold(slowerButton, -STEP_PX);
  bindHold(fasterButton, STEP_PX);

  slider.addEventListener("input", () => {
    host.setSpeed(Number(slider.value));
    markInteraction();
    sync();
  });

  // Wheel = ±1 fine tuning (§2.3) — never let it scroll the document.
  slider.addEventListener("wheel", (event: Event) => {
    const wheel = event as WheelEvent;
    wheel.preventDefault();
    const stepDirection = wheel.deltaY > 0 ? 1 : -1;
    host.setSpeed(host.getSpeed() + stepDirection);
    markInteraction();
    sync();
  });

  // Double-click resumes a paused run (§2.2) — anywhere on the island.
  // The click pair that expands the edge lands here too; it is not a
  // resume of anything.
  root.addEventListener("dblclick", (event: Event) => {
    markInteraction();
    if (Date.now() - lastExpandAt < EXPAND_DBLCLICK_MS) {
      return;
    }
    if (!isCollapsed && host.status() === "paused") {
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

    // The slider + readout + stepper reflect the live speed, clamped in
    // the host; a step button at the range's end is disabled.
    const speed = Math.round(host.getSpeed());
    slider.value = String(speed);
    readout.textContent = getString("pill-speed-value", {
      args: { speed },
    });
    // The sweep's filled share (the Chromium track preview reads it;
    // Gecko paints ::-moz-range-progress itself).
    body.style.setProperty("--flow-pill-fill", `${((speed - 1) / 199) * 100}%`);
    slider.disabled = unavailable;
    slowerButton.disabled = unavailable || speed <= 1;
    fasterButton.disabled = unavailable || speed >= 200;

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
    collapseButton.disabled = unavailable;

    // The status line beneath (§2.3): paused → the resume hint with
    // the configured key (naming the timer when it ended the run);
    // ended → the calm end note; unavailable → §3.2's graceful state;
    // hidden while running unless autopilot is on.
    if (paused) {
      if (resumeKey.trim() !== "") {
        hint.textContent = getString(
          host.pausedByTimer?.()
            ? "pill-paused-timer-hint"
            : "pill-paused-hint",
          { args: { key: resumeKey } },
        );
      } else {
        hint.textContent = getString("pill-paused");
      }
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

    // The edge tab's dot: filled while the run scrolls, hollow when it
    // is paused or ended (the label carries the meaning; the dot only
    // echoes it).
    edgeButton.setAttribute(
      "data-flow-edge-state",
      running ? "running" : "idle",
    );

    if (!unavailable) {
      body.style.setProperty("--flow-pill-lift", `${lift}px`);
    }
  }

  // The initial collapse state (the attribute is set above; the
  // sunken island must also leave the tab order).
  if (isCollapsed) {
    body.setAttribute("inert", "");
    body.setAttribute("aria-hidden", "true");
  }
  markInteraction();
  sync();

  return {
    root,
    sync,
    markInteraction,
    getLift: () => lift,
    setCollapsed,
    isCollapsed: () => isCollapsed,
    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      if (idleHandle !== null && win) {
        win.clearTimeout(idleHandle);
        idleHandle = null;
      }
      for (const stop of holdStops) {
        stop();
      }
      win?.removeEventListener("pointermove", onPointerMove);
      win?.removeEventListener("pointerup", onPointerUp);
      for (const stop of holdStops) {
        win?.removeEventListener("blur", stop);
      }
      root.remove();
    },
  };
}

/**
 * Smart pause (FR-10 / #17, AUTO-SCROLL §2.2): any manual input inside the
 * reader's view pauses the run — never the timer — and the resuming gesture
 * is ignored for a short grace window so it does not immediately re-pause.
 *
 * Pure DOM over injected surfaces — the view document pdf.js lives in, its
 * frame, the scroll container and the reader document that carries the
 * active-tool marker — and a `pause` command. `ScrollerService` creates one
 * watcher per controller over the same view the engine scrolls, so the
 * watcher dies with the controller. Every listener is passive (nothing here
 * ever prevents or re-dispatches an event); disposal removes every listener
 * and disconnects both observers.
 *
 * The pause triggers (§2.2):
 * - manual scrolling: `wheel`, `touchstart`, a pressed-pointer drag
 *   (`pointermove` with buttons held — a selection drag or the sidebar
 *   splitter), and the keyboard scroll keys without modifiers
 * - text selection: `selectionchange` while the selection is not collapsed
 * - annotation mode: Zotero's reader writes the active tool to the reader
 *   document's `body[data-tool]` (its `setTool`); anything but the pointer
 *   tool means the user is about to annotate
 * - layout changes: the view frame's `resize` and the container's
 *   `ResizeObserver` (sidebar drag, pane resize, zoom) — a resize re-anchors
 *   the page, which the engine would otherwise read as a foreign position
 *
 * Pausing is instant (the engine cancels its next frame) — no easing, so
 * `prefers-reduced-motion` needs no special case here.
 */

/** §2.2's grace window after a resume — the resuming gesture is ignored. */
export const SMART_PAUSE_GRACE_MS = 400;

/** The reader tools that mean "annotating" (everything but the pointer). */
const POINTER_TOOL = "pointer";

/** Keyboard scroll keys (§2.2) — only unmodified, and never inside inputs. */
const SCROLL_KEYS: ReadonlySet<string> = new Set([
  " ",
  "Spacebar",
  "ArrowDown",
  "ArrowUp",
  "PageDown",
  "PageUp",
  "Home",
  "End",
]);

export interface SmartPauseOptions {
  /** The view document (pdf.js's viewer.html inside the reader). */
  doc: Document;
  /** The view document's window — the `resize` listener rides it. */
  frame?: Window | null;
  /** The scroll container — a size change pauses (sidebar drag, resize, zoom). */
  container?: Element | null;
  /**
   * The reader document whose `body[data-tool]` names the active tool
   * (Zotero's reader `setTool`). Omit on a reader without the marker.
   */
  toolDoc?: Document | null;
  /** Pause the run (the service binds it to the controller). */
  pause(): void;
  /** Whether a run is live — idle / paused / ended runs never react. */
  isRunning(): boolean;
  /** The grace window after a resume (default 400 ms). */
  graceMs?: number;
  /** Clock (default Date.now). */
  now?: () => number;
  /** ResizeObserver factory (injectable; default the view's global). */
  createResizeObserver?: (callback: () => void) => {
    observe(target: Element): void;
    disconnect(): void;
  };
  /** MutationObserver factory (injectable; default the tool doc's global). */
  createMutationObserver?: (callback: () => void) => {
    observe(target: Element, options: MutationObserverInit): void;
    disconnect(): void;
  };
}

export interface SmartPause {
  /** Forget the resuming gesture: input is ignored for `graceMs` (§2.2). */
  armGrace(): void;
  /** Whether input currently pauses the run (false inside the grace window). */
  isArmed(): boolean;
  /** Drop every listener and observer. */
  dispose(): void;
}

export function createSmartPause(options: SmartPauseOptions): SmartPause {
  const {
    doc,
    frame = null,
    container = null,
    toolDoc = null,
    pause,
    isRunning,
    graceMs = SMART_PAUSE_GRACE_MS,
  } = options;
  const now = options.now ?? (() => Date.now());
  let graceUntil = 0;
  let disposed = false;
  let resizeObserver: {
    observe(target: Element): void;
    disconnect(): void;
  } | null = null;
  let toolObserver: {
    observe(target: Element, options: MutationObserverInit): void;
    disconnect(): void;
  } | null = null;

  /** Input pauses the run only while armed and a run is live. */
  function trip(): void {
    if (!disposed && now() >= graceUntil && isRunning()) {
      pause();
    }
  }

  function onWheel(): void {
    trip();
  }

  function onTouchStart(): void {
    trip();
  }

  function onPointerMove(event: Event): void {
    // A pressed-pointer move is a drag — a selection drag or a splitter.
    if ((event as PointerEvent).buttons !== 0) {
      trip();
    }
  }

  function onKeyDown(event: Event): void {
    const key = event as KeyboardEvent;
    // Modified keys are shortcuts (the plugin's own Alt+arrows ride the
    // chrome window), and typed input inside a field is not scrolling.
    if (key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) {
      return;
    }
    const target = key.target as Element | null;
    if (target?.closest?.("input, textarea, select, [contenteditable=true]")) {
      return;
    }
    if (SCROLL_KEYS.has(key.key)) {
      trip();
    }
  }

  function onSelectionChange(): void {
    const selection =
      doc.defaultView?.getSelection?.() ?? doc.getSelection?.() ?? null;
    if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
      trip();
    }
  }

  function onResize(): void {
    trip();
  }

  doc.addEventListener("wheel", onWheel, { passive: true, capture: true });
  doc.addEventListener("touchstart", onTouchStart, {
    passive: true,
    capture: true,
  });
  doc.addEventListener("pointermove", onPointerMove, {
    passive: true,
    capture: true,
  });
  doc.addEventListener("keydown", onKeyDown, { passive: true, capture: true });
  doc.addEventListener("selectionchange", onSelectionChange);
  frame?.addEventListener("resize", onResize, { passive: true });

  // The container's size: skip ResizeObserver's initial notification —
  // only a *change* (sidebar drag, pane resize, zoom) pauses.
  if (container) {
    const make = options.createResizeObserver ?? defaultResizeObserver(doc);
    if (make) {
      let initial = true;
      resizeObserver = make(() => {
        if (initial) {
          initial = false;
          return;
        }
        trip();
      });
      resizeObserver.observe(container);
    }
  }

  // The active tool: Zotero's reader writes `body[data-tool]` on its own
  // document whenever the tool changes.
  const toolBody = toolDoc?.body ?? null;
  if (toolBody) {
    const make =
      options.createMutationObserver ?? defaultMutationObserver(toolDoc!);
    if (make) {
      toolObserver = make(() => {
        const tool = toolBody.getAttribute("data-tool");
        if (tool && tool !== POINTER_TOOL) {
          trip();
        }
      });
      toolObserver.observe(toolBody, {
        attributes: true,
        attributeFilter: ["data-tool"],
      });
    }
  }

  return {
    armGrace(): void {
      graceUntil = now() + graceMs;
    },
    isArmed(): boolean {
      return !disposed && now() >= graceUntil;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      // The tab may already be closed when the watcher dies: its view
      // document and frame are dead objects then, and the listeners
      // went with the document — every removal is best effort.
      try {
        doc.removeEventListener("wheel", onWheel, true);
        doc.removeEventListener("touchstart", onTouchStart, true);
        doc.removeEventListener("pointermove", onPointerMove, true);
        doc.removeEventListener("keydown", onKeyDown, true);
        doc.removeEventListener("selectionchange", onSelectionChange);
        frame?.removeEventListener("resize", onResize);
      } catch {
        // dead wrappers — nothing left to remove
      }
      try {
        resizeObserver?.disconnect();
      } catch {
        // dead view
      }
      resizeObserver = null;
      try {
        toolObserver?.disconnect();
      } catch {
        // dead reader document
      }
      toolObserver = null;
    },
  };
}

/** The view's ResizeObserver (absent on an engine without it — no pauses). */
function defaultResizeObserver(doc: Document) {
  const Scope = (doc.defaultView ?? undefined) as
    | { ResizeObserver?: new (callback: () => void) => ResizeObserver }
    | undefined;
  const Ctor = Scope?.ResizeObserver;
  if (!Ctor) {
    return undefined;
  }
  return (callback: () => void) => new Ctor(callback);
}

/** The reader document's MutationObserver (absent — no tool pauses). */
function defaultMutationObserver(doc: Document) {
  const Scope = (doc.defaultView ?? undefined) as
    | { MutationObserver?: new (callback: () => void) => MutationObserver }
    | undefined;
  const Ctor = Scope?.MutationObserver;
  if (!Ctor) {
    return undefined;
  }
  return (callback: () => void) => new Ctor(callback);
}

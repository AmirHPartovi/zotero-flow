import { getPref } from "../store/prefs";
import { showFlowToast } from "../ui/toast";
import { getString } from "../utils/locale";
import { detectScrollContainer } from "./containers";
import {
  ScrollController,
  clampScrollSpeed,
  type ScrollControllerOptions,
  type ScrollDirection,
  type ScrollStatus,
} from "./controller";

/**
 * The scroll engine's service (FR-10 / #15, ARCHITECTURE §3): one
 * ScrollController per reader tab, keyed by tab ID, plus the single
 * adapter over Zotero's reader surface (§5's isolation rule — every
 * internal `_iframe` access lives here, feature-detected, so a future
 * Zotero breakage is a one-file fix, exactly like
 * `src/link/item-link.ts`).
 *
 * Controllers are created on demand (start/toggle) and die three ways:
 * explicitly (stop / disposeAll — the shutdown path), at the document
 * edge (the run completed: the controller is dropped and the end hook
 * fires — the gentle §2.3 toast in production), or through the loop's
 * own attached-container guard when the tab closes or the reader
 * reloads mid-scroll (a closed document stops its iframe's rAF with
 * it — no zombie scrolling, §3.3). The full tab-open/select/close
 * lifecycle watcher (with the §7 250 ms polling fallback) belongs to
 * the pill (#16), which must mount per reader tab anyway; until then,
 * a sweep on every service call drops entries whose container left
 * the document, so the map never grows unbounded.
 *
 * Every seam is injectable — the resolver (production reads the live
 * reader via `Zotero.Reader.getByTabID`), the controller factory (the
 * acceptance suite injects manual-frame controllers for a
 * deterministic rAF) and the end hook — so the bookkeeping is tested
 * without a real PDF, the same way the mixer suite drives a recorder
 * engine.
 */

/** The scroll surfaces of one reader tab (the adapter's output). */
export interface ReaderScrollContext {
  /** The detected scroll container (§3.2). */
  container: Element;
  /** The reader iframe's window — the rAF and clock owner (§3.3). */
  frame: Window;
}

export interface ScrollerServiceOptions {
  /**
   * Resolve a tab's scroll surfaces. Production reads the live reader
   * (feature-detected); the acceptance suite scripts scratch DOM.
   */
  resolveContext?: (tabID: string) => ReaderScrollContext | null;
  /** The default speed source (production: the `scrollDefaultSpeed` pref). */
  defaultSpeed?: () => number;
  /** The end-of-document hook (production: the gentle §2.3 toast). */
  onEnded?: (tabID: string) => void;
  /**
   * Controller factory — the acceptance suite swaps in manual-frame
   * controllers (a scripted rAF); production uses the real thing.
   */
  createController?: (options: ScrollControllerOptions) => ScrollController;
}

export class ScrollerService {
  private readonly controllers = new Map<string, ScrollController>();
  private readonly resolveContext: (
    tabID: string,
  ) => ReaderScrollContext | null;
  private readonly defaultSpeed: () => number;
  private readonly onEnded: (tabID: string) => void;
  private readonly createController: (
    options: ScrollControllerOptions,
  ) => ScrollController;

  constructor(options: ScrollerServiceOptions = {}) {
    this.resolveContext = options.resolveContext ?? resolveReaderScrollContext;
    this.defaultSpeed = options.defaultSpeed ?? defaultScrollSpeed;
    this.onEnded = options.onEnded ?? defaultEndToast;
    this.createController =
      options.createController ?? ((init) => new ScrollController(init));
  }

  /** The tab's live controller, if one exists (the pill's handle, #16). */
  getController(tabID: string): ScrollController | null {
    this.sweep();
    return this.controllers.get(tabID) ?? null;
  }

  /** The tab's status (null = no controller — not scrolling). */
  getStatus(tabID: string): ScrollStatus | null {
    return this.getController(tabID)?.getStatus() ?? null;
  }

  /**
   * Start (or keep) scrolling a tab. False when the reader exposes no
   * scroll container (§3.2's graceful state) — nothing is created.
   */
  start(tabID: string): boolean {
    this.sweep();
    const existing = this.controllers.get(tabID);
    if (existing) {
      existing.start();
      return true;
    }
    const context = this.resolveContext(tabID);
    if (!context) {
      return false;
    }
    const controller = this.createController({
      container: context.container,
      frame: context.frame,
      speed: this.defaultSpeed(),
      onEnd: () => this.handleEnd(tabID),
    });
    this.controllers.set(tabID, controller);
    controller.start();
    return true;
  }

  /** Pause the tab's loop (the pill's pause; #17's smart pause rides here). */
  pause(tabID: string): boolean {
    return this.controllers.get(tabID)?.pause() ?? false;
  }

  /** Resume a paused loop. */
  resume(tabID: string): boolean {
    return this.controllers.get(tabID)?.resume() ?? false;
  }

  /** Stop and drop the tab's controller (the pill's close). */
  stop(tabID: string): boolean {
    const controller = this.controllers.get(tabID);
    if (!controller) {
      return false;
    }
    controller.dispose();
    this.controllers.delete(tabID);
    return true;
  }

  /**
   * Play/pause in one call (the shortcut and the pill's button, §2.1):
   * "started" / "resumed" / "paused" — or false when the reader has no
   * scroll container.
   */
  toggle(tabID: string): "started" | "resumed" | "paused" | false {
    this.sweep();
    const controller = this.controllers.get(tabID);
    if (!controller) {
      return this.start(tabID) ? "started" : false;
    }
    const status = controller.getStatus();
    if (status === "running") {
      controller.pause();
      return "paused";
    }
    controller.start();
    return status === "paused" ? "resumed" : "started";
  }

  /** Live speed change on the tab's controller (clamped in the engine). */
  setSpeed(tabID: string, speed: number): boolean {
    const controller = this.controllers.get(tabID);
    if (!controller) {
      return false;
    }
    controller.setSpeed(speed);
    return true;
  }

  /** Live direction flip on the tab's controller (§2.1 — never stops). */
  setDirection(tabID: string, direction: ScrollDirection): boolean {
    const controller = this.controllers.get(tabID);
    if (!controller) {
      return false;
    }
    controller.setDirection(direction);
    return true;
  }

  /** Stop and drop everything (the shutdown path). */
  disposeAll(): void {
    for (const controller of this.controllers.values()) {
      controller.dispose();
    }
    this.controllers.clear();
  }

  /**
   * Drop entries whose container left the document (tab closed, reader
   * reloaded) — the loop already stopped itself; this keeps the map
   * honest without a lifecycle watcher (which lands with the pill, #16).
   */
  private sweep(): void {
    for (const [tabID, controller] of this.controllers) {
      if (!controller.isAttached()) {
        controller.dispose();
        this.controllers.delete(tabID);
      }
    }
  }

  private handleEnd(tabID: string): void {
    // The run completed: drop the controller (the pill's idle state is
    // "no controller"; a fresh toggle creates one wherever the
    // container now sits) and announce the end through the hook.
    const controller = this.controllers.get(tabID);
    if (controller) {
      controller.dispose();
      this.controllers.delete(tabID);
    }
    this.onEnded(tabID);
  }
}

// ---------------------------------------------------------------------
// Production adapters — the §5 isolation (reader internals live here)
// ---------------------------------------------------------------------

/**
 * The live reader's scroll surfaces: `Zotero.Reader.getByTabID` (the
 * public getter, the same pattern `item-link.ts` uses) → the reader's
 * `_iframe` (internal, feature-detected) → §3.2's detection inside the
 * iframe's document. Null anywhere along the way — the graceful
 * "not available here" state, never a throw.
 */
function resolveReaderScrollContext(tabID: string): ReaderScrollContext | null {
  try {
    const reader = (
      Zotero as unknown as {
        Reader?: { getByTabID?: (tabID: string) => unknown };
      }
    ).Reader?.getByTabID?.(tabID);
    const iframeEl = (
      reader as
        | {
            _iframe?: {
              contentWindow?: Window | null;
              contentDocument?: Document | null;
            };
          }
        | undefined
    )?._iframe;
    const doc = iframeEl?.contentDocument ?? null;
    const frame = iframeEl?.contentWindow ?? doc?.defaultView ?? null;
    if (!doc || !frame) {
      return null;
    }
    const container = detectScrollContainer(doc);
    if (!container) {
      return null;
    }
    return { container, frame };
  } catch {
    // Reader internals absent or reshaped — auto-scroll is not
    // available here; the rest of the plugin is untouched.
    return null;
  }
}

/** The pref-sourced default speed (foreign writes clamp to 1–200). */
function defaultScrollSpeed(): number {
  return clampScrollSpeed(Number(getPref("scrollDefaultSpeed")));
}

/** The gentle end-of-document note (§2.3) — one toast per completed run. */
function defaultEndToast(_tabID: string): void {
  const title = getString("scroll-end-title");
  const body = getString("scroll-end-body");
  for (const win of Zotero.getMainWindows()) {
    showFlowToast({ win, title, body });
  }
}

/** The production singleton — wired in onStartup as Zotero.Flow.api.scroller. */
export const scrollerService = new ScrollerService();

import { getPref } from "../store/prefs";
import { createSmartPause, type SmartPause } from "./smart-pause";
import { showFlowToast } from "../ui/toast";
import { getString } from "../utils/locale";
import { detectScrollContainer, resolveViewDocument } from "./containers";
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
 * it — no zombie scrolling, §3.3). Tab switches are the pill manager's
 * (#16/#17, #46): a `Zotero.Notifier` "tab" observer pauses the run and
 * unmounts the pill the moment another tab is selected (the 250 ms
 * sync as the fallback), and the shortcut resumes the paused controller
 * on return; a sweep on every service call drops entries
 * whose container left the document (a dead wrapper reads as
 * detached), so the map never grows unbounded. Each controller owns one
 * smart-pause watcher (#17) over the same view — see smart-pause.ts.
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
  /** The view frame — the rAF and clock owner (§3.3). */
  frame: Window;
  /**
   * The view document the container lives in (pdf.js's viewer.html inside
   * the reader) — the #17 smart-pause listeners ride it. Absent on a
   * scripted context: no watcher, no smart pause.
   */
  doc?: Document | null;
  /**
   * The reader's own document, whose `body[data-tool]` names the active
   * tool (annotation mode pauses, §2.2). Optional.
   */
  readerDoc?: Document | null;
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
  /** The #17 smart-pause watcher of each live controller (same lifetime). */
  private readonly watchers = new Map<string, SmartPause>();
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

  /** Every tab with a live controller, after the stale sweep (#46). */
  liveTabs(): string[] {
    this.sweep();
    return [...this.controllers.keys()];
  }

  /**
   * Whether the tab has a scroll container to run on (#67) — the probe
   * the auto-mount uses before showing anything: a reader with nothing
   * to scroll shows no tab. Starts nothing.
   */
  canScroll(tabID: string): boolean {
    return this.resolveContext(tabID) !== null;
  }

  /**
   * Start (or keep) scrolling a tab. False when the reader exposes no
   * scroll container (§3.2's graceful state) — nothing is created.
   * `speed` seeds a fresh controller (#47): the manager hands over the
   * reader type's remembered speed so a restart after the document edge
   * never falls back to the global default; omitted, the pref's default.
   */
  start(tabID: string, speed?: number): boolean {
    this.sweep();
    const existing = this.controllers.get(tabID);
    if (existing) {
      if (existing.getStatus() === "paused") {
        existing.start();
        this.armGrace(tabID);
      }
      return true;
    }
    const context = this.resolveContext(tabID);
    if (!context) {
      return false;
    }
    const controller = this.createController({
      container: context.container,
      frame: context.frame,
      speed: speed ?? this.defaultSpeed(),
      onEnd: () => this.handleEnd(tabID),
    });
    this.controllers.set(tabID, controller);
    if (context.doc) {
      // §2.2: manual input inside the view pauses this run — the watcher
      // shares the controller's lifetime and dies with it.
      this.watchers.set(
        tabID,
        createSmartPause({
          doc: context.doc,
          frame: context.frame,
          container: context.container,
          toolDoc: context.readerDoc ?? null,
          pause: () => controller.pause(),
          isRunning: () => controller.getStatus() === "running",
        }),
      );
    }
    controller.start();
    // §2.2's grace window rides a fresh start too: a reader still
    // settling its own layout (Zotero 11's snapshot view runs a late
    // pass — style mutations and a real resize — right after open)
    // would otherwise pause the run it just began. The resize trigger
    // exists for the user's sidebar drags and pane resizes, not for
    // the reader's startup settle.
    this.armGrace(tabID);
    return true;
  }

  /** Pause the tab's loop (the pill's pause; #17's smart pause rides here). */
  pause(tabID: string): boolean {
    return this.controllers.get(tabID)?.pause() ?? false;
  }

  /** Resume a paused loop (the #17 grace window follows the resume). */
  resume(tabID: string): boolean {
    const resumed = this.controllers.get(tabID)?.resume() ?? false;
    if (resumed) {
      this.armGrace(tabID);
    }
    return resumed;
  }

  /** Stop and drop the tab's controller (the pill's close). */
  stop(tabID: string): boolean {
    const controller = this.controllers.get(tabID);
    if (!controller) {
      return false;
    }
    controller.dispose();
    this.controllers.delete(tabID);
    this.watchers.get(tabID)?.dispose();
    this.watchers.delete(tabID);
    return true;
  }

  /**
   * Play/pause in one call (the shortcut and the pill's button, §2.1):
   * "started" / "resumed" / "paused" — or false when the reader has no
   * scroll container. `speed` seeds a controller created here (#47).
   */
  toggle(
    tabID: string,
    speed?: number,
  ): "started" | "resumed" | "paused" | false {
    this.sweep();
    const controller = this.controllers.get(tabID);
    if (!controller) {
      return this.start(tabID, speed) ? "started" : false;
    }
    const status = controller.getStatus();
    if (status === "running") {
      controller.pause();
      return "paused";
    }
    controller.start();
    if (status === "paused") {
      this.armGrace(tabID);
      return "resumed";
    }
    return "started";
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
    for (const watcher of this.watchers.values()) {
      watcher.dispose();
    }
    this.watchers.clear();
  }

  /**
   * Drop entries whose container left the document (tab closed, reader
   * reloaded) — the loop already stopped itself; this keeps the map
   * honest even where no lifecycle event fires (the pill manager's
   * `Zotero.Notifier` tab observer handles the announced cases, #46).
   */
  private sweep(): void {
    for (const [tabID, controller] of this.controllers) {
      if (!controller.isAttached()) {
        controller.dispose();
        this.controllers.delete(tabID);
        this.watchers.get(tabID)?.dispose();
        this.watchers.delete(tabID);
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
    this.watchers.get(tabID)?.dispose();
    this.watchers.delete(tabID);
    this.onEnded(tabID);
  }

  /** §2.2: the grace window after every resume, when a watcher is live. */
  private armGrace(tabID: string): void {
    this.watchers.get(tabID)?.armGrace();
  }
}

// ---------------------------------------------------------------------
// Production adapters — the §5's isolation (reader internals live here)
// ---------------------------------------------------------------------

/**
 * The live reader's scroll surfaces: `Zotero.Reader.getByTabID` (the
 * public getter, the same pattern `item-link.ts` uses) → the reader's
 * `_iframe` (internal, feature-detected; a XUL `<browser>`) → its
 * document → the view iframe nested under `#primary-view`
 * (`resolveViewDocument`: pdf.js's `viewer.html` lives there, so that
 * is where §3.2's detection runs) → the container and the frame whose
 * rAF drives the loop. Null anywhere along the way — the graceful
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
    const readerDoc = iframeEl?.contentDocument ?? null;
    if (!readerDoc) {
      return null;
    }
    const view = resolveViewDocument(readerDoc);
    const container = detectScrollContainer(view.doc);
    if (!container) {
      return null;
    }
    const frame =
      view.frame ?? iframeEl?.contentWindow ?? view.doc.defaultView ?? null;
    if (!frame) {
      return null;
    }
    return { container, frame, doc: view.doc, readerDoc };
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

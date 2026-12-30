import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import { createScrollPill, type ScrollPillHost } from "../src/scroller/pill";
import {
  createWindowScrollUI,
  type ReaderRect,
  type WindowScrollUI,
} from "../src/scroller/pill-manager";
import {
  ScrollerService,
  type ReaderScrollContext,
} from "../src/scroller/scroller-service";
import {
  SCROLL_SPEED_LIMITS,
  ScrollController,
  type ScrollControllerOptions,
} from "../src/scroller/controller";
import {
  getPref,
  getScrollSpeedFor,
  setPref,
  setScrollSpeedFor,
} from "../src/store/prefs";
import { htmlEl } from "../src/ui/dom";

/**
 * FR-10 acceptance suite (#16): the floating control pill and its
 * per-window manager. The pill is pure DOM + an injected host, and the
 * manager's every reader-facing seam (active tab, on-screen rect,
 * reader type) is injectable — so the whole §2.1/§2.3 surface is
 * driven on scratch DOM with a scripted engine, the same determinism
 * contract the timer and scroller suites use. The live adapters
 * (Zotero_Tabs, Reader._iframe, the renderToolbar button) stay
 * feature-detected and belong to the §4 manual checklist.
 */

/** A scripted frame queue (the controller's rAF seam). */
function manualFrames() {
  const queue: Array<{ handle: number; callback: () => void }> = [];
  const cancelled = new Set<number>();
  let nextHandle = 0;
  return {
    schedule: (callback: () => void): number => {
      nextHandle += 1;
      queue.push({ handle: nextHandle, callback });
      return nextHandle;
    },
    cancel: (handle: number): void => {
      cancelled.add(handle);
    },
    flush: (count = 1): void => {
      let run = 0;
      while (run < count && queue.length > 0) {
        const entry = queue.shift()!;
        if (cancelled.has(entry.handle)) {
          continue;
        }
        entry.callback();
        run += 1;
      }
    },
    pending: (): number =>
      queue.filter((entry) => !cancelled.has(entry.handle)).length,
  };
}

/** A scripted frame clock. */
function manualClock() {
  const state = { at: 0 };
  return {
    now: (): number => state.at,
    advance: (ms: number): void => {
      state.at += ms;
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The scripted host: the pill's commands, recorded, plus a status setter. */
type ScriptedHost = ScrollPillHost & {
  commands: string[];
  /** Move the engine to a status of the test's choosing. */
  setStatus(next: string | null): void;
};

/** A recorded, scriptable pill host. */
function scriptedHost(
  state: {
    status?: string | null;
    speed?: number;
    direction?: string;
  } = {},
): ScriptedHost {
  const commands: string[] = [];
  const live: {
    status: string | null;
    speed: number;
    direction: string;
  } = {
    status: state.status ?? "running",
    speed: state.speed ?? 45,
    direction: state.direction ?? "down",
  };
  return {
    commands,
    status: () => live.status as "running" | "paused" | "ended" | "idle" | null,
    getSpeed: () => live.speed,
    setSpeed(px: number): void {
      commands.push(`speed:${px}`);
      live.speed = px;
    },
    getDirection: () => live.direction as "down" | "up",
    setDirection(direction: "down" | "up"): void {
      commands.push(`direction:${direction}`);
      live.direction = direction;
    },
    toggle(): "started" | "resumed" | "paused" | false {
      commands.push("toggle");
      if (live.status === "running") {
        live.status = "paused";
        return "paused";
      }
      live.status = "running";
      return "resumed";
    },
    close(): void {
      commands.push("close");
      live.status = null;
    },
    setStatus(next: string | null): void {
      live.status = next;
    },
  };
}

describe("reader scroll pill (FR-10 / #16)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
  });

  describe("the pill component (§2.3)", function () {
    /** A pill mounted on a scratch host element, on a scripted host. */
    function mountedPill(
      state: Parameters<typeof scriptedHost>[0] = {},
      options: { unavailable?: boolean; idleMs?: number } = {},
    ) {
      const host = scriptedHost(state);
      const mount = htmlEl(doc, "div");
      doc.documentElement!.appendChild(mount);
      const pill = createScrollPill({
        doc,
        host,
        presets: [20, 45, 80],
        resumeKey: "Ctrl+Alt+S",
        unavailable: options.unavailable ?? false,
        idleMs: options.idleMs ?? 0,
      });
      mount.appendChild(pill.root);
      return { host, mount, pill };
    }

    function click(el: Element | null): void {
      el?.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    }

    it("renders the running state — pause glyph, live readout, lit preset", function () {
      const { pill } = mountedPill({ status: "running", speed: 45 });
      try {
        assert.equal(pill.root.getAttribute("data-flow-pill-state"), "running");
        assert.include(
          pill.root.querySelector(".flow-pill-toggle")?.innerHTML ?? "",
          "flow-icon-pause",
          "a running pill shows the pause glyph",
        );
        assert.match(
          pill.root.querySelector(".flow-pill-readout")?.textContent ?? "",
          /45 px\/s/,
        );
        const active = pill.root.querySelector(
          ".flow-pill-preset[data-flow-active='true']",
        );
        assert.equal(active?.textContent, "45");
        assert.equal(
          pill.root.querySelector(".flow-pill-hint")?.textContent,
          "",
          "no hint while running",
        );
      } finally {
        pill.destroy();
      }
    });

    it("never paints and never takes a pointer — geometry only", function () {
      // The dock is sized to the whole reader rect; if a stale sheet
      // ever paints it (a plugin update served by a running Zotero),
      // it becomes a giant blob over the reader. The inline styles are
      // the insurance; this pins them.
      const { pill } = mountedPill({ status: "running", speed: 45 });
      try {
        const style = pill.root.style;
        assert.equal(
          style.pointerEvents,
          "none",
          "the dock is click-through",
        );
        assert.equal(
          style.backgroundColor,
          "transparent",
          "the dock never paints a background",
        );
        assert.equal(style.borderStyle, "none", "the dock draws no border");
        assert.equal(style.boxShadow, "none", "the dock casts no shadow");
      } finally {
        pill.destroy();
      }
    });

    it("the round button and double-click drive the host toggle", function () {
      const { host, pill } = mountedPill({ status: "running" });
      try {
        click(pill.root.querySelector(".flow-pill-toggle"));
        assert.deepEqual(host.commands, ["toggle"], "the round button toggles");
        assert.equal(
          pill.root.getAttribute("data-flow-pill-state"),
          "paused",
          "sync after the command reflects the host state",
        );
        pill.root.dispatchEvent(
          new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }),
        );
        assert.equal(
          host.commands.filter((c) => c === "toggle").length,
          2,
          "a paused pill resumes on double-click",
        );
      } finally {
        pill.destroy();
      }
    });

    it("double-click never resumes a running pill", function () {
      const { host, pill } = mountedPill({ status: "running" });
      try {
        pill.root.dispatchEvent(
          new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }),
        );
        assert.notInclude(host.commands, "toggle");
      } finally {
        pill.destroy();
      }
    });

    it("the slider writes speed through the host; the readout follows", function () {
      const { host, pill } = mountedPill({ status: "running", speed: 45 });
      try {
        const slider = pill.root.querySelector(
          ".flow-pill-speed",
        ) as HTMLInputElement;
        slider.value = "120";
        slider.dispatchEvent(new win.Event("input", { bubbles: true }));
        assert.include(host.commands, "speed:120");
        assert.match(
          pill.root.querySelector(".flow-pill-readout")?.textContent ?? "",
          /120 px\/s/,
        );
      } finally {
        pill.destroy();
      }
    });

    it("wheel on the slider fine-tunes ±1 and is consumed", function () {
      const { host, pill } = mountedPill({ status: "running", speed: 45 });
      try {
        const slider = pill.root.querySelector(".flow-pill-speed");
        const down = new win.WheelEvent("wheel", {
          deltaY: 100,
          bubbles: true,
          cancelable: true,
        });
        slider?.dispatchEvent(down);
        assert.isTrue(down.defaultPrevented, "the wheel must not scroll");
        assert.include(host.commands, "speed:46");
        const up = new win.WheelEvent("wheel", {
          deltaY: -100,
          bubbles: true,
          cancelable: true,
        });
        slider?.dispatchEvent(up);
        assert.include(host.commands, "speed:45");
      } finally {
        pill.destroy();
      }
    });

    it("preset chips set their speed; the active chip follows the host", function () {
      const { host, pill } = mountedPill({ status: "running", speed: 45 });
      try {
        click(pill.root.querySelector('[data-flow-pill-preset="80"]'));
        assert.include(host.commands, "speed:80");
        assert.equal(
          pill.root.querySelector(".flow-pill-preset[data-flow-active='true']")
            ?.textContent,
          "80",
        );
      } finally {
        pill.destroy();
      }
    });

    it("the direction button flips through the host", function () {
      const { host, pill } = mountedPill({ status: "running" });
      try {
        click(pill.root.querySelector(".flow-pill-direction"));
        assert.include(host.commands, "direction:up");
        assert.equal(
          pill.root
            .querySelector(".flow-pill-direction")
            ?.getAttribute("data-flow-direction"),
          "up",
        );
      } finally {
        pill.destroy();
      }
    });

    it("the close glyph asks the host to close", function () {
      const { host, pill } = mountedPill({ status: "running" });
      try {
        click(pill.root.querySelector(".flow-pill-close"));
        assert.include(host.commands, "close");
      } finally {
        pill.destroy();
      }
    });

    it("the − / + stepper aims ±1 px/s; the range's ends disable their step", function () {
      const { host, pill } = mountedPill({ status: "running", speed: 8 });
      try {
        const slower = pill.root.querySelector(
          '[data-flow-pill-action="slower"]',
        ) as HTMLButtonElement;
        const faster = pill.root.querySelector(
          '[data-flow-pill-action="faster"]',
        ) as HTMLButtonElement;
        assert.isFalse(slower.disabled);
        assert.isFalse(faster.disabled);
        click(faster);
        assert.include(host.commands, "speed:9");
        click(slower);
        assert.include(host.commands, "speed:8");
        assert.match(
          pill.root.querySelector(".flow-pill-readout")?.textContent ?? "",
          /8 px\/s/,
        );
        // 200 has no "faster", 1 has no "slower".
        host.setSpeed(200);
        pill.sync();
        assert.isTrue(faster.disabled);
        assert.isFalse(slower.disabled);
        host.setSpeed(1);
        pill.sync();
        assert.isTrue(slower.disabled);
        assert.isFalse(faster.disabled);
        // A disabled step issues nothing.
        click(slower);
        assert.notInclude(host.commands, "speed:0");
      } finally {
        pill.destroy();
      }
    });

    it("the stepper and the chips agree on the lit preset (4 / 8 / 12)", function () {
      const host = scriptedHost({ status: "running", speed: 4 });
      const mount = htmlEl(doc, "div");
      doc.documentElement!.appendChild(mount);
      const pill = createScrollPill({
        doc,
        host,
        presets: [4, 8, 12],
        resumeKey: "Ctrl+Alt+S",
        idleMs: 0,
      });
      mount.appendChild(pill.root);
      const lit = (): string | undefined =>
        pill.root
          .querySelector(".flow-pill-preset[data-flow-active='true']")
          ?.textContent?.trim();
      try {
        assert.equal(lit(), "4", "the Slow chip is lit at 4 px/s");
        assert.deepEqual(
          [...pill.root.querySelectorAll(".flow-pill-preset")].map((chip) =>
            chip.textContent?.trim(),
          ),
          ["4", "8", "12"],
        );
        // Four steps land on Steady and light its chip.
        for (let i = 0; i < 4; i += 1) {
          click(pill.root.querySelector('[data-flow-pill-action="faster"]'));
        }
        assert.equal(host.getSpeed(), 8);
        assert.equal(lit(), "8");
        // A speed between presets lights nothing; the readout still reads.
        host.setSpeed(6);
        pill.sync();
        assert.isUndefined(lit());
        assert.match(
          pill.root.querySelector(".flow-pill-readout")?.textContent ?? "",
          /6 px\/s/,
        );
      } finally {
        pill.destroy();
        mount.remove();
      }
    });

    it("collapse sinks the island behind the bottom edge and leaves the edge tab; expand raises it", async function () {
      const collapses: boolean[] = [];
      const host = scriptedHost({ status: "running" });
      const mount = htmlEl(doc, "div");
      doc.documentElement!.appendChild(mount);
      const pill = createScrollPill({
        doc,
        host,
        presets: [4, 8, 12],
        resumeKey: "Ctrl+Alt+S",
        idleMs: 0,
        onCollapseChange: (collapsed) => collapses.push(collapsed),
      });
      mount.appendChild(pill.root);
      try {
        assert.isFalse(pill.isCollapsed());
        assert.equal(
          pill.root.getAttribute("data-flow-pill-collapsed"),
          "false",
        );
        const body = pill.root.querySelector(".flow-pill-body") as HTMLElement;
        const edge = pill.root.querySelector(
          ".flow-pill-edge",
        ) as HTMLButtonElement;
        assert.equal(
          pill.root.querySelector("[role='toolbar']"),
          body,
          "the island is the toolbar",
        );
        assert.isFalse(body.hasAttribute("inert"));
        click(pill.root.querySelector('[data-flow-pill-action="collapse"]'));
        assert.isTrue(pill.isCollapsed());
        assert.equal(
          pill.root.getAttribute("data-flow-pill-collapsed"),
          "true",
        );
        assert.isTrue(
          body.hasAttribute("inert"),
          "the sunken island leaves the tab order",
        );
        assert.equal(body.getAttribute("aria-hidden"), "true");
        assert.deepEqual(collapses, [true], "the caller hears the change");
        assert.match(
          edge.getAttribute("aria-label") ?? "",
          /Show auto-scroll controls/,
        );
        // Collapsing never touches the run.
        assert.notInclude(host.commands, "toggle");
        // The edge's dot echoes the run: filled while running.
        assert.equal(edge.getAttribute("data-flow-edge-state"), "running");
        // One press on the edge raises the island.
        click(edge);
        assert.isFalse(pill.isCollapsed());
        assert.isFalse(body.hasAttribute("inert"));
        assert.isNull(body.getAttribute("aria-hidden"));
        assert.deepEqual(collapses, [true, false]);
        // Paused, the dot hollows out.
        host.setStatus("paused");
        pill.sync();
        assert.equal(edge.getAttribute("data-flow-edge-state"), "idle");
        // The click pair that just raised the island is not a resume…
        pill.root.dispatchEvent(
          new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }),
        );
        assert.notInclude(host.commands, "toggle");
        // …while a double-click on the raised island resumes a paused run.
        await sleep(380);
        pill.root.dispatchEvent(
          new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }),
        );
        assert.equal(host.commands.filter((c) => c === "toggle").length, 1);
      } finally {
        pill.destroy();
        mount.remove();
      }
    });

    it("a pill created collapsed starts sunk; an unavailable one never does", function () {
      const sunk = createScrollPill({
        doc,
        host: scriptedHost({ status: "running" }),
        presets: [4, 8, 12],
        idleMs: 0,
        collapsed: true,
      });
      try {
        assert.isTrue(sunk.isCollapsed());
        assert.isTrue(
          (
            sunk.root.querySelector(".flow-pill-body") as HTMLElement
          ).hasAttribute("inert"),
          "the island starts outside the tab order",
        );
      } finally {
        sunk.destroy();
      }
      // The notice of an unavailable reader must be read: it opens expanded.
      const notice = createScrollPill({
        doc,
        host: scriptedHost({ status: null }),
        presets: [4, 8, 12],
        idleMs: 0,
        unavailable: true,
        collapsed: true,
      });
      try {
        assert.isFalse(notice.isCollapsed());
        assert.isFalse(
          (
            notice.root.querySelector(".flow-pill-body") as HTMLElement
          ).hasAttribute("inert"),
        );
        assert.isTrue(
          (
            notice.root.querySelector(
              ".flow-pill-collapse",
            ) as HTMLButtonElement
          ).disabled,
          "nothing to collapse",
        );
      } finally {
        notice.destroy();
      }
    });

    it("a run the focus timer paused names the timer in its hint", function () {
      const scripted = scriptedHost({ status: "paused", speed: 12 });
      const host: ScrollPillHost = { ...scripted, pausedByTimer: () => true };
      const mount = htmlEl(doc, "div");
      doc.documentElement!.appendChild(mount);
      const pill = createScrollPill({
        doc,
        host,
        presets: [4, 8, 12],
        resumeKey: "Ctrl+Alt+S",
        idleMs: 0,
      });
      mount.appendChild(pill.root);
      try {
        assert.match(
          pill.root.querySelector(".flow-pill-hint")?.textContent ?? "",
          /Paused with the focus timer — Ctrl\+Alt\+S to resume/,
        );
      } finally {
        pill.destroy();
        mount.remove();
      }
    });

    it("the paused state shows the resume hint with the configured key", function () {
      const { pill } = mountedPill({ status: "paused", speed: 45 });
      try {
        assert.equal(pill.root.getAttribute("data-flow-pill-state"), "paused");
        assert.match(
          pill.root.querySelector(".flow-pill-hint")?.textContent ?? "",
          /Paused — Ctrl\+Alt\+S to resume/,
        );
      } finally {
        pill.destroy();
      }
    });

    it("the ended state shows the calm end note", function () {
      const { pill } = mountedPill({ status: "ended" });
      try {
        assert.match(
          pill.root.querySelector(".flow-pill-hint")?.textContent ?? "",
          /Reached the end/,
        );
        assert.include(
          pill.root.querySelector(".flow-pill-toggle")?.innerHTML ?? "",
          "flow-icon-play",
          "the ended pill offers a restart",
        );
      } finally {
        pill.destroy();
      }
    });

    it("the unavailable state carries §3.2's graceful notice", function () {
      const { host, pill } = mountedPill(
        { status: null },
        { unavailable: true },
      );
      try {
        assert.equal(
          pill.root.getAttribute("data-flow-pill-state"),
          "unavailable",
        );
        assert.match(
          pill.root.querySelector(".flow-pill-hint")?.textContent ?? "",
          /not available here/,
        );
        assert.notInclude(host.commands, "toggle");
        // The controls are hidden (CSS) — and inert (disabled).
        assert.isTrue(
          (pill.root.querySelector(".flow-pill-toggle") as HTMLButtonElement)
            .disabled,
        );
      } finally {
        pill.destroy();
      }
    });

    it("drag on the body lifts the pill vertically; controls never drag", function () {
      const { pill } = mountedPill({ status: "running" });
      try {
        const root = pill.root;
        root.dispatchEvent(
          new win.PointerEvent("pointerdown", {
            bubbles: true,
            clientY: 400,
          }),
        );
        win.dispatchEvent(
          new win.PointerEvent("pointermove", { clientY: 320 }),
        );
        win.dispatchEvent(new win.PointerEvent("pointerup"));
        assert.equal(pill.getLift(), 80, "dragging up lifts by 80 px");
        // A control press is not a drag: the press targets the round
        // button, whose pointerdown the body's drag handler ignores.
        (
          root.querySelector(".flow-pill-toggle") as HTMLButtonElement
        ).dispatchEvent(
          new win.PointerEvent("pointerdown", {
            bubbles: true,
            clientY: 400,
          }),
        );
        win.dispatchEvent(
          new win.PointerEvent("pointermove", { clientY: 100 }),
        );
        win.dispatchEvent(new win.PointerEvent("pointerup"));
        assert.equal(
          pill.getLift(),
          80,
          "pointer presses on controls do not move the pill",
        );
      } finally {
        pill.destroy();
      }
    });

    it("idles to the 60 % fade and wakes on interaction", async function () {
      const { pill } = mountedPill({ status: "running" }, { idleMs: 40 });
      try {
        await sleep(90);
        assert.equal(
          pill.root.getAttribute("data-flow-pill-idle"),
          "true",
          "the pill fades after the idle window",
        );
        pill.root.dispatchEvent(
          new win.PointerEvent("pointerover", { bubbles: true }),
        );
        assert.isNull(
          pill.root.getAttribute("data-flow-pill-idle"),
          "hover restores full opacity",
        );
      } finally {
        pill.destroy();
      }
    });

    it("destroy removes the root and is idempotent", function () {
      const { pill } = mountedPill({ status: "running" });
      const root = pill.root;
      pill.destroy();
      assert.isFalse(root.isConnected);
      pill.destroy();
    });
  });

  describe("the per-type speed pref (§2.1)", function () {
    // Saved values are captured in before (mocha/no-setup-in-describe).
    let savedSpeeds: string;
    let savedDefault: number;

    before(function () {
      savedSpeeds = String(getPref("scrollSpeeds"));
      savedDefault = Number(getPref("scrollDefaultSpeed"));
    });

    afterEach(function () {
      setPref("scrollSpeeds", savedSpeeds);
      setPref("scrollDefaultSpeed", savedDefault);
    });

    it("falls back to the default speed, clamped", function () {
      assert.equal(getScrollSpeedFor("pdf"), 8);
      setScrollSpeedFor("pdf", 9999);
      assert.equal(
        getScrollSpeedFor("pdf"),
        SCROLL_SPEED_LIMITS.max,
        "a stored speed clamps into the 1–200 range",
      );
      assert.equal(
        getScrollSpeedFor("epub"),
        8,
        "types without a memory use the default",
      );
    });
  });

  describe("the window manager (§2.1)", function () {
    interface ManagerHarness {
      ui: WindowScrollUI;
      service: ScrollerService;
      contexts: Map<string, ReaderScrollContext>;
      created: Array<{
        controller: ScrollController;
        frames: ReturnType<typeof manualFrames>;
        clock: ReturnType<typeof manualClock>;
      }>;
      rects: Map<string, ReaderRect>;
      mount: Element;
      cleanup(): void;
    }

    const RECT: ReaderRect = {
      left: 100,
      top: 50,
      width: 400,
      height: 300,
      bottom: 350,
    };

    /** A manager whose every seam is scripted. */
    function manager(
      options: { syncMs?: number; readerType?: string } = {},
    ): ManagerHarness {
      const created: ManagerHarness["created"] = [];
      const contexts = new Map<string, ReaderScrollContext>();
      const rects = new Map<string, ReaderRect>();
      const service = new ScrollerService({
        resolveContext: (tabID) => contexts.get(tabID) ?? null,
        onEnded: () => {},
        createController: (init: ScrollControllerOptions) => {
          const frames = manualFrames();
          const clock = manualClock();
          const controller = new ScrollController({
            ...init,
            schedule: frames.schedule,
            cancel: frames.cancel,
            now: clock.now,
          });
          created.push({ controller, frames, clock });
          return controller;
        },
      });
      const mount = htmlEl(doc, "div", { class: "flow-test-pill-host" });
      doc.documentElement!.appendChild(mount);
      const ui = createWindowScrollUI({
        win,
        service,
        resolveActiveTabID: () => [...rects.keys()][0] ?? null,
        resolveReaderRect: (_w, tabID) => rects.get(tabID) ?? null,
        resolveReaderType: () => options.readerType ?? "pdf",
        syncMs: options.syncMs ?? 20,
      });
      const cleanup = (): void => {
        ui.destroy();
        service.disposeAll();
        mount.remove();
        for (const pill of doc.querySelectorAll(".flow-pill")) {
          (pill as HTMLElement).remove();
        }
      };
      return { ui, service, contexts, created, rects, mount, cleanup };
    }

    /** A scratch scrolling container mounted in the main window. */
    function scrollContainer(): { container: Element; remove(): void } {
      const host = htmlEl(doc, "div", { class: "flow-test-scroll-host" });
      const container = htmlEl(doc, "div");
      const child = htmlEl(doc, "div");
      container.setAttribute(
        "style",
        "width: 120px; height: 60px; overflow: auto;",
      );
      child.setAttribute("style", "width: 100px; height: 600px;");
      container.append(child);
      host.append(container);
      doc.documentElement!.appendChild(host);
      return { container, remove: () => host.remove() };
    }

    function keydown(key: string, extra: Record<string, unknown> = {}): void {
      win.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...extra,
        }),
      );
    }

    it("toggle mounts the pill over the reader and starts the run", function () {
      const h = manager();
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        assert.isTrue(h.ui.toggleActive());
        assert.equal(h.ui.activePillTab(), "tab-a");
        assert.equal(h.service.getStatus("tab-a"), "running");
        const pill = doc.querySelector(".flow-pill") as HTMLElement | null;
        assert.isDefined(pill, "the pill is mounted in the window");
        assert.equal(pill?.getAttribute("data-flow-pill-state"), "running");
        // §2.3: the dock is the reader's on-screen rect (it clips the
        // island as it sinks behind the bottom edge); the island floats
        // bottom-center inside it.
        assert.equal(pill?.style.left, `${RECT.left}px`);
        assert.equal(pill?.style.top, `${RECT.top}px`);
        assert.equal(pill?.style.width, `${RECT.width}px`);
        assert.equal(pill?.style.height, `${RECT.height}px`);
        assert.isNotNull(pill?.querySelector(".flow-pill-body"), "the island");
        assert.isNotNull(
          pill?.querySelector(".flow-pill-edge"),
          "the edge tab",
        );
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("toggle pauses and resumes an open pill", function () {
      const h = manager();
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        h.ui.toggleActive();
        h.ui.toggleActive();
        assert.equal(h.service.getStatus("tab-a"), "paused");
        assert.equal(
          doc.querySelector(".flow-pill")?.getAttribute("data-flow-pill-state"),
          "paused",
        );
        h.ui.toggleActive();
        assert.equal(h.service.getStatus("tab-a"), "running");
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("no reader selected — the toggle stays quiet", function () {
      const h = manager();
      try {
        assert.isFalse(h.ui.toggleActive());
        assert.isNull(doc.querySelector(".flow-pill"));
        assert.isEmpty(h.created);
      } finally {
        h.cleanup();
      }
    });

    it("a reader without a scroll container mounts the unavailable pill", function () {
      const h = manager();
      h.rects.set("tab-b", RECT); // a reader rect but no scroll context
      try {
        assert.isTrue(h.ui.toggleActive());
        assert.equal(
          doc.querySelector(".flow-pill")?.getAttribute("data-flow-pill-state"),
          "unavailable",
        );
        assert.isEmpty(h.created, "no controller is created");
        // Closing it unmounts.
        (
          doc.querySelector(".flow-pill .flow-pill-close") as HTMLButtonElement
        )?.click();
        assert.isNull(doc.querySelector(".flow-pill"));
      } finally {
        h.cleanup();
      }
    });

    it("the slider persists the speed per reader type and seeds restarts", function () {
      const savedSpeeds = getPref("scrollSpeeds");
      try {
        setScrollSpeedFor("pdf", 60);
        const h = manager();
        const scroller = scrollContainer();
        h.contexts.set("tab-a", {
          container: scroller.container,
          frame: win,
        });
        h.rects.set("tab-a", RECT);
        try {
          h.ui.toggleActive();
          assert.equal(
            h.created[0].controller.getSpeed(),
            60,
            "the run starts at the remembered per-type speed",
          );
          const slider = doc.querySelector(
            ".flow-pill .flow-pill-speed",
          ) as HTMLInputElement;
          slider.value = "90";
          slider.dispatchEvent(new win.Event("input", { bubbles: true }));
          assert.equal(getScrollSpeedFor("pdf"), 90);
          h.ui.toggleActive(); // pause
          // Close via the pill, then reopen — the restart inherits 90.
          (
            doc.querySelector(
              ".flow-pill .flow-pill-close",
            ) as HTMLButtonElement
          ).click();
          assert.isNull(doc.querySelector(".flow-pill"));
          h.ui.toggleActive();
          assert.equal(h.created[1].controller.getSpeed(), 90);
        } finally {
          h.cleanup();
          scroller.remove();
        }
      } finally {
        setPref("scrollSpeeds", savedSpeeds);
      }
    });

    it("the collapsed state is remembered across runs through the pref", function () {
      const saved = getPref("scrollPillCollapsed");
      try {
        setPref("scrollPillCollapsed", false);
        const h = manager();
        const scroller = scrollContainer();
        h.contexts.set("tab-a", { container: scroller.container, frame: win });
        h.rects.set("tab-a", RECT);
        try {
          h.ui.toggleActive();
          assert.equal(
            doc
              .querySelector(".flow-pill")
              ?.getAttribute("data-flow-pill-collapsed"),
            "false",
          );
          (
            doc.querySelector(
              '.flow-pill [data-flow-pill-action="collapse"]',
            ) as HTMLButtonElement
          ).click();
          assert.isTrue(getPref("scrollPillCollapsed"), "the choice persists");
          assert.equal(
            h.service.getStatus("tab-a"),
            "running",
            "collapsing leaves the run alone",
          );
          // Close, open again: the island opens the way it was left.
          (
            doc.querySelector(
              ".flow-pill .flow-pill-close",
            ) as HTMLButtonElement
          ).click();
          h.ui.toggleActive();
          assert.equal(
            doc
              .querySelector(".flow-pill")
              ?.getAttribute("data-flow-pill-collapsed"),
            "true",
            "the next run opens sunk",
          );
          (doc.querySelector(".flow-pill-edge") as HTMLButtonElement).click();
          assert.isFalse(
            getPref("scrollPillCollapsed"),
            "expanding persists too",
          );
        } finally {
          h.cleanup();
          scroller.remove();
        }
      } finally {
        setPref("scrollPillCollapsed", saved);
      }
    });

    it("pauseAllRuns pauses the run and names the timer; a manual toggle clears the note", function () {
      const h = manager();
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      const hint = (): string =>
        doc.querySelector(".flow-pill-hint")?.textContent ?? "";
      try {
        h.ui.toggleActive();
        assert.equal(h.service.getStatus("tab-a"), "running");
        h.ui.pauseAllRuns(); // the focus interval ended (FR-11)
        assert.equal(h.service.getStatus("tab-a"), "paused");
        assert.match(
          hint(),
          /Paused with the focus timer — Ctrl\+Alt\+S to resume/,
        );
        // Resuming by hand clears the note; a manual pause reads plain.
        h.ui.toggleActive();
        assert.equal(h.service.getStatus("tab-a"), "running");
        h.ui.toggleActive();
        assert.equal(h.service.getStatus("tab-a"), "paused");
        assert.equal(hint(), "Paused — Ctrl+Alt+S to resume");
        // Without a pill it is a quiet no-op.
        h.ui.destroy();
        h.ui.pauseAllRuns();
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("Alt+↑/↓ steps the speed ±5; Alt+←/→ flips direction", function () {
      const h = manager();
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        h.ui.toggleActive();
        const controller = h.created[0].controller;
        assert.equal(controller.getSpeed(), 8);
        keydown("ArrowUp", { altKey: true });
        assert.equal(controller.getSpeed(), 13);
        keydown("ArrowDown", { altKey: true });
        assert.equal(controller.getSpeed(), 8);
        keydown("ArrowLeft", { altKey: true });
        assert.equal(controller.getDirection(), "up");
        keydown("ArrowRight", { altKey: true });
        assert.equal(controller.getDirection(), "down");
        // Without Alt the keys are not ours.
        keydown("ArrowUp");
        assert.equal(controller.getSpeed(), 8);
        // With Ctrl they are not ours either.
        keydown("ArrowUp", { altKey: true, ctrlKey: true });
        assert.equal(controller.getSpeed(), 8);
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("Alt+arrows are inert without a pill", function () {
      const h = manager();
      try {
        keydown("ArrowUp", { altKey: true });
        assert.isNull(doc.querySelector(".flow-pill"));
      } finally {
        h.cleanup();
      }
    });

    it("the completed run renders the end state; a closed reader unmounts", async function () {
      const h = manager({ syncMs: 20 });
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        h.ui.toggleActive();
        const { controller, frames, clock } = h.created[0];
        controller.setSpeed(SCROLL_SPEED_LIMITS.max);
        for (
          let i = 0;
          i < 100 && h.service.getStatus("tab-a") === "running";
          i += 1
        ) {
          clock.advance(100);
          frames.flush(1);
        }
        assert.isNull(
          h.service.getController("tab-a"),
          "the service dropped the completed controller",
        );
        await sleep(60); // a sync tick passes
        let pill = doc.querySelector(".flow-pill");
        assert.equal(
          pill?.getAttribute("data-flow-pill-state"),
          "ended",
          "the pill keeps rendering the end state while the reader lives",
        );
        // The reader closes — the next sync unmounts the pill.
        h.rects.delete("tab-a");
        await sleep(60);
        pill = doc.querySelector(".flow-pill");
        assert.isNull(pill, "a closed reader unmounts the pill");
        assert.isNull(h.ui.activePillTab());
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });

    it("close stops the run and unmounts; destroy is idempotent", function () {
      const h = manager();
      const scroller = scrollContainer();
      h.contexts.set("tab-a", { container: scroller.container, frame: win });
      h.rects.set("tab-a", RECT);
      try {
        h.ui.toggleActive();
        (
          doc.querySelector(".flow-pill .flow-pill-close") as HTMLButtonElement
        ).click();
        assert.isNull(doc.querySelector(".flow-pill"));
        assert.isNull(h.service.getStatus("tab-a"));
        h.ui.destroy();
        h.ui.destroy();
        assert.isNull(h.ui.activePillTab());
      } finally {
        h.cleanup();
        scroller.remove();
      }
    });
  });

  it("exposes the scroll UI through the api surface", function () {
    const flow = (
      Zotero as unknown as Record<
        string,
        { api?: { scroller?: { toggle?: unknown } } }
      >
    )[config.addonInstance];
    assert.isDefined(flow?.api?.scroller);
    assert.isFunction(flow?.api?.scroller?.toggle);
  });
});

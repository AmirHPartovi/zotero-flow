import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import { resolveActiveReaderTabID } from "../src/scroller/pill-manager";
import { dashOffset, formatCountdown, ringGeometry } from "../src/ui/dom";
import { createFocusHud, HUD_RING_SIZE } from "../src/ui/hud";
import {
  createWindowZenUI,
  ZEN_ATTRIBUTE,
  zenHost,
  type ZenHint,
  type ZenUIOptions,
} from "../src/ui/zen";
import {
  findKeyConflict,
  SHORTCUT_KEYSET_ID,
} from "../src/ui/shortcut-helpers";
import {
  buildPdf,
  closeReaderTab,
  LIVE_TEST_DIR,
  liveZotero,
  sleep,
  waitFor,
  type LiveReader,
  type LiveZotero,
} from "./live-reader-helpers";

/**
 * FR-14 acceptance suite (#23): the focus HUD, zen mode's window UI and
 * the production wiring, verified against a real reader.
 *
 * The HUD and the scripted zen UI run on scratch DOM inside the real
 * main window, driven by isolated ManualClock engines (the production
 * timer stays untouched); the chrome they press and dim is the real
 * Zotero one. The live pass opens a real PDF the way the scroller
 * suites do and pins what only a real reader can prove: the dimming
 * rule matches Zotero's own chrome rows, the HUD docks to the reading
 * area (below the reader's toolbar, which stays readable), Escape from
 * pdf.js's own document leaves zen, and the shortcut key and the
 * popover's chip act on the window.
 */

const MIN = 60_000;
const RING_STROKE = 4;

function createEngine(
  clock: ManualClock,
  raw: Partial<typeof DEFAULT_TIMER_CONFIG> = {},
): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, ...raw },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

/** A scripted reader: which tab is active, and its reading area's rect. */
function scriptedReader() {
  const state = {
    active: null as string | null,
    rect: null as {
      left: number;
      top: number;
      width: number;
      height: number;
      bottom: number;
    } | null,
  };
  const options = (win: _ZoteroTypes.MainWindow, timer: PomodoroTimer) =>
    ({
      win,
      timer,
      resolveActiveTabID: () => state.active,
      resolveViewRect: () => state.rect,
      resolveViewWindow: () => null,
      retryMs: 400,
      syncMs: 40,
    }) as const;
  return { state, options };
}

const RECT = {
  left: 0,
  top: 114,
  width: 1000,
  height: 486,
  bottom: 600,
};

function keydown(win: Window, target: Element, key: string): KeyboardEvent {
  const event = new win.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function mousedown(win: Window, target: Element): MouseEvent {
  const event = new win.MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

describe("zen mode & the focus HUD (FR-14 / #23)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  /**
   * The production zen host — the plugin's own instance, reached the
   * way the scroller suites reach `api.scroller`. Each test bundle
   * carries its own copy of the source modules, so the `zenHost`
   * imported above has registered no window; the live assertions need
   * the one the running plugin registered.
   */
  const host = (): typeof zenHost =>
    (Zotero as unknown as { Flow: { api: { zen: typeof zenHost } } }).Flow.api
      .zen;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
  });

  afterEach(function () {
    // A failed assertion must never leave the window dimmed.
    doc.documentElement!.removeAttribute(ZEN_ATTRIBUTE);
    doc
      .querySelectorAll<HTMLElement>(".flow-hud-dock")
      .forEach((el: HTMLElement) => el.remove());
  });

  // ------------------------------------------------------------------
  // The HUD on scratch DOM
  // ------------------------------------------------------------------

  describe("the focus HUD (§6)", function () {
    let clock: ManualClock;
    let timer: PomodoroTimer;
    let host: HTMLElement;

    beforeEach(function () {
      clock = new ManualClock();
      timer = createEngine(clock);
      host = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      ) as HTMLElement;
      doc.documentElement!.appendChild(host);
    });

    afterEach(function () {
      timer.dispose();
      host.remove();
    });

    it("renders the idle surface: the focus preview, the phase in words, the dots and the exits", function () {
      const hud = createFocusHud({ doc, timer });
      host.append(hud.root);
      assert.equal(
        hud.root.querySelector(".flow-hud-time")?.textContent,
        formatCountdown(25 * MIN),
        "idle shows the focus preview",
      );
      assert.equal(
        hud.root.querySelector(".flow-hud-caption")?.textContent,
        "Ready to focus",
        "the caption names the state in words",
      );
      assert.equal(
        hud.root.querySelector(".flow-hud-ring")?.getAttribute("aria-label"),
        "Start focus",
        "the ring is the start button while idle",
      );
      assert.equal(
        hud.root.querySelectorAll(".flow-hud-dots .flow-dot").length,
        4,
        "one dot per focus session in the cycle",
      );
      assert.equal(
        hud.root.querySelector(".flow-hud-exit")?.getAttribute("aria-label"),
        "Exit zen mode",
      );
      assert.equal(hud.root.getAttribute("data-flow-state"), "idle");
      assert.isFalse(hud.root.hasAttribute("data-flow-paused"));
      const progress = hud.root.querySelector(".flow-hud-ring-progress");
      const { circumference } = ringGeometry(HUD_RING_SIZE, RING_STROKE);
      assert.equal(
        progress?.getAttribute("stroke-dashoffset"),
        String(circumference),
        "the ring is empty while idle",
      );
      hud.destroy();
    });

    it("is the one control: the ring starts, pauses and resumes, and every engine event re-renders it", function () {
      const hud = createFocusHud({ doc, timer });
      host.append(hud.root);
      const ring = hud.root.querySelector(
        ".flow-hud-ring",
      ) as HTMLButtonElement;
      ring.click();
      assert.equal(timer.getSnapshot().status, "running");
      assert.equal(hud.root.getAttribute("data-flow-state"), "focus");
      assert.equal(ring.getAttribute("aria-label"), "Pause");
      assert.equal(
        hud.root.querySelector(".flow-hud-caption")?.textContent,
        "Focus",
      );

      clock.advance(5_000);
      assert.equal(
        hud.root.querySelector(".flow-hud-time")?.textContent,
        formatCountdown(25 * MIN - 5_000),
        "the 1 Hz tick keeps the HUD accurate",
      );
      const progress = hud.root.querySelector(".flow-hud-ring-progress");
      const { circumference } = ringGeometry(HUD_RING_SIZE, RING_STROKE);
      assert.equal(
        progress?.getAttribute("stroke-dashoffset"),
        String(dashOffset(circumference, 5_000 / (25 * MIN))),
        "the ring fills with the interval",
      );
      assert.equal(
        hud.root.querySelector(
          ".flow-hud-dots .flow-dot[data-flow-dot='current']",
        ) !== null,
        true,
        "the current session's dot is marked",
      );

      ring.click();
      assert.equal(timer.getSnapshot().status, "paused");
      assert.equal(hud.root.getAttribute("data-flow-paused"), "true");
      assert.equal(ring.getAttribute("aria-label"), "Resume");
      assert.equal(
        hud.root.querySelector(".flow-hud-caption")?.textContent,
        "Focus · paused",
        "the pause is named, never carried by opacity alone",
      );

      ring.click();
      assert.equal(timer.getSnapshot().status, "running");
      assert.isFalse(hud.root.hasAttribute("data-flow-paused"));
      assert.equal(
        hud.root.querySelector(".flow-hud-caption")?.textContent,
        "Focus",
      );
      hud.destroy();
    });

    it("follows the engine through the break accents and the cycle dots", function () {
      const hud = createFocusHud({ doc, timer });
      host.append(hud.root);
      timer.startPhase("focus");
      clock.advance(25 * MIN);
      assert.equal(timer.getSnapshot().phase, "shortBreak");
      assert.equal(hud.root.getAttribute("data-flow-state"), "shortBreak");
      assert.equal(
        hud.root.querySelector(".flow-hud-caption")?.textContent,
        "Short break",
      );
      assert.equal(
        hud.root.querySelectorAll(
          ".flow-hud-dots .flow-dot[data-flow-dot='filled']",
        ).length,
        1,
        "the completed focus session fills its dot",
      );
      assert.equal(
        hud.root.getAttribute("aria-label"),
        "On a break — 05:00 remaining",
        "the group's label reads the whole surface",
      );
      hud.destroy();
    });

    it("hands its × to the host and stops listening once destroyed", function () {
      let exits = 0;
      const hud = createFocusHud({ doc, timer, onExit: () => (exits += 1) });
      host.append(hud.root);
      (hud.root.querySelector(".flow-hud-exit") as HTMLButtonElement).click();
      (hud.root.querySelector(".flow-hud-exit") as HTMLButtonElement).click();
      assert.equal(exits, 2);
      hud.destroy();
      assert.isFalse(hud.root.isConnected, "the card leaves the DOM");
      // The engine no longer reaches the HUD: a tick after destroy is
      // not an error and changes nothing.
      timer.startPhase("focus");
      clock.advance(1000);
      assert.equal(
        hud.root.querySelector(".flow-hud-time")?.textContent,
        formatCountdown(25 * MIN),
      );
    });
  });

  // ------------------------------------------------------------------
  // Zen mode with scripted seams
  // ------------------------------------------------------------------

  describe("zen mode — the window UI", function () {
    let clock: ManualClock;
    let timer: PomodoroTimer;
    const hints: ZenHint[] = [];

    beforeEach(function () {
      clock = new ManualClock();
      timer = createEngine(clock);
      hints.length = 0;
    });

    afterEach(function () {
      timer.dispose();
    });

    function create(
      scripted: ReturnType<typeof scriptedReader>,
      overrides: Partial<ZenUIOptions> = {},
    ): ReturnType<typeof createWindowZenUI> {
      return createWindowZenUI({
        win,
        timer,
        resolveActiveTabID: () => scripted.state.active,
        resolveViewRect: () => scripted.state.rect,
        resolveViewWindow: () => null,
        retryMs: 400,
        syncMs: 40,
        hint: (hint) => hints.push(hint),
        ...overrides,
      });
    }

    it("needs a reader: without one the toggle says so and dims nothing", function () {
      const ui = create(scriptedReader(), {
        resolveActiveTabID: () => null,
        resolveViewRect: () => RECT,
      });
      try {
        assert.isFalse(ui.enter());
        assert.isFalse(ui.isActive());
        assert.deepEqual(hints, ["no-reader"]);
        assert.isFalse(doc.documentElement!.hasAttribute(ZEN_ATTRIBUTE));
        assert.isNull(ui.hudRoot());
        assert.isFalse(ui.exit(), "exiting an off mode is a no-op");
      } finally {
        ui.destroy();
      }
    });

    it("dims the chrome, docks the HUD over the reading area, and restores everything on exit", function () {
      const scripted = scriptedReader();
      scripted.state.active = "reader-1";
      scripted.state.rect = RECT;
      const events: string[] = [];
      const ui = createWindowZenUI({
        win,
        timer,
        resolveActiveTabID: () => scripted.state.active,
        resolveViewRect: () => scripted.state.rect,
        resolveViewWindow: () => null,
        retryMs: 400,
        syncMs: 40,
        onEntered: () => events.push("entered"),
        onExited: () => events.push("exited"),
      });
      try {
        assert.isTrue(ui.enter());
        assert.isTrue(ui.isActive());
        assert.equal(
          doc.documentElement!.getAttribute(ZEN_ATTRIBUTE),
          "true",
          "the one attribute carries the state",
        );
        assert.equal(ui.activeTab(), "reader-1");
        assert.isNotNull(ui.hudRoot(), "the HUD is mounted");
        const dock = doc.querySelector(".flow-hud-dock") as HTMLElement;
        assert.equal(dock.style.left, `${RECT.left}px`);
        assert.equal(dock.style.top, `${RECT.top}px`);
        assert.equal(dock.style.width, `${RECT.width}px`);
        assert.equal(dock.style.height, `${RECT.height}px`);
        assert.isTrue(dock.contains(ui.hudRoot()!));
        assert.deepEqual(events, ["entered"]);
        assert.isTrue(ui.enter(), "entering again is a no-op that reports on");
        assert.deepEqual(events, ["entered"], "…without re-announcing");

        assert.isTrue(ui.exit());
        assert.isFalse(ui.isActive());
        assert.isFalse(doc.documentElement!.hasAttribute(ZEN_ATTRIBUTE));
        assert.isNull(doc.querySelector(".flow-hud-dock"), "the HUD leaves");
        assert.isNull(ui.hudRoot());
        assert.isNull(ui.activeTab());
        assert.deepEqual(events, ["entered", "exited"]);
      } finally {
        ui.destroy();
      }
    });

    it("toggles, and Escape leaves — unless something closer to the user already handled it", async function () {
      const scripted = scriptedReader();
      scripted.state.active = "reader-1";
      scripted.state.rect = RECT;
      const ui = create(scripted);
      try {
        assert.isTrue(ui.toggle());
        assert.isTrue(ui.isActive());
        keydown(win, doc.documentElement!, "a");
        assert.isTrue(ui.isActive(), "other keys are not exits");
        // A consumed Escape stays theirs: pdf.js closes its find bar
        // and stops the event; the popover's and the tag editor's
        // Escapes prevent the default the same way.
        const swallow = (event: Event): void => {
          event.preventDefault();
        };
        doc.addEventListener("keydown", swallow);
        keydown(win, doc.documentElement!, "Escape");
        doc.removeEventListener("keydown", swallow);
        assert.isTrue(ui.isActive(), "a handled Escape leaves zen on");
        // The reader's own document: an unhandled Escape from inside
        // the view reaches the window's listener (retargeted).
        keydown(win, doc.documentElement!, "Escape");
        assert.isFalse(ui.isActive(), "Escape leaves zen");
        assert.isTrue(ui.toggle(), "toggle turns it back on");
        assert.isFalse(ui.toggle(), "…and off again");
      } finally {
        ui.destroy();
      }
    });

    it("leaves on a press anywhere in the dimmed chrome, and only there", function () {
      const scripted = scriptedReader();
      scripted.state.active = "reader-1";
      scripted.state.rect = RECT;
      const ui = create(scripted);
      try {
        assert.isTrue(ui.enter());
        // The HUD is not chrome.
        mousedown(win, ui.hudRoot()!.querySelector(".flow-hud-time")!);
        assert.isTrue(ui.isActive(), "a press on the HUD stays in zen");
        // The content area is not chrome either (the reader lives there).
        mousedown(win, doc.getElementById("appcontent")!);
        assert.isTrue(ui.isActive(), "a press in the content stays in zen");
        // The tab strip is.
        mousedown(win, doc.getElementById("zotero-title-bar")!);
        assert.isFalse(ui.isActive(), "a press on the tab strip leaves zen");

        assert.isTrue(ui.enter());
        mousedown(win, doc.getElementById("titlebar")!);
        assert.isFalse(ui.isActive(), "a press on the menubar row leaves zen");
      } finally {
        ui.destroy();
      }
    });

    it("follows the tab events: another reader moves the HUD, a non-reader tab or a closed reader leaves zen", function () {
      const scripted = scriptedReader();
      scripted.state.active = "reader-1";
      scripted.state.rect = RECT;
      const ui = create(scripted);
      try {
        assert.isTrue(ui.enter());
        // Another reader selected: the HUD moves.
        scripted.state.active = "reader-2";
        scripted.state.rect = { ...RECT, top: 120 };
        ui.handleTabEvent("select", ["reader-2"]);
        assert.isTrue(ui.isActive());
        assert.equal(ui.activeTab(), "reader-2");
        assert.equal(
          (doc.querySelector(".flow-hud-dock") as HTMLElement).style.top,
          "120px",
        );
        // A re-select of the same reader is a no-op.
        ui.handleTabEvent("select", ["reader-2"]);
        assert.equal(ui.activeTab(), "reader-2");
        // The library selected: nothing left to read.
        scripted.state.active = null;
        ui.handleTabEvent("select", ["library"]);
        assert.isFalse(ui.isActive(), "a non-reader tab leaves zen");
        assert.isFalse(doc.documentElement!.hasAttribute(ZEN_ATTRIBUTE));
        // Later events are inert once zen is off.
        ui.handleTabEvent("close", ["reader-2"]);
        assert.isFalse(ui.isActive());

        // The reader closed onto another reader: the HUD moves on.
        scripted.state.active = "reader-2";
        scripted.state.rect = RECT;
        assert.isTrue(ui.enter());
        scripted.state.active = "reader-3";
        ui.handleTabEvent("close", ["reader-2"]);
        assert.isTrue(ui.isActive());
        assert.equal(ui.activeTab(), "reader-3");
        // The reader closed onto the library: zen leaves.
        scripted.state.active = null;
        ui.handleTabEvent("close", ["reader-3"]);
        assert.isFalse(ui.isActive());
      } finally {
        ui.destroy();
      }
    });

    it("waits, bounded, for a reader still mounting its view — then stops polling", async function () {
      const scripted = scriptedReader();
      scripted.state.active = "reader-1";
      scripted.state.rect = null; // the view is not laid out yet
      const ui = create(scripted);
      try {
        assert.isTrue(ui.enter(), "zen dims the chrome right away");
        assert.isTrue(doc.documentElement!.hasAttribute(ZEN_ATTRIBUTE));
        assert.isNull(ui.hudRoot(), "…and the HUD waits for the view");
        // The view appears within the budget: the HUD mounts itself.
        await sleep(120);
        scripted.state.rect = RECT;
        await waitFor(
          () => ui.hudRoot(),
          "the HUD to mount once the view rect resolves",
        );
        assert.equal(ui.activeTab(), "reader-1");
        ui.exit();

        // Past the budget the wait polls nothing: a late view mounts
        // only on the next event (a `load` tab event, a resize).
        scripted.state.rect = null;
        assert.isTrue(ui.enter());
        await sleep(600);
        scripted.state.rect = RECT;
        await sleep(120);
        assert.isNull(ui.hudRoot(), "no polling past the budget");
        ui.handleTabEvent("load", ["reader-1"]);
        assert.isNotNull(ui.hudRoot(), "the load event mounts it");
      } finally {
        ui.destroy();
      }
    });

    it("re-docks on the window's resize", function () {
      const scripted = scriptedReader();
      scripted.state.active = "reader-1";
      scripted.state.rect = RECT;
      const ui = create(scripted);
      try {
        assert.isTrue(ui.enter());
        scripted.state.rect = { ...RECT, width: 800, height: 400 };
        win.dispatchEvent(new win.Event("resize"));
        const dock = doc.querySelector(".flow-hud-dock") as HTMLElement;
        assert.equal(dock.style.width, "800px");
        assert.equal(dock.style.height, "400px");
      } finally {
        ui.destroy();
      }
    });

    it("destroy leaves nothing behind: no attribute, no HUD, no listener", function () {
      const scripted = scriptedReader();
      scripted.state.active = "reader-1";
      scripted.state.rect = RECT;
      const ui = create(scripted);
      assert.isTrue(ui.enter());
      ui.destroy();
      assert.isFalse(ui.isActive());
      assert.isFalse(doc.documentElement!.hasAttribute(ZEN_ATTRIBUTE));
      assert.isNull(doc.querySelector(".flow-hud-dock"));
      // Listeners gone: a later Escape or chrome press is inert, and a
      // destroyed UI never enters again.
      keydown(win, doc.documentElement!, "Escape");
      mousedown(win, doc.getElementById("zotero-title-bar")!);
      assert.isFalse(ui.enter());
      ui.destroy(); // idempotent
    });
  });

  // ------------------------------------------------------------------
  // Production wiring
  // ------------------------------------------------------------------

  describe("zen mode — the production wiring", function () {
    afterEach(function () {
      host().exit(win);
    });

    it("is exposed as Zotero.Flow.api.zen and registered in the window", function () {
      const api = host();
      assert.isDefined(api);
      for (const name of ["toggle", "enter", "exit", "isActive"] as const) {
        assert.isFunction(api[name], `api.zen.${name}`);
      }
      assert.isFalse(host().isActive(win), "zen is off at rest");
      assert.isFalse(doc.documentElement!.hasAttribute(ZEN_ATTRIBUTE));
    });

    it("does nothing but say so when the library tab is selected", function () {
      const tabs = (
        win as Window & {
          Zotero_Tabs?: {
            select(id: string): void;
            _tabs?: Array<{ id: string; type: string }>;
            selectedID?: string;
          };
        }
      ).Zotero_Tabs;
      const previous = tabs?.selectedID;
      const libraryID =
        tabs?._tabs?.find((tab) => tab.type === "library")?.id ?? "library";
      tabs?.select(libraryID);
      try {
        assert.isNull(resolveActiveReaderTabID(win));
        assert.isFalse(host().enter(win));
        assert.isFalse(host().toggle(win));
        assert.isFalse(host().isActive(win));
        assert.isFalse(doc.documentElement!.hasAttribute(ZEN_ATTRIBUTE));
      } finally {
        if (previous) {
          tabs?.select(previous);
        }
      }
    });

    it("registers the zen shortcut key at its documented default, free of Zotero conflicts", function () {
      const key = doc.getElementById(`${SHORTCUT_KEYSET_ID}-shortcutZen`);
      assert.isDefined(key, "the zen key rides the production keyset");
      assert.equal(key!.getAttribute("modifiers"), "accel alt");
      assert.equal(key!.getAttribute("key"), "Z");
      assert.isNull(
        findKeyConflict(
          doc,
          { modifiers: "accel alt", key: "Z" },
          {
            skipKeysetIds: [SHORTCUT_KEYSET_ID],
          },
        ),
        "Ctrl/⌘+Alt+Z collides with a Zotero key",
      );
    });

    it("keeps the popover's chip honest: unpressed at rest, and inert without a reader", function () {
      const tabs = (
        win as Window & {
          Zotero_Tabs?: {
            select(id: string): void;
            _tabs?: Array<{ id: string; type: string }>;
            selectedID?: string;
          };
        }
      ).Zotero_Tabs;
      const previous = tabs?.selectedID;
      const libraryID =
        tabs?._tabs?.find((tab) => tab.type === "library")?.id ?? "library";
      tabs?.select(libraryID);
      const chip = doc.getElementById(
        `${config.addonRef}-toolbar-button`,
      ) as HTMLElement;
      try {
        chip.click();
        const panel = doc.querySelector(".flow-popover") as HTMLElement | null;
        assert.isNotNull(panel, "the chip opens the popover");
        const toggle = panel!.querySelector(
          '[data-flow-action="zen-toggle"]',
        ) as HTMLButtonElement | null;
        assert.isNotNull(toggle, "the footer carries the zen chip");
        assert.equal(toggle!.getAttribute("aria-pressed"), "false");
        assert.include(
          toggle!.title,
          `${Zotero.isMac ? "Cmd" : "Ctrl"}+Alt+Z`,
          "the hint names the way out",
        );
        assert.isFalse(
          host().isActive(win),
          "the library tab is selected — zen is off",
        );
        toggle!.click();
        assert.isFalse(host().isActive(win));
        assert.isNotNull(
          doc.querySelector(".flow-popover"),
          "a toggle that could not act keeps the popover open",
        );
      } finally {
        host().exit(win);
        chip.click();
        if (previous && previous !== libraryID) {
          tabs?.select(previous);
        }
      }
    });
  });

  // ------------------------------------------------------------------
  // The live pass — a real PDF in Zotero's reader
  // ------------------------------------------------------------------

  describe("zen mode — live reader (FR-14 / #23)", function () {
    this.timeout(90_000);
    let live: LiveZotero;
    let item: { id: number; eraseTx(): Promise<void> } | null = null;
    let reader: LiveReader | null = null;
    let readerWin: _ZoteroTypes.MainWindow | null = null;
    let tabID: string | null = null;

    /** The pdf.js view document the reader nests under #primary-view. */
    const viewDoc = (): Document | null =>
      (
        reader?._iframeWindow?.document.querySelector(
          "#primary-view iframe",
        ) as HTMLIFrameElement | null
      )?.contentDocument ?? null;

    /** The reading area's rect in window coordinates, computed independently. */
    function expectedViewRect(): { top: number; height: number } {
      const frame = reader!._iframe!.getBoundingClientRect();
      const view = reader!
        ._iframeWindow!.document.querySelector("#primary-view")!
        .getBoundingClientRect();
      return {
        top: Math.round(frame.top + view.top),
        height: Math.round(view.height),
      };
    }

    /**
     * The computed opacity of a chrome row — polled, never read after a
     * fixed sleep: the dim is a 220 ms transition that starts at the next
     * style flush, so a loaded runner (CI) renders its end state late.
     */
    function opacityOf(id: string): string | undefined {
      return (readerWin! as unknown as Window).getComputedStyle(
        readerWin!.document.getElementById(id)!,
      )?.opacity;
    }

    const chromeDimmed = (): boolean =>
      opacityOf("titlebar") === "0.2" &&
      opacityOf("zotero-title-bar") === "0.2";

    const chromeRestored = (): boolean =>
      opacityOf("titlebar") === "1" && opacityOf("zotero-title-bar") === "1";

    before(async function () {
      live = liveZotero();
      if (typeof live.Reader?.open !== "function") {
        this.skip();
      }
      await IOUtils.makeDirectory(LIVE_TEST_DIR, { ignoreExisting: true });
      const pdfPath = PathUtils.join(LIVE_TEST_DIR, "flow-zen.pdf");
      await IOUtils.write(pdfPath, buildPdf(6));
      item = await live.Attachments.importFromFile({
        file: pdfPath,
        title: "Flow zen live test",
        contentType: "application/pdf",
      });
      reader = await live.Reader.open(item.id);
      readerWin = reader._window;
      tabID = reader.tabID;
      await waitFor(
        () => viewDoc()?.querySelector("#viewerContainer") ?? null,
        "the reader's #viewerContainer",
      );
      // The reading area's rect holds still before anything docks to it: a
      // loaded runner settles the reader's toolbar and sidebar late. Two
      // readings 100 ms apart must agree.
      let settled = expectedViewRect();
      await sleep(100);
      await waitFor(
        () => {
          const now = expectedViewRect();
          const stable =
            now.top === settled.top && now.height === settled.height;
          settled = now;
          return stable;
        },
        "the reader's layout to settle",
        5_000,
      );
    });

    after(async function () {
      if (readerWin && tabID) {
        closeReaderTab(readerWin, tabID);
      }
      await item?.eraseTx();
    });

    afterEach(function () {
      host().exit(win);
    });

    it("dims Zotero's real chrome rows and docks the HUD over the reading area — the reader's own toolbar stays", async function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      // A scratch engine over the real adapters: the production timer
      // stays untouched, everything else is the production geometry.
      const ui = createWindowZenUI({ win: readerWin!, timer });
      try {
        assert.isTrue(ui.enter(), "a reader is selected");
        const root = readerWin!.document.documentElement!;
        assert.equal(root.getAttribute(ZEN_ATTRIBUTE), "true");
        await waitFor(chromeDimmed, "the real chrome rows to dim", 5_000);
        const dock = readerWin!.document.querySelector(
          ".flow-hud-dock",
        ) as HTMLElement;
        assert.isNotNull(dock, "the HUD is docked");
        const expected = expectedViewRect();
        assert.equal(
          dock.style.top,
          `${expected.top}px`,
          "the dock is the reading area, below the reader's toolbar",
        );
        assert.equal(dock.style.height, `${expected.height}px`);
        assert.isNotNull(ui.hudRoot());
        assert.equal(
          ui.hudRoot()!.querySelector(".flow-hud-time")?.textContent,
          formatCountdown(25 * MIN),
        );
        // The reader's own toolbar is reading chrome: it does not dim.
        const toolbar = reader!._iframeWindow!.document.querySelector(
          ".toolbar",
        ) as HTMLElement;
        assert.equal(
          (reader!._iframeWindow as Window).getComputedStyle(toolbar)?.opacity,
          "1",
          "the reader toolbar stays readable",
        );
        assert.equal(
          (reader!._iframeWindow as Window).getComputedStyle(
            (reader!._iframeWindow as Window).document.body!,
          )?.opacity,
          "1",
          "the reader document itself never dims",
        );

        // Entering mid-session: the timer keeps running, the HUD follows.
        (
          ui.hudRoot()!.querySelector(".flow-hud-ring") as HTMLButtonElement
        ).click();
        assert.equal(timer.getSnapshot().status, "running");
        clock.advance(5_000);
        assert.equal(
          ui.hudRoot()!.querySelector(".flow-hud-time")?.textContent,
          formatCountdown(25 * MIN - 5_000),
          "the HUD tracks the running session",
        );
        assert.equal(timer.getSnapshot().status, "running");

        assert.isTrue(ui.exit());
        assert.isFalse(root.hasAttribute(ZEN_ATTRIBUTE));
        await waitFor(
          chromeRestored,
          "the real chrome rows to come back",
          5_000,
        );
        assert.isNull(readerWin!.document.querySelector(".flow-hud-dock"));
      } finally {
        ui.destroy();
        timer.dispose();
      }
    });

    it("leaves on Escape pressed inside the reader's own document, and on a press in the dimmed chrome", function () {
      assert.isTrue(host().enter(win));
      assert.isTrue(host().isActive(win));
      const view = viewDoc()!;
      view.body!.dispatchEvent(
        new view.defaultView!.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      assert.isFalse(
        host().isActive(win),
        "an unhandled Escape from pdf.js leaves zen",
      );

      assert.isTrue(host().enter(win));
      // A press inside the document stays in zen.
      view.body!.dispatchEvent(
        new view.defaultView!.MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
        }),
      );
      assert.isTrue(host().isActive(win), "reading is not chrome");
      // A press on the tab strip leaves it.
      mousedown(
        readerWin!,
        readerWin!.document.getElementById("zotero-title-bar")!,
      );
      assert.isFalse(host().isActive(win), "the tab strip is");
    });

    it("toggles through the shortcut key, and the popover's chip enters zen and makes room", function () {
      const key = readerWin!.document.getElementById(
        `${SHORTCUT_KEYSET_ID}-shortcutZen`,
      )!;
      key.dispatchEvent(new readerWin!.Event("command"));
      assert.isTrue(host().isActive(win), "the key enters zen");
      key.dispatchEvent(new readerWin!.Event("command"));
      assert.isFalse(host().isActive(win), "the key leaves it");

      const chip = readerWin!.document.getElementById(
        `${config.addonRef}-toolbar-button`,
      ) as HTMLElement;
      chip.click();
      const panel = readerWin!.document.querySelector(
        ".flow-popover",
      ) as HTMLElement | null;
      assert.isNotNull(panel, "the popover opens over the reader");
      const toggle = panel!.querySelector(
        '[data-flow-action="zen-toggle"]',
      ) as HTMLButtonElement;
      assert.equal(toggle.getAttribute("aria-pressed"), "false");
      toggle.click();
      assert.isTrue(host().isActive(win), "the chip enters zen");
      assert.isNull(
        readerWin!.document.querySelector(".flow-popover"),
        "the popover gives way to the HUD",
      );
      assert.isNotNull(
        readerWin!.document.querySelector(".flow-hud-dock .flow-hud"),
        "the HUD is the timer surface in zen",
      );
      // The HUD's own × is an exit too (never a trap).
      (
        readerWin!.document.querySelector(".flow-hud-exit") as HTMLButtonElement
      ).click();
      assert.isFalse(host().isActive(win));

      // Reopened, the chip reads "off" and turns zen on again.
      chip.click();
      const again = readerWin!.document.querySelector(
        '[data-flow-action="zen-toggle"]',
      ) as HTMLButtonElement;
      assert.equal(again.getAttribute("aria-pressed"), "false");
      again.click();
      assert.isTrue(host().isActive(win));
      assert.isNull(readerWin!.document.querySelector(".flow-popover"));

      // The popover opened during zen (through its own shortcut — the
      // dimmed chip is chrome and would leave zen): its chip reads
      // "on", and turning zen off from it keeps the popover open.
      readerWin!.document
        .getElementById(`${SHORTCUT_KEYSET_ID}-shortcutPopover`)!
        .dispatchEvent(new readerWin!.Event("command"));
      const onChip = readerWin!.document.querySelector(
        '[data-flow-action="zen-toggle"]',
      ) as HTMLButtonElement | null;
      assert.isNotNull(onChip, "the popover shortcut opens the popover in zen");
      assert.equal(onChip!.getAttribute("aria-pressed"), "true");
      onChip!.click();
      assert.isFalse(host().isActive(win));
      assert.isNotNull(
        readerWin!.document.querySelector(".flow-popover"),
        "turning zen off from the chip keeps the popover",
      );
      assert.isNull(readerWin!.document.querySelector(".flow-hud-dock"));
      chip.click();
    });

    it("leaves when the reader tab is left", async function () {
      const tabs = (readerWin as Window & {
        Zotero_Tabs?: {
          select(id: string): void;
          _tabs?: Array<{ id: string; type: string }>;
        };
      })!.Zotero_Tabs;
      const libraryID =
        tabs?._tabs?.find((tab) => tab.type === "library")?.id ?? "library";
      assert.isTrue(host().enter(win));
      tabs?.select(libraryID);
      try {
        await waitFor(
          () => !host().isActive(win),
          "the tab notifier to leave zen on the library",
          5_000,
        );
        assert.isFalse(
          readerWin!.document.documentElement!.hasAttribute(ZEN_ATTRIBUTE),
        );
      } finally {
        tabs?.select(tabID!);
        await sleep(100);
      }
    });
  });
});

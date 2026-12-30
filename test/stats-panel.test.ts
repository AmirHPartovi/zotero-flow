import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import type { StatsPanelHost } from "../src/ui/stats-panel";
import { getString } from "../src/utils/locale";

/**
 * The statistics dashboard's window host (FR-12 / #20) on the live
 * main window the plugin's startup registered: the Tools-menu item
 * and the stylesheet, the overlay's open/close (toggle, Escape, the
 * dimmed layer), its range control, focus landing, and the clean
 * teardown — driven through `Zotero.Flow.api.stats`, the production
 * instance (the test bundle carries its own module copies).
 */

const MENU_ID = `${config.addonRef}-menu-stats`;

/** The production host (startup exposes it). */
const host = (): StatsPanelHost =>
  (Zotero as unknown as { Flow: { api: { stats: StatsPanelHost } } }).Flow.api
    .stats;

function mainWin(): _ZoteroTypes.MainWindow {
  return Zotero.getMainWindows()[0]!;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("statistics panel (FR-12 / #20)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    win = mainWin();
    doc = win.document;
  });

  beforeEach(function () {
    assert.isNotNull(host(), "Zotero.Flow.api.stats");
  });

  afterEach(function () {
    // Leave the window as startup registered it: open nothing, keep
    // the menu item.
    if (!doc.getElementById(MENU_ID)) {
      host().register(win);
    }
    if (host().isOpen(win)) {
      host().toggle(win);
    }
  });

  it("startup registered the Tools-menu item and the stylesheet", function () {
    const item = doc.getElementById(MENU_ID);
    assert.isNotNull(item, "Tools ▸ Zotero Flow Statistics");
    assert.equal(item!.getAttribute("label"), getString("stats-menu-label"));
    let sheet = false;
    for (
      let node = doc.firstChild;
      node && node !== doc.documentElement;
      node = node.nextSibling
    ) {
      if (
        node.nodeType === 7 &&
        node.nodeValue?.includes("content/stats.css")
      ) {
        sheet = true;
      }
    }
    assert.isTrue(sheet, "stats.css processing instruction");
    assert.isFalse(host().isOpen(win));
  });

  it("opens as the window overlay and renders the dashboard", async function () {
    host().toggle(win);
    assert.isTrue(host().isOpen(win));
    const backdrop = doc.querySelector(".flow-stats-backdrop");
    assert.isNotNull(backdrop);
    const dialog = backdrop!.querySelector(
      '[role="dialog"]',
    ) as HTMLElement | null;
    assert.isNotNull(dialog);
    assert.equal(dialog!.getAttribute("aria-modal"), "true");
    await sleep(200);
    // Either the KPI row (a log with focus) or the calm first-run line.
    const rendered =
      dialog!.querySelectorAll("[data-flow-kpi]").length === 3 ||
      dialog!.querySelector(".flow-stats-empty") !== null;
    assert.isTrue(rendered, "KPI cards or the empty state");
    // Initial focus lands on the active range button.
    assert.equal(doc.activeElement?.getAttribute("data-flow-range"), "week");
    host().toggle(win);
    assert.isFalse(host().isOpen(win));
    assert.equal(doc.querySelector(".flow-stats-backdrop"), null);
  });

  it("Escape closes the overlay", async function () {
    host().toggle(win);
    assert.isTrue(host().isOpen(win));
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    doc.querySelector(".flow-stats-backdrop")!.dispatchEvent(event);
    assert.isFalse(host().isOpen(win));
    assert.equal(doc.querySelector(".flow-stats-backdrop"), null);
  });

  it("a click on the dimmed layer closes, a click inside does not", function () {
    host().toggle(win);
    const backdrop = doc.querySelector(".flow-stats-backdrop") as HTMLElement;
    backdrop
      .querySelector('[role="dialog"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    assert.isTrue(host().isOpen(win));
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    assert.isFalse(host().isOpen(win));
  });

  it("the range control switches inside the overlay", async function () {
    host().toggle(win);
    const dialog = doc.querySelector(
      '.flow-stats-backdrop [role="dialog"]',
    ) as HTMLElement;
    await sleep(150);
    const month = dialog.querySelector(
      '[data-flow-range="month"]',
    ) as HTMLElement;
    month.click();
    await sleep(200);
    assert.equal(dialog.getAttribute("data-flow-range"), "month");
    assert.equal(month.getAttribute("aria-pressed"), "true");
    // Reopening reuses the view: the chosen range survives.
    host().toggle(win);
    host().toggle(win);
    assert.equal(
      doc
        .querySelector('.flow-stats-backdrop [role="dialog"]')
        ?.getAttribute("data-flow-range"),
      "month",
    );
  });

  it("the popover's statistics button opens the overlay", async function () {
    const openButton = doc.querySelector(
      '[data-flow-action="stats"]',
    ) as HTMLElement | null;
    if (!openButton) {
      // The popover is built lazily: open it once through the chip.
      (
        doc.getElementById(
          `${config.addonRef}-toolbar-button`,
        ) as HTMLElement | null
      )?.click();
      await sleep(150);
    }
    const button = doc.querySelector(
      '[data-flow-action="stats"]',
    ) as HTMLElement | null;
    assert.isNotNull(button, "the popover header's statistics button");
    button!.click();
    await sleep(150);
    assert.isTrue(host().isOpen(win));
    assert.equal(
      doc.querySelector(".flow-popover"),
      null,
      "the popover made room",
    );
  });

  it("teardown removes the item and the overlay; registering restores them", function () {
    host().toggle(win);
    host().unregisterAll();
    assert.equal(doc.getElementById(MENU_ID), null);
    assert.equal(doc.querySelector(".flow-stats-backdrop"), null);
    assert.isFalse(host().isOpen(win));
    host().toggle(win); // unregistered: a no-op
    assert.isFalse(host().isOpen(win));
    host().register(win);
    host().register(win); // idempotent
    assert.equal(doc.querySelectorAll(`#${MENU_ID}`).length, 1);
    host().toggle(win);
    assert.isTrue(host().isOpen(win));
  });
});

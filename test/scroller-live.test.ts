import "./globals";
import { assert } from "chai";
import {
  detectScrollContainer,
  isScrollable,
  resolveViewDocument,
} from "../src/scroller/containers";
import {
  LIVE_TEST_DIR,
  liveScroller,
  liveZotero,
  sleep,
  waitFor,
  type LiveReader,
  type LiveScroller,
  type LiveZotero,
} from "./live-reader-helpers";

/**
 * The live pass (FR-10 / #16, AUTO-SCROLL §4): the one suite that opens a
 * real PDF in Zotero's reader and drives the auto-scroll engine against it.
 *
 * Every other scroller suite runs on scratch iframes and scripted hosts;
 * this one proves the production adapters against Zotero's own reader —
 * the `#viewerContainer` detection inside the reader document, the rAF
 * loop advancing the real container, the reader-toolbar button mounted
 * through the `renderToolbar` event's `append()` slot (and clicking into
 * the right main window), the pill anchored over the reader, and the
 * quiet stop when the tab closes mid-scroll.
 *
 * The PDF is written by hand (a valid forty-page document, no
 * dependency, no network) and imported into the throwaway test library;
 * the suite skips — loudly — on a Zotero build that cannot open a reader
 * (test/startup.test.ts turns a missing reader API into a red build).
 */

const PAGE_COUNT = 40;

/** A minimal, valid multi-page PDF — one shared content stream. */
function buildPdf(pages: number): Uint8Array {
  const fontNum = pages + 3;
  const contentNum = pages + 4;
  const stream =
    "BT /F1 36 Tf 72 760 Td (Zotero Flow live scroll) Tj " +
    "0 -48 Td (This page exists so the reader has something to scroll.) Tj ET";
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from(
      { length: pages },
      (_, index) => `${index + 3} 0 R`,
    ).join(" ")}] /Count ${pages} >>`,
  ];
  for (let index = 0; index < pages; index += 1) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
        `/Resources << /Font << /F1 ${fontNum} 0 R >> >> ` +
        `/Contents ${contentNum} 0 R >>`,
    );
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  out +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefAt}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("scroller — live reader (FR-10 / #16, AUTO-SCROLL §4)", function () {
  this.timeout(90_000);

  let live: LiveZotero;
  let scroller: LiveScroller;

  let item: { id: number; eraseTx(): Promise<void> } | null = null;
  let reader: LiveReader | null = null;
  let win: _ZoteroTypes.MainWindow | null = null;
  let tabID: string | null = null;

  /** The pdf.js view document the reader nests under #primary-view. */
  const viewDoc = (): Document | null =>
    (
      reader?._iframeWindow?.document.querySelector(
        "#primary-view iframe",
      ) as HTMLIFrameElement | null
    )?.contentDocument ?? null;

  const container = (): Element | null =>
    viewDoc()?.querySelector("#viewerContainer") ?? null;

  before(async function () {
    live = liveZotero();
    scroller = liveScroller();
    if (typeof live.Reader?.open !== "function") {
      this.skip();
    }
    await IOUtils.makeDirectory(LIVE_TEST_DIR, { ignoreExisting: true });
    const pdfPath = PathUtils.join(LIVE_TEST_DIR, "flow-live-scroll.pdf");
    await IOUtils.write(pdfPath, buildPdf(PAGE_COUNT));
    item = await live.Attachments.importFromFile({
      file: pdfPath,
      title: "Flow live scroll test",
      contentType: "application/pdf",
    });
    reader = await live.Reader.open(item.id);
    win = reader._window;
    tabID = reader.tabID;
    // The reader mounts its React tree first; the pages lay out once
    // pdf.js has parsed the document.
    await waitFor(() => container(), "the reader's #viewerContainer");
    await waitFor(() => {
      const element = container();
      return (
        element !== null && element.scrollHeight > element.clientHeight + 1000
      );
    }, "the PDF pages to lay out");
  });

  after(async function () {
    // Cleanup must survive a reader whose tab is already gone (its
    // content wrappers are dead objects) — every step is best effort.
    try {
      if (tabID) {
        scroller.stop(tabID);
      }
      if (win && tabID && live.Reader.getByTabID(tabID)) {
        (
          win as Window & { Zotero_Tabs?: { close(ids: string[]): void } }
        ).Zotero_Tabs?.close([tabID]);
        await sleep(300);
      }
      if (item) {
        await item.eraseTx();
      }
    } catch (error) {
      ztoolkit.log(`live-reader cleanup: ${String(error)}`);
    }
    await IOUtils.remove(LIVE_TEST_DIR, {
      recursive: true,
      ignoreAbsent: true,
    });
  });

  it("opens the PDF and exposes the reader surfaces the adapter reads", function () {
    assert.ok(reader, "Zotero.Reader.open returned a reader");
    assert.equal(reader?.itemID, item?.id);
    assert.isString(tabID);
    assert.ok(win, "the reader knows its main window (reader._window)");
    assert.ok(reader?._iframeWindow, "the reader iframe window is live");
    assert.equal(live.Reader.getByTabID(tabID!)?.tabID, tabID);
  });

  it("detects the real PDF.js #viewerContainer as the scroll container", function () {
    const element = container();
    assert.isNotNull(element, "pdf.js mounted #viewerContainer");
    assert.isTrue(
      isScrollable(element),
      "overflow-y auto/scroll and scrollHeight > clientHeight",
    );
    assert.isAbove(element!.scrollHeight, element!.clientHeight);
    // The production path (#53): the adapter's own walk — the view
    // document under #primary-view, then §3.2's candidates — must name
    // the same element the suite found by hand.
    const readerDoc = reader!._iframeWindow!.document;
    const view = resolveViewDocument(readerDoc);
    assert.strictEqual(
      view.doc,
      viewDoc(),
      "the view iframe is #primary-view's",
    );
    assert.strictEqual(
      detectScrollContainer(view.doc),
      element,
      "detectScrollContainer resolves the real #viewerContainer",
    );
  });

  it("the engine scrolls the real container through the service (rAF runs)", async function () {
    const element = container()!;
    element.scrollTop = 0;
    assert.isTrue(scroller.start(tabID!));
    assert.equal(scroller.getStatus(tabID!), "running");
    await sleep(700);
    assert.isAbove(
      element.scrollTop,
      0,
      "the real rAF loop advanced the real container",
    );
    assert.equal(scroller.getStatus(tabID!), "running");
    scroller.pause(tabID!);
    assert.equal(scroller.getStatus(tabID!), "paused");
    const parked = element.scrollTop;
    await sleep(300);
    assert.equal(element.scrollTop, parked, "paused leaves the page still");
    scroller.resume(tabID!);
    await sleep(400);
    assert.isAbove(element.scrollTop, parked, "resume continues");
  });

  it("mounts the toolbar button through renderToolbar's append() slot, and its click reaches this window", async function () {
    const doc = reader!._iframeWindow!.document;
    const button = (await waitFor(
      () => doc.querySelector(".flow-reader-scroll-btn"),
      `the auto-scroll button inside the reader toolbar's custom slot — snapshot ${JSON.stringify(
        {
          href: doc.documentURI,
          same:
            doc ===
            (reader!._iframe as unknown as HTMLIFrameElement).contentDocument,
          buttons: doc.querySelectorAll(".flow-reader-scroll-btn").length,
          slots: doc.querySelectorAll(".custom-sections").length,
          slotParent:
            doc.querySelector(".custom-sections")?.parentElement?.className,
          slotHtml: String(
            doc.querySelector(".custom-sections")?.innerHTML,
          ).slice(0, 160),
        },
      )}`,
      10_000,
    )) as HTMLElement;
    assert.equal(
      button.closest(".toolbar .end .custom-sections") !== null,
      true,
      "mounted through renderToolbar's append() slot, not a guessed host",
    );
    assert.ok(win, "the main window hosting the reader");
    // #67: the auto-scroll tab is present in every open reader — the
    // production tab events mount it over this reader, collapsed (the
    // bounded wait covers a document still loading). The API run from
    // the previous case is stopped so the tab's state is honest.
    scroller.stop(tabID!);
    const page = container()!;
    page.scrollTop = 120;
    await waitFor(
      () => win!.document.querySelector(".flow-pill") !== null,
      "the auto-scroll tab to mount over the reader (#67)",
      8_000,
    );
    const tab = win!.document.querySelector(".flow-pill") as HTMLElement;
    assert.equal(
      tab.getAttribute("data-flow-pill-collapsed"),
      "true",
      "the edge tab, sunk to the reader's bottom edge — presence, not intrusion",
    );
    assert.isNull(scroller.getStatus(tabID!), "no run before play");
    await sleep(300);
    assert.equal(page.scrollTop, 120, "nothing scrolled before play");
    // The toolbar button's click plays from the tab; the next ones toggle.
    button.click();
    await waitFor(
      () => scroller.getStatus(tabID!) === "running",
      "the first click to start the run",
      5_000,
    );
    await waitFor(
      () => tab.getAttribute("data-flow-pill-state") === "running",
      "the pill to render the run",
      2_000,
    );
    button.click();
    await waitFor(
      () => scroller.getStatus(tabID!) === "paused",
      "the second click to pause",
      2_000,
    );
    button.click();
    await waitFor(
      () => scroller.getStatus(tabID!) === "running",
      "the third click to resume",
      2_000,
    );
  });

  it("anchors the pill inside the reader's on-screen rect", async function () {
    const dock = win!.document.querySelector(
      ".flow-pill",
    ) as HTMLElement | null;
    assert.isNotNull(dock, "the pill is mounted in the main window");
    // #67: the tab mounts collapsed; the island is measured raised.
    if (dock!.getAttribute("data-flow-pill-collapsed") === "true") {
      (dock!.querySelector(".flow-pill-edge") as HTMLElement).click();
      await sleep(400); // the 220 ms raise slide
    }
    const rect = reader!._iframe!.getBoundingClientRect();
    assert.isAbove(rect.width, 100, "the reader <browser> has a real rect");
    assert.isAbove(rect.height, 100);
    // The dock is the reader's on-screen rect (it clips the island as it
    // sinks behind the bottom edge)…
    assert.approximately(Number.parseInt(dock!.style.left, 10), rect.left, 2);
    assert.approximately(Number.parseInt(dock!.style.top, 10), rect.top, 2);
    assert.approximately(Number.parseInt(dock!.style.width, 10), rect.width, 2);
    assert.approximately(
      Number.parseInt(dock!.style.height, 10),
      rect.height,
      2,
    );
    // …and the island floats bottom-center inside it (§2.3).
    const island = dock!
      .querySelector(".flow-pill-body")!
      .getBoundingClientRect();
    assert.approximately(
      island.left + island.width / 2,
      rect.left + rect.width / 2,
      2,
    );
    assert.isAbove(island.top, rect.top);
    assert.isBelow(
      island.bottom,
      rect.bottom,
      "the island stays inside the reader",
    );
  });

  it("stops at the document edge with the end hook, no leaked frames", async function () {
    const element = container()!;
    element.scrollTop = element.scrollHeight;
    scroller.stop(tabID!);
    assert.isTrue(scroller.start(tabID!));
    await waitFor(
      () => scroller.getStatus(tabID!) === null,
      "the completed run to drop its controller",
      5_000,
    );
    assert.isNull(
      scroller.getController(tabID!),
      "the ended controller is gone",
    );
    assert.equal(
      element.scrollTop,
      element.scrollHeight - element.clientHeight,
      "parked at the bottom",
    );
    // The end hook fired (§2.3): the production service's onEnded shows
    // the gentle toast in the main window — it auto-dismisses after 6 s,
    // so it is still on screen right after the drop.
    const toastTitle = win!.document.querySelector(".flow-toast-title");
    assert.equal(
      toastTitle?.textContent,
      "Reached the end",
      "the end-of-document toast is showing",
    );
  });

  it("a manual wheel inside the view pauses the run — the #17 smart pause on a live reader", async function () {
    scroller.stop(tabID!);
    (win!.document.querySelector(".flow-pill") as HTMLElement | null)?.remove();
    container()!.scrollTop = 0; // the previous case parked at the bottom
    assert.isTrue(scroller.start(tabID!));
    await sleep(500);
    assert.equal(scroller.getStatus(tabID!), "running");
    const element = container()!;
    element.dispatchEvent(
      new reader!._iframeWindow!.Event("wheel", { bubbles: true }),
    );
    assert.equal(
      scroller.getStatus(tabID!),
      "paused",
      "wheel pauses instantly",
    );
    const parked = element.scrollTop;
    await sleep(300);
    assert.equal(
      element.scrollTop,
      parked,
      "the page stays still after the pause",
    );
    assert.isTrue(scroller.resume(tabID!));
    assert.equal(scroller.getStatus(tabID!), "running");
  });

  it("closing the tab mid-scroll stops the loop without a zombie", async function () {
    assert.isTrue(scroller.start(tabID!));
    assert.equal(scroller.getStatus(tabID!), "running");
    assert.isTrue(
      container()!.isConnected,
      "the container is attached while open",
    );
    (
      win as Window & { Zotero_Tabs?: { close(ids: string[]): void } }
    ).Zotero_Tabs?.close([tabID!]);
    await waitFor(
      () => scroller.getStatus(tabID!) === null,
      "the sweep to drop the closed tab's controller",
      5_000,
    );
    assert.isUndefined(live.Reader.getByTabID(tabID!));
    tabID = null; // the after hook must not try to close it again
  });
});

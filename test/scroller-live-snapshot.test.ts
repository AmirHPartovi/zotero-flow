import "./globals";
import { assert } from "chai";
import {
  detectScrollContainer,
  isScrollable,
} from "../src/scroller/containers";
import { getPref, setPref, setScrollSpeedFor } from "../src/store/prefs";
import {
  LIVE_TEST_DIR,
  closeReaderTab,
  liveScroller,
  liveZotero,
  sleep,
  viewDocumentOf,
  waitFor,
  type LiveReader,
  type LiveScroller,
  type LiveZotero,
} from "./live-reader-helpers";

/**
 * The live pass for the snapshot reader (FR-10 / #18, AUTO-SCROLL §3.2's
 * snapshot row): a long HTML page is imported as a snapshot and opened in
 * Zotero's reader inside the CI smoke matrix. The snapshot view document
 * scrolls through its root scroller — whose computed overflow-y reads
 * "visible", so the engine's predicate never names it and the scroll
 * range is the proof — and the engine drives it end to end, with the
 * #17 smart pause riding on it like on the PDF view.
 */

/** A long HTML page for the snapshot reader. */
function buildSnapshotHtml(sections: number): string {
  const body = Array.from(
    { length: sections },
    (_, index) =>
      `<section style="height: 900px"><h1>Section ${index + 1}</h1><p>A snapshot page long enough to scroll.</p></section>`,
  ).join("\n");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Flow live snapshot</title></head><body>${body}</body></html>`;
}

describe("scroller — live snapshot reader (FR-10 / #18)", function () {
  this.timeout(90_000);

  let live: LiveZotero;
  let scroller: LiveScroller;

  let item: { id: number; eraseTx(): Promise<void> } | null = null;
  let parentItem: { id: number; eraseTx(): Promise<void> } | null = null;
  let reader: LiveReader | null = null;
  let win: _ZoteroTypes.MainWindow | null = null;
  let tabID: string | null = null;

  const viewDoc = (): Document | null =>
    reader ? viewDocumentOf(reader) : null;

  before(async function () {
    live = liveZotero();
    scroller = liveScroller();
    if (
      typeof live.Reader?.open !== "function" ||
      typeof live.Attachments.importSnapshotFromFile !== "function"
    ) {
      this.skip();
    }
    await IOUtils.makeDirectory(LIVE_TEST_DIR, { ignoreExisting: true });
    const htmlPath = PathUtils.join(LIVE_TEST_DIR, "flow-live-snapshot.html");
    await IOUtils.writeUTF8(htmlPath, buildSnapshotHtml(20));
    // Snapshots are imported under a parent item (Zotero's contract).
    const parent = new (
      Zotero as unknown as {
        Item: new (type: string) => {
          setField(f: string, v: string): void;
          saveTx(): Promise<void>;
          id: number;
          eraseTx(): Promise<void>;
        };
      }
    ).Item("journalArticle");
    parent.setField("title", "Flow live snapshot parent");
    await parent.saveTx();
    parentItem = parent;
    item = await live.Attachments.importSnapshotFromFile({
      file: htmlPath,
      parentItemID: parent.id,
      url: "https://example.invalid/zotero-flow/live-snapshot",
      title: "Flow live snapshot test",
      contentType: "text/html",
      charset: "utf-8",
    });
    reader = await live.Reader.open(item.id);
    win = reader._window;
    tabID = reader.tabID;
    await waitFor(() => viewDoc(), "the snapshot view document");
    await waitFor(() => {
      const root = viewDoc()?.scrollingElement;
      return root != null && root.scrollHeight > root.clientHeight + 1000;
    }, "the snapshot page to lay out");
  });

  after(async function () {
    try {
      if (tabID) {
        scroller.stop(tabID);
      }
      if (win && tabID && live.Reader.getByTabID(tabID)) {
        closeReaderTab(win, tabID);
        await sleep(300);
      }
      if (parentItem) {
        await parentItem.eraseTx(); // takes the child snapshot with it
      } else if (item) {
        await item.eraseTx();
      }
    } catch (error) {
      ztoolkit.log(`live-snapshot cleanup: ${String(error)}`);
    }
  });

  it("detects the snapshot's root scroller and scrolls it (the §3.2 snapshot row)", async function () {
    const doc = viewDoc()!;
    const root = doc.scrollingElement!;
    assert.isFalse(
      isScrollable(root),
      "the predicate alone cannot name the viewport scroller",
    );
    assert.strictEqual(
      detectScrollContainer(doc),
      root,
      "the production walk names the viewport by its scroll range",
    );
    assert.isTrue(scroller.start(tabID!), "the engine finds a container");
    assert.equal(scroller.getStatus(tabID!), "running");
    await waitFor(
      () => root.scrollTop > 20,
      "the real rAF loop to advance the page",
      5_000,
    );
    scroller.pause(tabID!);
    assert.equal(scroller.getStatus(tabID!), "paused");
    scroller.stop(tabID!);
  });

  it("a wheel inside the snapshot view pauses the run (#17 on a second reader type)", async function () {
    assert.isTrue(scroller.start(tabID!));
    // Beyond §2.2's grace window — a fresh start arms it too, so the
    // snapshot view's own late layout settle never pauses the run.
    await sleep(500);
    const doc = viewDoc()!;
    doc.dispatchEvent(new doc.defaultView!.Event("wheel", { bubbles: true }));
    assert.equal(scroller.getStatus(tabID!), "paused");
    scroller.stop(tabID!);
  });

  it("the attachment reads as a snapshot for the per-type speed memory", async function () {
    const attachment = (
      Zotero as unknown as {
        Items: { get(id: number): { attachmentContentType?: string } };
      }
    ).Items.get(item!.id);
    assert.equal(attachment.attachmentContentType, "text/html");
    // The type key, proven end to end (#53): a remembered snapshot speed
    // is what the pill starts this tab at — the production adapter read
    // the attachment and resolved "snapshot" on the way.
    const savedSpeeds = String(getPref("scrollSpeeds"));
    setScrollSpeedFor("snapshot", 77);
    try {
      const doc = reader!._iframeWindow!.document;
      const button = (await waitFor(
        () => doc.querySelector(".flow-reader-scroll-btn"),
        "the auto-scroll button inside the snapshot reader's toolbar",
        10_000,
      )) as HTMLElement;
      button.click();
      const pill = (await waitFor(
        () =>
          (win!.document.querySelector(".flow-pill") as HTMLElement | null) ??
          null,
        "the pill to mount over the snapshot reader",
        5_000,
      )) as HTMLElement;
      assert.equal(
        (pill.querySelector(".flow-pill-speed") as HTMLInputElement).value,
        "77",
        "the remembered snapshot speed seeds the run",
      );
      assert.equal(scroller.getStatus(tabID!), "running");
      (
        pill.querySelector('[data-flow-pill-action="close"]') as HTMLElement
      ).click();
      assert.isNull(scroller.getStatus(tabID!), "the pill's close stops it");
    } finally {
      setPref("scrollSpeeds", savedSpeeds);
    }
  });
});

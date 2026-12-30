import "./globals";
import { assert } from "chai";
import { detectScrollContainer } from "../src/scroller/containers";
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
 * The live EPUB pass (FR-10 / #18, AUTO-SCROLL §4): a real EPUB chapter
 * in Zotero's reader — the reader's default **paginated** flow (nothing
 * scrolls; the pill names the fix), then **View ▸ Scrolled** through the
 * reader's own `flowMode` setter: the content viewport becomes the scroll
 * container, the pill recovers on its own and the engine scrolls it.
 *
 * The EPUB is a valid minimal package written by hand as a stored (no
 * compression) zip — no dependency, no network — and imported into the
 * throwaway test library; the suite skips — loudly — on a Zotero build
 * that cannot open a reader.

 * Zotero's reader lays EPUB content out in columns behind
 * `overflow: hidden` (`.flow-mode-paginated`) and, in Scrolled view,
 * lets the content document's viewport scroll (`.flow-mode-scrolled`) —
 * the detection suite (test/scroller-epub.test.ts) pins both shapes on
 * scratch documents; this suite proves them against the real thing.
 */

const PARAGRAPHS = 120;

// ---------------------------------------------------------------------------
// A minimal, valid EPUB 3 package as a stored zip
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** DOS date+time of 1980-01-01 00:00 — the zip's minimum. */
const DOS_DATE = 0x21;
const DOS_TIME = 0;

/** A zip of stored entries: local headers, then the central directory. */
function buildStoredZip(
  entries: readonly { name: string; data: Uint8Array }[],
): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const header = new DataView(local.buffer);
    header.setUint32(0, 0x04034b50, true); // local file header signature
    header.setUint16(4, 20, true); // version needed to extract
    header.setUint16(6, 0x0800, true); // general purpose: UTF-8 names
    header.setUint16(8, 0, true); // compression method: stored
    header.setUint16(10, DOS_TIME, true);
    header.setUint16(12, DOS_DATE, true);
    header.setUint32(14, crc, true);
    header.setUint32(18, data.length, true); // compressed
    header.setUint32(22, data.length, true); // uncompressed
    header.setUint16(26, nameBytes.length, true);
    header.setUint16(28, 0, true); // extra field length
    local.set(nameBytes, 30);
    localParts.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const entry = new DataView(central.buffer);
    entry.setUint32(0, 0x02014b50, true); // central directory signature
    entry.setUint16(4, 20, true); // version made by
    entry.setUint16(6, 20, true); // version needed to extract
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, DOS_TIME, true);
    entry.setUint16(14, DOS_DATE, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    // 30 extra, 32 comment, 34 disk number, 36/38 attributes: all zero
    entry.setUint32(42, offset, true); // local header offset
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length + data.length;
  }
  const centralSize = centralParts.reduce(
    (total, part) => total + part.length,
    0,
  );
  const eocd = new Uint8Array(22);
  const end = new DataView(eocd.buffer);
  end.setUint32(0, 0x06054b50, true); // end of central directory signature
  end.setUint16(8, entries.length, true); // entries on this disk
  end.setUint16(10, entries.length, true); // entries total
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true); // central directory offset
  end.setUint16(20, 0, true); // comment length

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let at = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function buildEpub(): Uint8Array {
  const encoder = new TextEncoder();
  const paragraphs = Array.from(
    { length: PARAGRAPHS },
    (_, index) =>
      `<p id="p${index + 1}">Paragraph ${index + 1}. The chapter runs long on ` +
      "purpose: the auto-scroll suite needs a page with a real range in " +
      "the reader's Scrolled view and columns that overflow in its " +
      "Paginated view, and this sentence supplies both.</p>",
  ).join("\n");
  return buildStoredZip([
    // The mimetype must be the first entry and stored uncompressed.
    {
      name: "mimetype",
      data: encoder.encode("application/epub+zip"),
    },
    {
      name: "META-INF/container.xml",
      data: encoder.encode(
        `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
      ),
    },
    {
      name: "OEBPS/content.opf",
      data: encoder.encode(
        `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:zotero-flow-live-epub</dc:identifier>
    <dc:title>Zotero Flow live EPUB test</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-12-30T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="chapter1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="chapter1"/>
  </spine>
</package>`,
      ),
    },
    {
      name: "OEBPS/chapter1.xhtml",
      data: encoder.encode(
        `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
  <head>
    <title>Chapter One</title>
  </head>
  <body>
    <section epub:type="chapter">
      <h1>Chapter One</h1>
${paragraphs}
    </section>
  </body>
</html>`,
      ),
    },
  ]);
}

describe("scroller — live EPUB reader (FR-10 / #18, AUTO-SCROLL §4)", function () {
  this.timeout(90_000);

  let live: LiveZotero;
  let scroller: LiveScroller;

  let item: { id: number; eraseTx(): Promise<void> } | null = null;
  let reader: (LiveReader & { flowMode?: string }) | null = null;
  let win: _ZoteroTypes.MainWindow | null = null;
  let tabID: string | null = null;

  /** The EPUB content document the reader nests under #primary-view. */
  const viewDoc = (): Document | null =>
    (
      reader?._iframeWindow?.document.querySelector(
        "#primary-view iframe",
      ) as HTMLIFrameElement | null
    )?.contentDocument ?? null;

  const bodyClass = (name: string): boolean =>
    Boolean(viewDoc()?.body?.classList.contains(name));

  const pill = (): HTMLElement | null =>
    (win?.document.querySelector(".flow-pill") as HTMLElement | null) ?? null;

  before(async function () {
    live = liveZotero();
    scroller = liveScroller();
    if (typeof live.Reader?.open !== "function") {
      this.skip();
    }
    await IOUtils.makeDirectory(LIVE_TEST_DIR, { ignoreExisting: true });
    const epubPath = PathUtils.join(LIVE_TEST_DIR, "flow-live-epub.epub");
    await IOUtils.write(epubPath, buildEpub());
    item = await live.Attachments.importFromFile({
      file: epubPath,
      title: "Flow live EPUB test",
      contentType: "application/epub+zip",
    });
    reader = (await live.Reader.open(item.id)) as LiveReader & {
      flowMode?: string;
    };
    win = reader._window;
    tabID = reader.tabID;
    // The reader parses the package and lays the first section out in
    // its default paginated flow before anything can be measured.
    await waitFor(
      () => bodyClass("flow-mode-paginated"),
      "the EPUB chapter in the reader's paginated flow",
      30_000,
    );
    // The reader's own `flowMode` getter reports through debounced view
    // stats — it settles shortly after the layout does.
    await waitFor(
      () => reader?.flowMode === "paginated",
      "the reader's flowMode getter to report the paginated flow",
      10_000,
    );
  });

  after(async function () {
    try {
      if (tabID) {
        scroller.stop(tabID);
      }
      if (win && tabID && live.Reader.getByTabID(tabID)) {
        (
          win as Window & { Zotero_Tabs?: { close(ids: string[]): void } }
        ).Zotero_Tabs?.close([tabID]);
        // The reader's teardown runs after the tab is gone — let it
        // finish so the next live suite starts from a quiet window.
        await waitFor(
          () => !live.Reader.getByTabID(tabID!),
          "the EPUB reader tab to close",
          10_000,
        );
        await sleep(500);
      }
      if (item) {
        await item.eraseTx();
      }
    } catch (error) {
      ztoolkit.log(`live-epub cleanup: ${String(error)}`);
    }
    await IOUtils.remove(LIVE_TEST_DIR, {
      recursive: true,
      ignoreAbsent: true,
    });
  });

  it("opens the EPUB in the reader's default paginated flow, which has nothing to scroll", function () {
    assert.ok(reader, "Zotero.Reader.open returned a reader");
    assert.equal(reader?.flowMode, "paginated", "the EPUB default flow");
    const view = viewDoc();
    assert.isOk(view, "the EPUB content document under #primary-view");
    assert.isNull(
      detectScrollContainer(view),
      "columns behind overflow: hidden never scroll",
    );
    assert.isFalse(
      scroller.start(tabID!),
      "the service refuses gracefully (§3.2)",
    );
    assert.isNull(scroller.getStatus(tabID!), "no controller was created");
  });

  it("the pill names the fix; View ▸ Scrolled makes the run start on its own", async function () {
    const doc = reader!._iframeWindow!.document;
    const button = (await waitFor(
      () => doc.querySelector(".flow-reader-scroll-btn"),
      "the auto-scroll button inside the EPUB reader's toolbar",
      10_000,
    )) as HTMLElement;
    assert.isNull(pill(), "no pill before the first click");
    button.click();
    await waitFor(
      () => pill()?.getAttribute("data-flow-pill-state") === "unavailable",
      "the pill to mount in its unavailable state",
      5_000,
    );
    assert.equal(
      pill()?.querySelector(".flow-pill-hint")?.textContent,
      "Paginated view — View ▸ Scrolled to auto-scroll",
      "the hint names the reader's own menu entry",
    );

    // The reader's View ▸ Scrolled entry does exactly this
    // (`oncommand="reader.flowMode = 'scrolled'"`).
    reader!.flowMode = "scrolled";
    await waitFor(
      () => bodyClass("flow-mode-scrolled"),
      "the chapter to relayout in the scrolled flow",
      10_000,
    );
    const root = viewDoc()!.scrollingElement as HTMLElement;
    assert.isAbove(
      root.scrollHeight,
      root.clientHeight,
      "the scrolled chapter overflows the viewport",
    );
    assert.strictEqual(
      detectScrollContainer(viewDoc()!),
      root,
      "the content viewport is now the scroll container",
    );
    await waitFor(
      () => pill()?.getAttribute("data-flow-pill-state") === "running",
      "the pill to recover once the container appeared",
      5_000,
    );
    assert.equal(scroller.getStatus(tabID!), "running");
    assert.equal(
      pill()?.querySelector(".flow-pill-hint")?.textContent,
      "",
      "the paginated hint is gone",
    );
    root.scrollTop = 0;
    await waitFor(
      () => root.scrollTop > 20,
      "the real rAF loop to advance the real viewport",
      5_000,
    );
  });

  it("the run pauses and resumes on the scrolled chapter like a PDF", async function () {
    const root = viewDoc()!.scrollingElement as HTMLElement;
    scroller.pause(tabID!);
    assert.equal(scroller.getStatus(tabID!), "paused");
    const parked = root.scrollTop;
    await sleep(300);
    assert.equal(root.scrollTop, parked, "paused leaves the page still");
    scroller.resume(tabID!);
    await waitFor(
      () => root.scrollTop > parked,
      "resume to continue from the parked position",
      5_000,
    );
  });
});

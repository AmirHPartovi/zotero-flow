import { assert } from "chai";

/**
 * Shared plumbing for the live-reader suites (test/scroller-live*.test.ts):
 * structural views over the reader internals, the production scroller
 * surface, and the polling helper. The reader is reached the way the
 * plugin's own adapters reach it — `Zotero.Reader.open`, `reader._window`,
 * `reader._iframeWindow`, the view iframe nested under `#primary-view`.
 */

/** Structural views over the reader internals the suites touch. */
export interface LiveReader {
  tabID: string;
  itemID: number;
  _window: _ZoteroTypes.MainWindow;
  _iframeWindow: Window | null;
  _iframe?: Element;
}

/** The slice of Zotero.Flow.api.scroller the suites drive. */
export interface LiveScroller {
  start(tabID: string): boolean;
  pause(tabID: string): boolean;
  resume(tabID: string): boolean;
  stop(tabID: string): boolean;
  getStatus(tabID: string): string | null;
  getController(tabID: string): unknown | null;
}

export const liveScroller = (): LiveScroller =>
  (Zotero as unknown as { Flow: { api: { scroller: LiveScroller } } }).Flow.api
    .scroller;

/** Poll `probe` until it returns a truthy value (or fail with `label`). */
export async function waitFor<T>(
  probe: () => T | null | undefined | false,
  label: string,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      assert.fail(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Close a reader tab through the hosting window's tab strip (best effort). */
export function closeReaderTab(
  win: _ZoteroTypes.MainWindow,
  tabID: string,
): void {
  (
    win as Window & { Zotero_Tabs?: { close(ids: string[]): void } }
  ).Zotero_Tabs?.close([tabID]);
}

/** The view document the reader nests under #primary-view. */
export function viewDocumentOf(reader: LiveReader): Document | null {
  return (
    (
      reader._iframeWindow?.document.querySelector(
        "#primary-view iframe",
      ) as HTMLIFrameElement | null
    )?.contentDocument ?? null
  );
}

/** A minimal, valid multi-page PDF — one shared content stream. */
export function buildPdf(pages: number): Uint8Array {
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

export const LIVE_TEST_DIR = PathUtils.join(
  PathUtils.profileDir,
  "zotero-flow-live",
);

/** Structural view of the Zotero surfaces the suites use. */
export interface LiveZotero {
  Attachments: {
    importFromFile(options: {
      file: string;
      title: string;
      contentType?: string;
    }): Promise<{ id: number; eraseTx(): Promise<void> }>;
    importSnapshotFromFile?(options: {
      file: string;
      parentItemID: number;
      url: string;
      title: string;
      contentType: string;
      charset: string;
    }): Promise<{ id: number; eraseTx(): Promise<void> }>;
  };
  Reader: {
    open(itemID: number): Promise<LiveReader>;
    getByTabID(tabID: string): LiveReader | undefined;
  };
}

export const liveZotero = (): LiveZotero => Zotero as unknown as LiveZotero;

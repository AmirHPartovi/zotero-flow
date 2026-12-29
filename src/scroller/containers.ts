/**
 * Scroll-container detection (FR-10 / #15, AUTO-SCROLL.md §3.2): the
 * ordered, feature-detected selector candidates inside a reader's
 * iframe document, plus the "scrollable" predicate everything keys on —
 * computed `overflow-y` ∈ {auto, scroll, overlay} **and**
 * `scrollHeight > clientHeight`.
 *
 * Pure DOM logic — no Zotero APIs — so the acceptance suite drives it
 * against scratch iframe documents (the same shape production reads:
 * detection runs inside the reader's iframe, over any `Document`).
 * Nothing found → null: the caller degrades gracefully ("Auto-scroll
 * not available here", §3.2) instead of throwing.
 *
 * The candidate order is §3.2's table. The PDF rows are #15's scope;
 * the EPUB row lands with #18 — this function is the single place it
 * will grow, keeping the per-type knowledge out of the engine.
 */

/** §3.2's scrollable predicate (false for anything not laid out). */
export function isScrollable(element: Element | null): boolean {
  if (!element) {
    return false;
  }
  const doc = element.ownerDocument;
  if (!doc) {
    return false;
  }
  // The computed style needs the element's own view — a document
  // without one is not laid out, so nothing inside it scrolls. (The
  // Gecko-flavored typing returns a nullable declaration; a missing
  // style reads as "not scrollable".)
  const style = doc.defaultView?.getComputedStyle(element) ?? null;
  if (!style) {
    return false;
  }
  const overflowY = style.overflowY;
  if (
    overflowY !== "auto" &&
    overflowY !== "scroll" &&
    overflowY !== "overlay"
  ) {
    return false;
  }
  return element.scrollHeight > element.clientHeight;
}

/** The closest scrollable ancestor of `start` (§3.2's fallback walk). */
export function findScrollableAncestor(start: Element): Element | null {
  let ancestor = start.parentElement;
  while (ancestor) {
    if (isScrollable(ancestor)) {
      return ancestor;
    }
    ancestor = ancestor.parentElement;
  }
  return null;
}

/**
 * The document that hosts the scrollable view inside a reader document.
 *
 * Zotero's reader nests the actual view — pdf.js's `viewer.html`, the
 * EPUB or the snapshot — in an iframe under `#primary-view` (and a
 * second one under `#secondary-view` in split view), so `#viewerContainer`
 * and friends live one level below the reader's own document. The live
 * pass (test/scroller-live.test.ts) is what pinned this down: detection
 * on the reader document alone never finds a PDF container. A reader
 * that inlines its view (no nested iframe) yields its own document, so
 * the same detection keeps working there.
 */
export function resolveViewDocument(readerDoc: Document): {
  doc: Document;
  frame: Window | null;
} {
  const viewFrame = readerDoc.querySelector(
    "#primary-view iframe, #split-view iframe",
  ) as HTMLIFrameElement | null;
  const viewDoc = viewFrame?.contentDocument ?? null;
  if (viewDoc) {
    return { doc: viewDoc, frame: viewFrame?.contentWindow ?? null };
  }
  return { doc: readerDoc, frame: readerDoc.defaultView ?? null };
}

/**
 * The scroll container of a reader document (§3.2's ordered
 * candidates): PDF.js's `#viewerContainer`, then the closest
 * scrollable ancestor of `.pdfViewer`, then — the snapshot-style
 * documents #18 will formalize — the body/documentElement when the
 * document itself scrolls. Null when nothing scrollable is found.
 */
export function detectScrollContainer(doc: Document): Element | null {
  const viewer = doc.querySelector("#viewerContainer");
  if (isScrollable(viewer)) {
    return viewer;
  }
  const pages = doc.querySelector(".pdfViewer");
  if (pages) {
    const ancestor = findScrollableAncestor(pages);
    if (ancestor) {
      return ancestor;
    }
  }
  if (isScrollable(doc.body)) {
    return doc.body;
  }
  if (isScrollable(doc.documentElement)) {
    return doc.documentElement;
  }
  // Snapshot-style documents (#18): the viewport itself scrolls. The root
  // scroller's computed overflow-y reads "visible" even though the
  // document has a scroll range, so the predicate never names it — the
  // range is the proof.
  const root = doc.scrollingElement;
  if (root && root.scrollHeight > root.clientHeight) {
    return root;
  }
  return null;
}

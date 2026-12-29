import { getString } from "../utils/locale";
import { toggleScrollForTab, toggleScrollForWindow } from "./pill-manager";

/**
 * The reader-toolbar activation button (FR-10 / #16, §2.1): injected
 * into every reader's toolbar through the public
 * `Zotero.Reader.registerEventListener("renderToolbar", …)` hook —
 * the one public reader-API surface (ARCHITECTURE §5). One click
 * toggles that reader's auto-scroll.
 *
 * This module is the deliberately thin, defensive adapter: the
 * renderToolbar payload and the toolbar's DOM are reader internals
 * the CI suite cannot see (no reader opens in the smoke profile), so
 * every step is feature-detected, every failure degrades to a debug
 * log, and the button's behavior lands in the one place that *is*
 * tested — `toggleScrollForTab` / `toggleScrollForWindow` (the
 * manager's suite). The live pass (§4 checklist) tunes the host
 * candidates if a Zotero build shapes its reader toolbar differently.
 */

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const BUTTON_CLASS = "flow-reader-scroll-btn";

/** The renderToolbar handler — kept for the (feature-detected) unregister. */
let registeredHandler: ((event: unknown) => void) | null = null;

/** Structural view of the reader the event carries. */
interface ReaderLike {
  tabID?: string;
  _tabID?: string;
}

/** Ordered candidates for the toolbar row that hosts the button. */
function findToolbarHost(doc: Document): Element | null {
  const candidates = [
    "#reader-toolbar",
    ".toolbar",
    "#toolbar",
    ".toolbar-buttons",
  ];
  for (const selector of candidates) {
    const host = doc.querySelector(selector);
    if (host) {
      return host;
    }
  }
  return null;
}

/** The tab id of the reader the event carries (null = unresolvable). */
function readerTabID(reader: ReaderLike | undefined): string | null {
  if (typeof reader?.tabID === "string" && reader.tabID) {
    return reader.tabID;
  }
  if (typeof reader?._tabID === "string" && reader._tabID) {
    return reader._tabID;
  }
  return null;
}

function onRenderToolbar(event: unknown): void {
  try {
    const payload = event as { doc?: Document; reader?: ReaderLike };
    const doc = payload?.doc;
    if (!doc) {
      return;
    }
    // renderToolbar fires per reader render — never double-mount.
    if (doc.querySelector(`.${BUTTON_CLASS}`)) {
      return;
    }
    const host = findToolbarHost(doc);
    if (!host) {
      ztoolkit.log(
        "Reader toolbar host not found; the auto-scroll button skips this reader",
      );
      return;
    }
    const button = doc.createElementNS(XHTML_NS, "button") as HTMLElement;
    button.className = BUTTON_CLASS;
    const label = getString("scroll-toolbar-button");
    button.title = label;
    button.setAttribute("aria-label", label);
    // The reader document does not load our stylesheet — the glyph is
    // inline SVG and the chrome is inline styles, self-contained.
    button.setAttribute(
      "style",
      [
        "display:inline-flex",
        "align-items:center",
        "justify-content:center",
        "width:28px",
        "height:28px",
        "padding:0",
        "border:0",
        "border-radius:6px",
        "background:transparent",
        "color:inherit",
        "cursor:pointer",
      ].join(";"),
    );
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" ' +
      'style="pointer-events:none">' +
      '<path d="M5.5 5l6.5 6.5L18.5 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M5.5 12l6.5 6.5L18.5 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      "</svg>";
    const reader = payload?.reader;
    button.addEventListener("click", () => {
      const win = doc.defaultView as _ZoteroTypes.MainWindow | null;
      if (!win) {
        return;
      }
      const tabID = readerTabID(reader);
      if (tabID) {
        toggleScrollForTab(win, tabID);
      } else {
        // The reader did not expose its tab — the window's active tab
        // is the reader whose toolbar was clicked.
        toggleScrollForWindow(win);
      }
    });
    host.append(button);
  } catch (error) {
    // A differently-shaped reader build — the rest of the plugin is
    // untouched; the shortcut and the pill keep auto-scroll reachable.
    ztoolkit.log(`Reader toolbar button failed: ${String(error)}`);
  }
}

/**
 * Register the renderToolbar listener (onStartup). Idempotent — a
 * disable/enable cycle in one Zotero session never stacks handlers
 * where the unregister exists; where it does not, the guard keeps the
 * already-registered one.
 */
export function registerReaderToolbarButton(): void {
  if (registeredHandler) {
    return;
  }
  const reader = (
    Zotero as unknown as {
      Reader?: {
        registerEventListener?: (
          event: string,
          handler: (event: unknown) => void,
        ) => void;
      };
    }
  ).Reader;
  if (typeof reader?.registerEventListener !== "function") {
    ztoolkit.log("Reader event API absent; the toolbar button is skipped");
    return;
  }
  try {
    reader.registerEventListener("renderToolbar", onRenderToolbar);
    registeredHandler = onRenderToolbar;
  } catch (error) {
    ztoolkit.log(`Reader toolbar registration failed: ${String(error)}`);
  }
}

/** Unregister (shutdown path) — feature-detected, best-effort. */
export function unregisterReaderToolbarButton(): void {
  if (!registeredHandler) {
    return;
  }
  try {
    (
      Zotero as unknown as {
        Reader?: {
          unregisterEventListener?: (
            event: string,
            handler: (event: unknown) => void,
          ) => void;
        };
      }
    ).Reader?.unregisterEventListener?.("renderToolbar", registeredHandler);
  } catch {
    // No public unregister on this Zotero — the handler's own guards
    // keep a stale registration inert after a plugin update.
  }
  registeredHandler = null;
}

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
 * renderToolbar payload and the toolbar's DOM are reader internals,
 * so every step is feature-detected, every failure degrades to a debug
 * log, and the button's behavior lands in the one place that is
 * unit-tested — `toggleScrollForTab` / `toggleScrollForWindow` (the
 * manager's suite). The live-reader suite (`test/scroller-live.test.ts`)
 * verifies the mount and the click against Zotero's real reader on
 * every CI run; the fallback host candidates cover a build without the
 * official slot.
 *
 * What the event really carries (Zotero's `reader.js` + the reader's
 * `CustomSections`): `doc` is the reader iframe's own document — its
 * `defaultView` is the iframe window, never a main window — and
 * `append(node)` is the official slot: it wraps the nodes in a
 * `.section` inside the toolbar's end group and is re-issued on every
 * toolbar render (the slot is cleared first), so the handler appends
 * a fresh button every time instead of guarding against double mounts.
 * The chrome window that hosts the reader tab — the window whose scroll
 * UI the manager registered — is `reader._window`.
 */

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const BUTTON_CLASS = "flow-reader-scroll-btn";

/** The renderToolbar handler — kept for the (feature-detected) unregister. */
let registeredHandler: ((event: unknown) => void) | null = null;

/** Structural view of the reader the event carries. */
interface ReaderLike {
  tabID?: string;
  _tabID?: string;
  /** The main (chrome) window hosting this reader tab — `ReaderInstance._window`. */
  _window?: _ZoteroTypes.MainWindow;
}

/** Structural view of the renderToolbar payload. */
interface RenderToolbarEvent {
  doc?: Document;
  reader?: ReaderLike;
  /** The official injection slot (absent on a reshaped build). */
  append?: (...nodes: Element[]) => void;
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
    const payload = event as RenderToolbarEvent;
    const doc = payload?.doc;
    if (!doc) {
      return;
    }
    // The official slot re-renders per toolbar render (its container is
    // cleared first), so a fresh button is appended every time; the
    // double-mount guard only protects the fallback path below.
    if (
      typeof payload.append !== "function" &&
      doc.querySelector(`.${BUTTON_CLASS}`)
    ) {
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
    const reader = payload.reader;
    button.addEventListener("click", () => {
      // The event's doc is the reader iframe's document — its
      // defaultView is the iframe window, which is never a key in the
      // manager's per-window map. The hosting chrome window is the
      // reader instance's own `_window` (the window the manager
      // registered its scroll UI for).
      const win = reader?._window ?? null;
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
    if (typeof payload.append === "function") {
      payload.append(button);
      return;
    }
    // A build without the append slot: fall back to the toolbar row.
    const host = findToolbarHost(doc);
    if (!host) {
      ztoolkit.log(
        "Reader toolbar host not found; the auto-scroll button skips this reader",
      );
      return;
    }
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
          pluginID?: string,
        ) => void;
      };
    }
  ).Reader;
  if (typeof reader?.registerEventListener !== "function") {
    ztoolkit.log("Reader event API absent; the toolbar button is skipped");
    return;
  }
  try {
    // The plugin id lets Zotero drop the listener on plugin shutdown
    // (Reader._unregisterEventListenerByPluginID) — belt and braces
    // next to our own unregister below.
    reader.registerEventListener(
      "renderToolbar",
      onRenderToolbar,
      addon.data.config.addonID,
    );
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

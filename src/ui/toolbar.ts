import { config } from "../../package.json";
import { getString } from "../utils/locale";

const BUTTON_ID = `${config.addonRef}-toolbar-button`;

/** Track injected buttons per window so we can clean them up on shutdown */
const _buttons = new Map<Window, Element>();

/**
 * Register the placeholder toolbar button in a main window (P0).
 * Idle state only — the countdown chip & timer popover land with #6 (FR-2).
 */
export function registerToolbarButton(win: _ZoteroTypes.MainWindow): void {
  const doc = win.document;

  // Don't inject twice
  if (doc.getElementById(BUTTON_ID)) {
    return;
  }

  const host =
    doc.getElementById("zotero-pq-buttons") ||
    doc.getElementById("zotero-tabs-toolbar");
  if (!host) {
    ztoolkit.log("Main window toolbar not found; skipping toolbar button.");
    return;
  }

  const button = createToolbarButton(doc);
  if (!button) {
    ztoolkit.log("createXULElement unavailable; skipping toolbar button.");
    return;
  }
  host.appendChild(button);
  _buttons.set(win, button);
}

/** Remove the button from one window (onMainWindowUnload) */
export function unregisterToolbarButton(win: Window): void {
  const button = _buttons.get(win);
  if (button) {
    button.remove();
    _buttons.delete(win);
  }
}

/** Remove buttons from all windows (onShutdown) */
export function unregisterAllToolbarButtons(): void {
  for (const [win] of _buttons) {
    unregisterToolbarButton(win);
  }
}

function createToolbarButton(doc: Document): Element | null {
  const createXULElement = (
    doc as Document & {
      createXULElement?: (name: string) => Element;
    }
  ).createXULElement;
  if (typeof createXULElement !== "function") {
    return null;
  }

  const button = createXULElement.call(doc, "toolbarbutton");
  button.id = BUTTON_ID;
  button.classList.add("zotero-tb-button");
  button.setAttribute("tooltiptext", getString("toolbar-tooltip"));
  button.setAttribute("aria-label", getString("toolbar-tooltip"));
  button.setAttribute("tabindex", "-1");
  button.setAttribute(
    "style",
    [
      "-moz-context-properties: fill, stroke;",
      "fill: currentColor;",
      "stroke: currentColor;",
      `list-style-image: url("chrome://${config.addonRef}/content/icons/icon.svg");`,
    ].join(" "),
  );

  // Placeholder only (P0): no timer logic yet.
  button.addEventListener("command", () => {
    ztoolkit.log("Toolbar button clicked — timer arrives in Phase 1 (#5, #6).");
  });

  return button;
}

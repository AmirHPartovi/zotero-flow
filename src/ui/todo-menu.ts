/**
 * The `⋯` menu every To-Do surface shares (FR-17 / #85): a small
 * `role="menu"` popup under its anchor button — arrow keys walk it,
 * Escape closes it and returns focus to the button, a click outside
 * closes it, Tab leaves it for the next control. Pure DOM; the caller
 * owns what the entries do.
 */

export interface MenuEntry {
  /** The id handed back on select. */
  id: string;
  label: string;
  disabled?: boolean;
  /** A destructive entry: the danger color. */
  danger?: boolean;
}

import { pushEscapeHandler } from "./escape-stack";

export interface MenuOptions {
  doc: Document;
  /** The button the menu opens under (and returns focus to). */
  anchor: HTMLElement;
  entries: readonly MenuEntry[];
  onSelect: (id: string) => void;
  /** Where the popup is appended (default: the document element). */
  container?: HTMLElement;
}

const XHTML_NS = "http://www.w3.org/1999/xhtml";

/** Open a menu; returns its close function. A menu with no enabled entry does not open. */
export function openMenu(options: MenuOptions): () => void {
  const { doc, anchor, entries, onSelect } = options;
  if (!entries.some((entry) => !entry.disabled)) {
    return () => undefined;
  }
  const menu = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  menu.className = "flow-menu";
  menu.setAttribute("role", "menu");
  for (const entry of entries) {
    const item = doc.createElementNS(XHTML_NS, "button") as HTMLButtonElement;
    item.className = "flow-menu-item";
    item.setAttribute("type", "button");
    item.setAttribute("role", "menuitem");
    item.setAttribute("data-flow-menu-id", entry.id);
    if (entry.disabled) {
      item.disabled = true;
      item.setAttribute("aria-disabled", "true");
    }
    if (entry.danger) {
      item.setAttribute("data-flow-danger", "true");
    }
    item.append(doc.createTextNode(entry.label));
    item.addEventListener("click", () => {
      if (item.disabled) {
        return;
      }
      close(true);
      onSelect(entry.id);
    });
    menu.append(item);
  }
  (options.container ?? doc.documentElement)!.append(menu);

  // Position: under the anchor, flipped above when the viewport ends
  // first, kept clear of the right edge.
  const anchorRect = anchor.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let left = anchorRect.right - menuRect.width;
  const viewport = doc.defaultView!;
  left = Math.max(8, Math.min(left, viewport.innerWidth - menuRect.width - 8));
  let top = anchorRect.bottom + 4;
  if (top + menuRect.height > viewport.innerHeight - 8) {
    top = Math.max(8, anchorRect.top - menuRect.height - 4);
  }
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  anchor.setAttribute("aria-expanded", "true");

  const items = [
    ...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  ];
  const focusAt = (index: number): void => {
    const item = items[(index + items.length) % items.length];
    item?.focus();
  };

  function onKeydown(event: KeyboardEvent): void {
    const current = items.indexOf(doc.activeElement as HTMLButtonElement);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        event.stopPropagation();
        focusAt(current + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        event.stopPropagation();
        focusAt(current - 1);
        break;
      case "Home":
        event.preventDefault();
        event.stopPropagation();
        focusAt(0);
        break;
      case "End":
        event.preventDefault();
        event.stopPropagation();
        focusAt(items.length - 1);
        break;
      case "Tab":
        // Leave the menu for the next control after its anchor.
        close(true);
        break;
      default:
        break;
    }
  }

  function onPointerdown(event: Event): void {
    if (event.target instanceof Node && !menu.contains(event.target)) {
      close(false);
    }
  }

  /** `restoreFocus` false keeps focus where the next surface wants it. */
  function close(restoreFocus: boolean): void {
    menu.remove();
    doc.removeEventListener("keydown", onKeydown, true);
    doc.removeEventListener("pointerdown", onPointerdown, true);
    anchor.removeAttribute("aria-expanded");
    if (restoreFocus && anchor.isConnected) {
      anchor.focus();
    }
    unstackEscape();
  }

  // Document-level capture: a key or press inside the menu reaches the
  // menu's own listeners first, and the window's Escape handlers never
  // see a key the menu consumed.
  // Escape is the host's to dispatch (the escape stack): this menu is
  // the topmost surface until it closes, so it closes first.
  const unstackEscape = pushEscapeHandler(() => close(false));
  doc.addEventListener("keydown", onKeydown, true);
  doc.addEventListener("pointerdown", onPointerdown, true);
  focusAt(0);
  return () => close(false);
}

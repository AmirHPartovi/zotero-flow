import { getString } from "../utils/locale";

/**
 * The preference pane's Session tags section (FR-9 / #65, UI-UX-DESIGN
 * §2.7): the door into the tag manager. Tags are global — the ones
 * typed in the timer and the ones sessions already wear — and they are
 * managed on the popover's own "Session tags" page
 * (`src/ui/tagview.ts`), not here: the pane keeps the hint and the one
 * button that opens that page in this window's popover, anchored at its
 * chip. One list, one manager; the pane only points at it.
 *
 * The markup carries the button under `data-flow-tag-action="manage"`;
 * binding is idempotent per root.
 */
export function bindTagSection(root: Element, openManager: () => void): void {
  const button = root.querySelector('[data-flow-tag-action="manage"]');
  if (!button || button.hasAttribute("data-flow-tag-ready")) {
    return;
  }
  button.setAttribute("data-flow-tag-ready", "true");
  button.setAttribute("label", getString("prefpane-tag-manage"));
  button.addEventListener("command", openManager);
}

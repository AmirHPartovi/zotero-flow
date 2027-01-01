/**
 * The overlay's Escape order (FR-17 / #87): the To-Do window's host
 * owns the window-level Escape (it closes the overlay), but a surface
 * opened inside it — a `⋯` menu, the card form, the archived list, an
 * inline name field — must close first and never the window behind
 * it. Every such surface pushes its own close onto this stack; the
 * host asks `consumeEscape()` before it closes anything, so the
 * topmost surface always wins and the window's own listener is the
 * only one the document carries.
 */

export type EscapeHandler = () => void;

const stack: EscapeHandler[] = [];

/** Stack a surface's close; the returned function unstacks it (on any close). */
export function pushEscapeHandler(handler: EscapeHandler): () => void {
  stack.push(handler);
  return () => {
    const index = stack.indexOf(handler);
    if (index >= 0) {
      stack.splice(index, 1);
    }
  };
}

/** Run the topmost close. False when nothing was stacked. */
export function consumeEscape(): boolean {
  const top = stack.pop();
  if (top === undefined) {
    return false;
  }
  top();
  return true;
}

/** Whether any surface is stacked (the host's focus trap stays off then). */
export function hasEscapeHandlers(): boolean {
  return stack.length > 0;
}

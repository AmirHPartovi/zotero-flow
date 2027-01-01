/**
 * The board's drag and drop (FR-17 / #90, UI-UX-DESIGN §2.9): one
 * pointer-based mechanism for both kinds of move — a card by its body,
 * a column by its header — on the pill's `pointerdown → pointermove →
 * pointerup` path (#16). A 4 px lift threshold keeps a click a click
 * (it still opens the card); past it a ghost follows the pointer and a
 * 2 px accent indicator marks the slot the drop would take. Escape
 * cancels mid-drag and leaves everything where it was; a release
 * outside any target changes nothing. The drop itself is the model's —
 * this module only reports where the pointer let go.
 *
 * Reduced motion needs no special case here: the ghost has no
 * transition, and the settle after the re-render is CSS's business.
 */

export interface TodoDndHandlers {
  onMoveCard(cardId: string, toColumnId: string, toIndex: number): void;
  onMoveColumn(columnId: string, toIndex: number): void;
}

/**
 * The cards whose latest pointerup ended a drag: the browser raises a
 * `click` on the element right after, and that click must not open the
 * card. Kept by id at module level because the board re-renders between
 * the drop and that click; the view asks `takeSuppressedClick` first.
 */
const suppressedClicks = new Set<string>();

/** Whether the card's next click is the one a finished drag raised. */
export function takeSuppressedClick(cardId: string): boolean {
  return suppressedClicks.delete(cardId);
}

/** Past this many pixels the press becomes a drag. */
const LIFT_THRESHOLD = 4;
/** The row scrolls when the pointer comes this close to its edge. */
const EDGE = 28;
const EDGE_STEP = 10;

interface Press {
  kind: "card" | "column";
  id: string;
  el: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
}

interface Drag {
  press: Press;
  ghost: HTMLElement;
  indicator: HTMLElement;
  /** The slot the indicator currently marks (null = nowhere). */
  target: { columnId: string; index: number } | null;
}

/**
 * Attach to the columns row. Returns the detach function (the view
 * calls it before every re-render).
 */
export function attachTodoDnd(
  row: HTMLElement,
  doc: Document,
  handlers: TodoDndHandlers,
): () => void {
  let press: Press | null = null;
  let drag: Drag | null = null;
  let suppressClick = false;

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || press || drag) {
      return;
    }
    const target = event.target as Element | null;
    if (!target || target.closest("button:not([data-flow-card])")) {
      return; // a menu button, the add-card row, a form control
    }
    const card = target.closest("[data-flow-card]") as HTMLElement | null;
    const header = card
      ? null
      : (target.closest("[data-flow-column-header]") as HTMLElement | null);
    if (!card && !header) {
      return;
    }
    const el =
      card ??
      (header!.closest("[data-flow-column]") as HTMLElement | null) ??
      null;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    press = {
      kind: card ? "card" : "column",
      id: card ? card.dataset.flowCard! : el.dataset.flowColumn!,
      el,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };
    try {
      el.setPointerCapture(event.pointerId);
    } catch {
      // Capture is a convenience; the document listeners still see the move.
    }
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("pointercancel", onCancel);
  }

  function onPointerMove(event: PointerEvent): void {
    if (!press) {
      return;
    }
    if (!drag) {
      if (
        Math.hypot(event.clientX - press.startX, event.clientY - press.startY) <
        LIFT_THRESHOLD
      ) {
        return;
      }
      drag = beginDrag(press, event);
    }
    event.preventDefault();
    moveGhost(drag, event.clientX, event.clientY);
    drag.target = updateIndicator(drag, event.clientX, event.clientY);
    autoScroll(row, event.clientX);
  }

  function onPointerUp(): void {
    if (!press) {
      return;
    }
    const finished = drag;
    const source = press;
    release(source);
    if (!finished || !finished.target) {
      return;
    }
    suppressClick = true;
    const { columnId, index } = finished.target;
    if (source.kind === "card") {
      suppressedClicks.add(source.id);
      handlers.onMoveCard(source.id, columnId, index);
    } else {
      handlers.onMoveColumn(source.id, index);
    }
  }

  function onCancel(): void {
    if (press) {
      release(press);
    }
  }

  /** Tear the drag down; `keep` leaves the ghost for the caller to remove. */
  function release(source: Press): void {
    source.el.removeEventListener("pointermove", onPointerMove);
    source.el.removeEventListener("pointerup", onPointerUp);
    source.el.removeEventListener("pointercancel", onCancel);
    try {
      if (source.el.hasPointerCapture(source.pointerId)) {
        source.el.releasePointerCapture(source.pointerId);
      }
    } catch {
      // Already gone.
    }
    if (drag) {
      drag.ghost.remove();
      drag.indicator.remove();
      drag.press.el.classList.remove("flow-todo-dragging");
      row.classList.remove("flow-todo-dnd-active");
      for (const column of row.querySelectorAll("[data-flow-drop-target]")) {
        column.removeAttribute("data-flow-drop-target");
      }
    }
    drag = null;
    press = null;
  }

  function beginDrag(source: Press, event: PointerEvent): Drag {
    const rect = source.el.getBoundingClientRect();
    const ghost = source.el.cloneNode(true) as HTMLElement;
    ghost.className = `${source.el.className} flow-todo-ghost`;
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghost.style.left = `${event.clientX - source.offsetX}px`;
    ghost.style.top = `${event.clientY - source.offsetY}px`;
    ghost.removeAttribute("data-flow-card");
    doc.documentElement!.append(ghost);
    const indicator = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    indicator.className =
      source.kind === "card"
        ? "flow-todo-drop-indicator"
        : "flow-todo-drop-indicator-column";
    indicator.setAttribute("aria-hidden", "true");
    source.el.classList.add("flow-todo-dragging");
    row.classList.add("flow-todo-dnd-active");
    row.setAttribute("data-flow-dnd", source.kind);
    return { press: source, ghost, indicator, target: null };
  }

  function moveGhost(d: Drag, x: number, y: number): void {
    d.ghost.style.left = `${x - d.press.offsetX}px`;
    d.ghost.style.top = `${y - d.press.offsetY}px`;
  }

  /**
   * Place the indicator for the pointer position and return the slot it
   * marks — or null when the pointer is outside every target.
   */
  function updateIndicator(
    d: Drag,
    x: number,
    y: number,
  ): { columnId: string; index: number } | null {
    const columns = (
      [...row.querySelectorAll("[data-flow-column]")] as HTMLElement[]
    ).filter((el) => el !== d.press.el && el.dataset.flowColumn);
    const rowRect = row.getBoundingClientRect();
    if (x < rowRect.left - 8 || x > rowRect.right + 8) {
      d.indicator.remove();
      for (const column of columns) {
        column.removeAttribute("data-flow-drop-target");
      }
      return null;
    }
    if (d.press.kind === "column") {
      // The insertion slot among the other columns: before the first
      // column whose middle the pointer has passed, else at the end.
      let index = 0;
      let before: HTMLElement | null = null;
      for (const column of columns) {
        const rect = column.getBoundingClientRect();
        if (x < rect.left + rect.width / 2) {
          before = column;
          break;
        }
        index += 1;
      }
      row.insertBefore(d.indicator, before);
      return { columnId: "", index };
    }
    const target = columns.find((column) => {
      const rect = column.getBoundingClientRect();
      return x >= rect.left && x <= rect.right;
    });
    for (const column of columns) {
      if (column === target) {
        column.setAttribute("data-flow-drop-target", "true");
      } else {
        column.removeAttribute("data-flow-drop-target");
      }
    }
    const cards = target?.querySelector("[data-flow-cards]") as
      HTMLElement | null | undefined;
    if (!target || !cards) {
      d.indicator.remove();
      return null;
    }
    const siblings = (
      [...cards.querySelectorAll(":scope > [data-flow-card]")] as HTMLElement[]
    ).filter((el) => el !== d.press.el);
    let index = 0;
    let before: HTMLElement | null = null;
    for (const card of siblings) {
      const rect = card.getBoundingClientRect();
      if (y < rect.top + rect.height / 2) {
        before = card;
        break;
      }
      index += 1;
    }
    cards.insertBefore(d.indicator, before);
    return { columnId: target.dataset.flowColumn!, index };
  }

  function autoScroll(container: HTMLElement, x: number): void {
    const rect = container.getBoundingClientRect();
    if (x < rect.left + EDGE) {
      container.scrollLeft -= EDGE_STEP;
    } else if (x > rect.right - EDGE) {
      container.scrollLeft += EDGE_STEP;
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape" && drag) {
      event.preventDefault();
      event.stopPropagation();
      release(drag.press);
    }
  }

  /** Swallow the click a finished drag would raise on its own element. */
  function onClickCapture(event: Event): void {
    if (suppressClick) {
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }

  row.addEventListener("pointerdown", onPointerDown);
  row.addEventListener("click", onClickCapture, true);
  doc.addEventListener("keydown", onKeydown, true);
  return () => {
    if (press) {
      release(press);
    }
    row.removeEventListener("pointerdown", onPointerDown);
    row.removeEventListener("click", onClickCapture, true);
    doc.removeEventListener("keydown", onKeydown, true);
  };
}

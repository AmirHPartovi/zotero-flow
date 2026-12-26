import { getString } from "../utils/locale";
import { htmlEl, icon } from "./dom";

const TOAST_CLASS = "flow-toast";
/** Matches the fade-out animation in styles.css. */
const CLOSE_ANIMATION_MS = 180;

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  win: _ZoteroTypes.MainWindow;
  /** Heading line, e.g. "Focus complete". */
  title: string;
  /** Body line, e.g. "Nice work. Take a break." */
  body: string;
  /** Primary action button (FR-3 notification actions). */
  action?: ToastAction;
  /** Auto-dismiss delay — FR-3 default 6 s. */
  autoDismissMs?: number;
}

export interface ToastController {
  readonly element: HTMLElement;
  /** Stop the timer, animate out and remove the element. Idempotent. */
  close(): void;
}

/**
 * One live toast per window (interval ends are minutes apart — a second
 * toast would only cover the first).
 */
const activeToasts = new Map<Window, ToastController>();

/**
 * The FR-3 interval-end toast (UI-UX-DESIGN.md §3): slides in 8 px from
 * the bottom-right, auto-dismisses after 6 s and carries one action.
 * `role="status"` makes it a polite live region, and it never takes
 * focus — the user stays wherever they were working.
 */
export function showFlowToast(options: ToastOptions): ToastController {
  const { win, title, body, action, autoDismissMs = 6000 } = options;
  const doc = win.document;
  activeToasts.get(win)?.close();

  const root = htmlEl(doc, "div", {
    class: TOAST_CLASS,
    role: "status",
    "aria-live": "polite",
  });
  const content = htmlEl(
    doc,
    "div",
    { class: "flow-toast-content" },
    htmlEl(doc, "strong", { class: "flow-toast-title" }, title),
    htmlEl(doc, "span", { class: "flow-toast-body" }, body),
  );

  let closed = false;
  let dismissTimer: number | null = win.setTimeout(
    () => toast.close(),
    autoDismissMs,
  );

  const toast: ToastController = {
    element: root,
    close: (): void => {
      if (closed) {
        return;
      }
      closed = true;
      if (dismissTimer !== null) {
        win.clearTimeout(dismissTimer);
        dismissTimer = null;
      }
      root.setAttribute("data-flow-closing", "true");
      win.setTimeout(() => {
        root.remove();
        if (activeToasts.get(win)?.element === root) {
          activeToasts.delete(win);
        }
      }, CLOSE_ANIMATION_MS);
    },
  };

  if (action) {
    const actionButton = htmlEl(
      doc,
      "button",
      { class: "flow-toast-action", type: "button" },
      action.label,
    );
    actionButton.addEventListener("click", () => {
      action.onClick();
      toast.close();
    });
    root.append(content, actionButton);
  } else {
    root.append(content);
  }

  const closeButton = htmlEl(doc, "button", {
    class: "flow-toast-close",
    type: "button",
    "aria-label": getString("toast-close"),
    title: getString("toast-close"),
  });
  closeButton.append(icon(doc, "close", 16));
  closeButton.addEventListener("click", () => toast.close());
  root.append(closeButton);

  doc.documentElement!.append(root);
  activeToasts.set(win, toast);
  return toast;
}

/** Close the window's live toast, if any (test/teardown helper). */
export function closeFlowToast(win: Window): void {
  activeToasts.get(win)?.close();
}

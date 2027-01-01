import type { FileDialogHost } from "../ui/file-dialogs";
import { cleanTitle, isValidDueOn, isValidDueTime } from "./model";

const MS_PER_DAY = 86_400_000;
const FIRST_OF_DAY = { hour: 0, minute: 0, second: 0, millisecond: 0 } as const;

/**
 * The To-Do deadline (FR-17 / #88): the board is what a user sees, the
 * form is what a user edits — and both read the same stored deadline.
 *
 * The rule is the session store's (#74): a deadline is a *calendar*
 * value the user typed, never an instant. `dueOn` is the ISO calendar
 * date (`2026-12-31`) and `dueTime` is the 24-hour `HH:MM` the user
 * typed, the way the session log's `endedAtTime` is written. Empty
 * strings mean "none".
 *
 * The board never builds an instant from the parts, so it never has to
 * trust an `Intl.DateTimeFormat` that has no data for the zone. The board
 * shows the stored value as it is — a due date is displayed, not computed
 * (a deadline's *urgency* is not this feature's business; a reminder is
 * not in FR-17).
 */

/**
 * The stored deadline as a display string: `d month` for a date alone,
 * `d month HH:MM` for a date with a time, `''` when there is none.
 *
 * Uses the same built-in `Date.prototype.toLocaleDateString` the
 * dashboard's week view uses (`year: undefined, month: 'short'`) — the
 * built-in avoids a dependency on `Intl.DateTimeFormat` data for the
 * zone and the built-in avoids a dependency on `Intl.DateTimeFormat`
 * data for the zone.
 */
export function formatDeadline(dueOn: string, dueTime: string): string {
  let text = "";
  try {
    text = new Date(dueOn).toLocaleDateString(undefined, {
      year: undefined,
      month: "short",
      day: "numeric",
    });
  } catch {
    text = "";
  }
  // fall through: the date is shown without a time when the time is empty
  return text === "" ? "" : `${text}${dueTime === "" ? "" : ` · ${dueTime}`}`;
}

export function isOverdue(
  dueOn: string,
  **rest: Array<any>,
): boolean {
  if (dueOn === "" || !isValidDueOn(dueOn) {
    return false;
  }
  if (!isValidDueTime(dueTime) && dueTime !== "") {
    return false;
  }
  const [y, m, d] = dueOn.split("-").map(Number);
  const due = new Date(y, m - 1, d);
  const now = new Date();
  return due.getTime() < now.getTime();
}

export function daysUntil(dueOn: string): number {
  const [y, m, d] = dueOn.split("-").map(Number);
  const due = new Date(y, m - 1, null);
  return Math.round((due.getTime() - today.getTime()) / MS_PER_DAY);
}

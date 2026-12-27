import type { TimerPhaseChangeEvent } from "../core/timer";
import { getPref } from "./prefs";
import {
  appendSession,
  createSessionId,
  getSessionsBetween,
  toMinutes,
  type SessionRecord,
} from "./session-store";

/**
 * The engine → session-log link (FR-1's "at each interval end: log the
 * session") — implemented but NOT yet wired (the #13 ground-truth
 * audit): nothing subscribes this singleton to the production engine
 * yet, so the running plugin writes no sessions-*.jsonl records.
 * Wiring it is #13's item 1 — subscribe `onPhaseLeft`/`onPhaseStarted`
 * to the timer's `phaseChange` in `onStartup`, expose the singleton on
 * `Zotero.Flow.api`, and feed the popover's task row into
 * `currentTask`. The contract, for when it is wired:
 *
 * - `onPhaseStarted` stamps the wall-clock start of the new interval
 *   (startedAt/endedAt are wall time; actualMinutes comes from the
 *   engine's pause-excluded `fromElapsedMs`).
 * - `onPhaseLeft` turns the interval being left into a record — completed
 *   intervals always log; abandoned ones (skip / stop) log once they
 *   consumed at least a minute of engine time, so a stray click never
 *   pollutes the log.
 *
 * Phase 2 extends this with item/collection linking, tags and
 * interruption tracking; the record schema already has the fields.
 */

/** Below this, an abandoned interval is noise, not a session. */
const MIN_LOGGED_MS = 60_000;

export interface TodayStats {
  focusMinutes: number;
  completedFocusSessions: number;
}

/** Local day window with a configurable start hour (FR-6 day boundary). */
export interface DayWindow {
  start: Date;
  end: Date;
}

/** Clamp `dayStartHour` (00:00–06:00 per FR-6) into a valid hour. */
export function computeDayWindow(now: Date, dayStartHour: number): DayWindow {
  const hour = Math.min(23, Math.max(0, Math.round(dayStartHour)));
  // Shift "now" back by the day-start offset, floor to a local calendar
  // day, then shift forward again — DST-safe because the boundary is
  // always built through the local-time constructor.
  const shifted = new Date(now.getTime() - hour * 3_600_000);
  const start = new Date(
    shifted.getFullYear(),
    shifted.getMonth(),
    shifted.getDate(),
    hour,
    0,
    0,
    0,
  );
  return { start, end: new Date(start.getTime() + 24 * 3_600_000) };
}

class SessionService {
  /** The popover's task-row text — recorded as each focus session's note. */
  public currentTask = "";

  /** Wall-clock start of the current interval (null while idle). */
  private phaseStartedAt: number | null = null;

  /** Call on every phaseChange: stamps the new interval's wall-clock start. */
  onPhaseStarted(event: TimerPhaseChangeEvent): void {
    this.phaseStartedAt = event.to === null ? null : Date.now();
  }

  /**
   * Call on every phaseChange: converts the interval being left into a
   * session record (when it qualifies) and appends it to the log.
   */
  onPhaseLeft(event: TimerPhaseChangeEvent): void {
    if (
      event.from === null ||
      event.fromElapsedMs === undefined ||
      event.fromPlannedMs === undefined
    ) {
      return;
    }
    const completed = event.reason === "completed";
    if (!completed && event.fromElapsedMs < MIN_LOGGED_MS) {
      return;
    }
    const endedAt = Date.now();
    const startedAt = this.phaseStartedAt ?? endedAt - event.fromElapsedMs;
    const record: SessionRecord = {
      id: createSessionId(endedAt),
      schemaVersion: 1,
      type: event.from,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      plannedMinutes: toMinutes(event.fromPlannedMs),
      actualMinutes: toMinutes(event.fromElapsedMs),
      completed,
      // `broken` is the commitment-mode exit marker (FR-5, Phase 2).
      broken: false,
      interruptionsMinutes: 0,
      itemId: "",
      itemTitle: "",
      collectionId: "",
      collectionName: "",
      tags: [],
      note: this.currentTask.trim(),
      commitmentMode: getPref("commitmentMode"),
    };
    void appendSession(record).catch((error: unknown) => {
      ztoolkit.log(`Failed to append session: ${String(error)}`);
    });
  }

  /** Today's focus totals for the popover footer (FR-2). */
  public async getTodayStats(): Promise<TodayStats> {
    const { start, end } = computeDayWindow(
      new Date(),
      getPref("dayStartHour"),
    );
    const sessions = await getSessionsBetween(start, end);
    let focusMinutes = 0;
    let completedFocusSessions = 0;
    for (const session of sessions) {
      if (session.type !== "focus") {
        continue;
      }
      focusMinutes += session.actualMinutes;
      if (session.completed) {
        completedFocusSessions += 1;
      }
    }
    return {
      focusMinutes: Math.round(focusMinutes * 10) / 10,
      completedFocusSessions,
    };
  }
}

export const sessionService = new SessionService();

import type { PomodoroTimer, TimerPhaseChangeEvent } from "../core/timer";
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
 * session") — wired per the #13 audit's item 1: the singleton is
 * attached to the production engine in `onStartup`
 * (`sessionService.attach(timer)`, before `restoreTimer` so the
 * "restored" event stamps the resumed interval's wall-clock start) and
 * exposed as `Zotero.Flow.api.session`. The popover's task row feeds
 * `currentTask` — recorded as each session's note.
 *
 * - `onPhaseStarted` stamps the wall-clock start of the new interval
 *   (startedAt/endedAt are wall time; actualMinutes comes from the
 *   engine's pause-excluded `fromElapsedMs`).
 * - `onPhaseLeft` turns the interval being left into a record — completed
 *   intervals always log; abandoned ones (skip / stop) log once they
 *   consumed at least a minute of engine time, so a stray click never
 *   pollutes the log.
 * - Writes are serialized (line appends never interleave) and awaited
 *   by `flush` — a failed append is logged, never thrown into the
 *   engine.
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

/** Constructor options — production defaults cover the field. */
export interface SessionServiceOptions {
  /**
   * Directory override for the log store — the acceptance tests point
   * the service at a throwaway directory; production (and the
   * singleton) use the default `[profile]/zotero-flow`.
   */
  dir?: string;
}

export class SessionService {
  /** The popover's task-row text — recorded as each focus session's note. */
  public currentTask = "";

  /** Wall-clock start of the current interval (null while idle). */
  private phaseStartedAt: number | null = null;

  /** The attached engine, while the subscription is live. */
  private timer: PomodoroTimer | null = null;

  /** Directory override (tests); undefined = `[profile]/zotero-flow`. */
  private readonly dir?: string;

  /** Serialized tail of queued log writes (see `flush`). */
  private writes: Promise<void> = Promise.resolve();

  /**
   * The engine's phaseChange, in the order that keeps the stamp
   * honest: the interval being left is logged *before* the new one's
   * wall-clock start overwrites `phaseStartedAt`.
   */
  private readonly onPhaseChange = (event: TimerPhaseChangeEvent): void => {
    this.onPhaseLeft(event);
    this.onPhaseStarted(event);
  };

  constructor(options: SessionServiceOptions = {}) {
    this.dir = options.dir;
  }

  /**
   * Subscribe to the engine's `phaseChange` (#13 item 1). Returns
   * `this`, so `onStartup` wires and exposes in one line:
   * `addon.api.session = sessionService.attach(timer)`.
   */
  public attach(timer: PomodoroTimer): this {
    this.dispose();
    this.timer = timer;
    timer.on("phaseChange", this.onPhaseChange);
    return this;
  }

  /**
   * Drop the engine subscription and stamp (shutdown path). Queued
   * log writes are not cancelled — they finish on their own.
   */
  public dispose(): void {
    this.timer?.off("phaseChange", this.onPhaseChange);
    this.timer = null;
    this.phaseStartedAt = null;
  }

  /** Stamps the new interval's wall-clock start (null = idle). */
  onPhaseStarted(event: TimerPhaseChangeEvent): void {
    this.phaseStartedAt = event.to === null ? null : Date.now();
  }

  /**
   * Converts the interval being left into a session record (when it
   * qualifies) and queues its append to the log.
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
    // Serialized: appends to the same monthly file never interleave,
    // and `flush` has a single tail to await.
    const write = async (): Promise<void> => {
      try {
        await appendSession(record, this.dir);
      } catch (error) {
        ztoolkit.log(`Failed to append session: ${String(error)}`);
      }
    };
    this.writes = this.writes.then(write);
  }

  /** Await every queued log write (the acceptance tests' determinism). */
  public async flush(): Promise<void> {
    await this.writes;
  }

  /** Today's focus totals for the popover footer (FR-2). */
  public async getTodayStats(): Promise<TodayStats> {
    const { start, end } = computeDayWindow(
      new Date(),
      getPref("dayStartHour"),
    );
    const sessions = await getSessionsBetween(start, end, this.dir);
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

/**
 * The production singleton — attached to the engine in `onStartup`
 * (`src/hooks.ts`) and exposed as `Zotero.Flow.api.session`.
 */
export const sessionService = new SessionService();

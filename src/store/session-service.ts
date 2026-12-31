import type {
  PomodoroTimer,
  TimerPhaseChangeEvent,
  TimerStatusChangeEvent,
  TimerTickEvent,
} from "../core/timer";
import {
  computeDailyBuckets,
  computeStreaks,
  dayKey,
  type GoalConfig,
  type StreakInfo,
} from "../stats/aggregate";
import {
  restoreBackup,
  type RestoreMode,
  type RestoreReport,
  type SessionBackup,
} from "./backup";
import { getPref, type PrefSnapshot } from "./prefs";
import { collectTagSuggestions, normalizeTags } from "./tags";
import {
  detectActiveItemKey as defaultDetectActiveItemKey,
  resolveItemSnapshot as defaultResolveItemSnapshot,
  type LinkedItemSnapshot,
} from "../link/item-link";
import { InterruptionTracker } from "./interruptions";
import {
  appendSession,
  createSessionId,
  deleteSession as deleteStoredSession,
  getSessionsBetween,
  listAllSessions,
  readMonthSessions,
  toMinutes,
  updateSession as updateStoredSession,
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
 * Interruption tracking (#13 item 3 / FR-8) rides along: the pure
 * `InterruptionTracker` (`interruptions.ts`) absorbs an engagement
 * sample on every engine tick (1 Hz — no extra timers; sampling stops
 * with the ticks) plus the window focus events forwarded by
 * `focus-watch.ts`, and `onPhaseLeft` folds the away time into the
 * focus record's `interruptionsMinutes`.
 *
 * The log view's surface (#13 item 4) — `listMonth` / `updateSession` /
 * `deleteSession` / `addSession` — rides the same serialized tail: an
 * atomic rewrite and a line append to the same month can never
 * interleave, and a read never races a queued write.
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
  /**
   * Engagement sampler for interruption tracking (#13 item 3):
   * `true` = a Zotero window is the application's active window,
   * `false` = the user is elsewhere, `undefined` = no sample
   * available (that tick is skipped; the window events keep the
   * accounting alive). Defaults to the feature-detected
   * `Services.focus.activeWindow != null` (`defaultSampleEngaged`).
   * Tests inject a scripted sampler for determinism.
   */
  sampleEngaged?: () => boolean | undefined;
  /**
   * Injectable clock for the interruption accounting — the acceptance
   * tests drive it on a ManualClock. Record timestamps stay on the wall
   * clock (`Date.now`) either way.
   */
  now?: () => number;
  /**
   * FR-7 injectables — the item auto-detection and the snapshot
   * resolution over Zotero's item APIs. The acceptance suite scripts
   * both; production uses `src/link/item-link.ts` (the one adapter
   * module over the Zotero surface, ARCHITECTURE §5).
   */
  detectActiveItemKey?: () => string | null;
  /** Resolve an item key to its frozen snapshot (tests script it). */
  resolveItemSnapshot?: (key: string) => Promise<LinkedItemSnapshot | null>;
}

/**
 * The goal/streak snapshot the popover footer and the chip tooltip
 * render (FR-6 / #11): today's honest progress plus streaks derived
 * from the log — never a stored counter.
 */
export interface GoalSnapshot {
  /** Σ focus minutes today (one decimal, the record convention). */
  readonly focusMinutes: number;
  /** Completed focus sessions today (the "pomodoro" count). */
  readonly completedFocusSessions: number;
  readonly streak: StreakInfo;
}

/** The rolling window streaks are computed over (the honest horizon). */
const STREAK_WINDOW_DAYS = 370;

/** The goal as configured in prefs, clamped to sane values (FR-6). */
function readGoalConfig(): GoalConfig {
  const minutes = Number(getPref("goalMinutes"));
  const sessions = Number(getPref("goalSessions"));
  return {
    mode: getPref("goalMode") === "sessions" ? "sessions" : "minutes",
    minutes: Number.isFinite(minutes) && minutes >= 1 ? minutes : 120,
    sessions: Number.isFinite(sessions) && sessions >= 1 ? sessions : 8,
  };
}

/** `dayStartHour` clamped to the FR-6 range (00:00–06:00). */
function readDayStartHour(): number {
  const hour = Number(getPref("dayStartHour"));
  if (Number.isFinite(hour)) {
    return Math.min(6, Math.max(0, Math.round(hour)));
  }
  return 0;
}

/** Two spellings of one tag (FR-9's rule: color and identity ignore case). */
function sameTag(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

/** Whether a record carries `tag`, in any spelling (#65). */
function carriesTag(record: SessionRecord, tag: string): boolean {
  return record.tags.some((candidate) => sameTag(candidate, tag));
}

export class SessionService {
  /** The popover's task-row text — recorded as each focus session's note. */
  public currentTask = "";

  /**
   * The session's linked item/collection (FR-7 / #12): the frozen
   * snapshot recorded with every session while a link is active; the
   * popover's task row renders its title and the picker edits it.
   * `null` while the task row is free text.
   */
  public currentLink: LinkedItemSnapshot | null = null;

  /**
   * The session's tags (FR-9 / #14): the color-dot vocabulary riding
   * the popover's task row; recorded with every session and driving
   * the statistics chart's color coding (FR-12) and a CSV column
   * (FR-13) — always normalized (trimmed, de-duplicated).
   */
  public currentTags: string[] = [];

  /** Wall-clock start of the current interval (null while idle). */
  private phaseStartedAt: number | null = null;

  /** The attached engine, while the subscription is live. */
  private timer: PomodoroTimer | null = null;

  /** Directory override (tests); undefined = `[profile]/zotero-flow`. */
  private readonly dir?: string;

  /** Away-time accounting for the current focus interval (FR-8). */
  private readonly interruptions = new InterruptionTracker();

  /** Engagement sampler (see `SessionServiceOptions.sampleEngaged`). */
  private readonly sampleEngaged: () => boolean | undefined;

  /** Clock for the interruption accounting (tests: ManualClock). */
  private readonly now: () => number;

  /** True while the link was set by the user — never re-detected over. */
  private linkManual = false;

  /** FR-7 adapters (tests script both; see SessionServiceOptions). */
  private readonly detectActiveItemKey: () => string | null;
  private readonly resolveItemSnapshot: (
    key: string,
  ) => Promise<LinkedItemSnapshot | null>;

  /** Serialized tail of queued log writes (see `flush`). */
  private writes: Promise<void> = Promise.resolve();

  /**
   * One-shot marker for the commitment exit (FR-5 / #10): the next
   * focus interval that is left logs as broken — see
   * `markNextSessionBroken`.
   */
  private nextSessionBroken = false;

  /**
   * The most recent auto-detect run's promise (FR-7 / #12): assigned
   * on every focus start — the acceptance suite awaits it so the
   * fire-and-forget adoption is still deterministic under test.
   */
  public lastAutoDetect: Promise<void> = Promise.resolve();

  /**
   * The engine's phaseChange, in the order that keeps the stamp
   * honest: the interval being left is logged *before* the new one's
   * wall-clock start overwrites `phaseStartedAt`.
   */
  private readonly onPhaseChange = (event: TimerPhaseChangeEvent): void => {
    this.onPhaseLeft(event);
    this.onPhaseStarted(event);
  };

  /** 1 Hz engagement sample while a focus interval runs (FR-8). */
  private readonly onTick = (event: TimerTickEvent): void => {
    if (event.phase !== "focus" || event.status !== "running") {
      return;
    }
    const engaged = this.sampleEngaged();
    if (engaged !== undefined) {
      this.interruptions.noteEngagementSample(this.now(), engaged);
    }
  };

  /** Pause freezes / resume re-opens the interruption accounting. */
  private readonly onStatusChange = (event: TimerStatusChangeEvent): void => {
    if (event.phase !== "focus") {
      return;
    }
    if (event.to === "paused") {
      this.interruptions.freeze(this.now());
    } else if (event.to === "running") {
      this.interruptions.unfreeze(this.now());
    }
  };

  constructor(options: SessionServiceOptions = {}) {
    this.dir = options.dir;
    this.sampleEngaged = options.sampleEngaged ?? defaultSampleEngaged;
    this.now = options.now ?? Date.now;
    this.detectActiveItemKey =
      options.detectActiveItemKey ?? defaultDetectActiveItemKey;
    this.resolveItemSnapshot =
      options.resolveItemSnapshot ?? defaultResolveItemSnapshot;
  }

  /**
   * Subscribe to the engine's `phaseChange` (#13 item 1) and, for the
   * interruption accounting, its `tick` and `statusChange` (#13 item
   * 3). Returns `this`, so `onStartup` wires and exposes in one line:
   * `addon.api.session = sessionService.attach(timer)`.
   */
  public attach(timer: PomodoroTimer): this {
    this.dispose();
    this.timer = timer;
    timer.on("phaseChange", this.onPhaseChange);
    timer.on("tick", this.onTick);
    timer.on("statusChange", this.onStatusChange);
    return this;
  }

  /**
   * Drop the engine subscriptions and stamp (shutdown path). Queued
   * log writes are not cancelled — they finish on their own.
   */
  public dispose(): void {
    this.timer?.off("phaseChange", this.onPhaseChange);
    this.timer?.off("tick", this.onTick);
    this.timer?.off("statusChange", this.onStatusChange);
    this.timer = null;
    this.phaseStartedAt = null;
    this.interruptions.stop(this.now());
  }

  /**
   * Mark the current focus interval as the deliberate commitment exit
   * (FR-5 / #10): the record written when the interval is next left gets
   * `broken: true` and logs *unconditionally* — a 3-second hold is a
   * decision, so even 20 s of focus is an honest session, not noise (the
   * MIN_LOGGED_MS floor exists to keep stray clicks out of the log, and
   * a hold is the opposite of a stray click). One-shot by construction:
   * `onPhaseLeft` consumes the flag the moment it fires, so a stale
   * flag can never poison the session after the one it was meant for.
   */
  public markNextSessionBroken(): void {
    this.nextSessionBroken = true;
  }

  // ------------------------------------------------------------------
  // The item/collection link (FR-7 / #12)
  // ------------------------------------------------------------------

  /**
   * Link the session to an item key — the popover picker's item rows:
   * resolves and freezes the snapshot (display title + the primary
   * collection at link time, so the log survives item renaming or
   * deletion). A manual link is intent: auto-detection never replaces
   * it. False when the key no longer resolves — nothing changes.
   */
  public async linkItem(key: string): Promise<boolean> {
    const snapshot = await this.resolveItemSnapshot(key);
    if (!snapshot) {
      return false;
    }
    this.currentLink = snapshot;
    this.linkManual = true;
    return true;
  }

  /**
   * Link the session to a collection alone (the picker's collection
   * rows): a session's project without a task item. The name is frozen
   * exactly like an item title.
   */
  public linkCollection(collection: { key: string; name: string }): void {
    this.currentLink = {
      itemId: "",
      itemTitle: "",
      collectionId: collection.key,
      collectionName: collection.name,
    };
    this.linkManual = true;
  }

  /**
   * Drop the link — the task row falls back to free text (the picker's
   * clear affordance). The free-text task is untouched: the note is the
   * fallback the record always carries.
   */
  public clearLink(): void {
    this.currentLink = null;
    this.linkManual = false;
  }

  /**
   * Set the session's tags (the popover's chips row, FR-9 / #14):
   * normalized — trimmed, de-duplicated, empty names dropped. The
   * record carries exactly what lands here.
   */
  public setTags(tags: readonly string[]): void {
    this.currentTags = normalizeTags(tags);
  }

  /**
   * Recently used session tags, derived from the log (never a stored
   * counter — the streaks' honesty rule applied to suggestions): the
   * last two months' records, most-recent-first, capped at 6, never
   * repeating what the task row already shows. The linked item's own
   * Zotero tags are surfaced ahead of these by the popover (its
   * suggestions come from the item first, `getItemTagNames`).
   */
  public async suggestTags(): Promise<string[]> {
    const now = new Date();
    const records = await getSessionsBetween(
      new Date(now.getTime() - 60 * 86_400_000),
      now,
      this.dir,
    );
    return collectTagSuggestions(records, 6, this.currentTags);
  }

  /**
   * Auto-detection (FR-7): when a focus interval starts and the task
   * row carries no intent — no free-text task, no manual link — adopt
   * the item the context points at, replacing a stale auto-detected
   * link (the paper open *now* is what this session is about; the
   * previous auto link stays only while nothing better is detectable).
   * A free-text task or a manual link is the user's decision and is
   * never overwritten — re-checked after the await, so intent that
   * lands mid-resolution still wins.
   */
  private async autoDetectLink(): Promise<void> {
    if (this.currentTask.trim() !== "" || this.linkManual) {
      return;
    }
    const key = this.detectActiveItemKey();
    if (!key || key === this.currentLink?.itemId) {
      return;
    }
    const snapshot = await this.resolveItemSnapshot(key);
    if (!snapshot || this.currentTask.trim() !== "" || this.linkManual) {
      return;
    }
    this.currentLink = snapshot;
    this.linkManual = false;
  }

  /** Stamps the new interval's wall-clock start (null = idle). */
  onPhaseStarted(event: TimerPhaseChangeEvent): void {
    this.phaseStartedAt = event.to === null ? null : Date.now();
    if (event.to === "focus") {
      this.interruptions.start(this.now());
      // FR-7 / #12: preselect the item the reader (or the library
      // selection) is on — the session is attributed without typing.
      // Fire-and-forget: the snapshot resolves long before the
      // interval can end, and `autoDetectLink` never stomps intent.
      this.lastAutoDetect = this.autoDetectLink().catch(() => undefined);
      void this.lastAutoDetect;
      // An interval that begins paused (restored paused, or the
      // popover's switcher against a disabled auto-start) freezes the
      // accounting until it is actually resumed.
      if (this.timer?.getSnapshot().status === "paused") {
        this.interruptions.freeze(this.now());
      }
    } else {
      // Breaks and idle are not tracked (FR-8: focus intervals only);
      // this also resets a fresh tracker's state defensively.
      this.interruptions.stop(this.now());
    }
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
    // The commitment exit marker (FR-5): only a focus interval can carry
    // it (the hold only exists while focus is locked), and the flag is
    // consumed here regardless — one mark, one interval, never a leak.
    const broken = this.nextSessionBroken && event.from === "focus";
    this.nextSessionBroken = false;
    if (!completed && !broken && event.fromElapsedMs < MIN_LOGGED_MS) {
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
      // `broken` is the commitment-mode exit marker (FR-5): the honest
      // record of the 3-second hold — the log view renders it with the
      // danger border, keeps it, never deletes it.
      broken,
      // Away time while this focus interval ran (#13 item 3 / FR-8) —
      // window-unfocused time beyond the 3 s grace, pause-excluded.
      interruptionsMinutes:
        event.from === "focus"
          ? toMinutes(this.interruptions.stop(this.now()))
          : 0,
      itemId: this.currentLink?.itemId ?? "",
      itemTitle: this.currentLink?.itemTitle ?? "",
      collectionId: this.currentLink?.collectionId ?? "",
      collectionName: this.currentLink?.collectionName ?? "",
      tags: [...this.currentTags],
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

  /** A Zotero window lost focus — feeds the tracker (focus-watch.ts). */
  public noteWindowBlur(): void {
    this.interruptions.noteWindowBlur(this.now());
  }

  /** A Zotero window regained focus — feeds the tracker (focus-watch.ts). */
  public noteWindowFocus(): void {
    this.interruptions.noteWindowFocus(this.now());
  }

  /**
   * Today's focus totals for the popover footer (FR-2).
   */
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

  // ------------------------------------------------------------------
  // The daily-goal snapshot (FR-6 / #11)
  // ------------------------------------------------------------------

  /**
   * Today's goal progress and the streaks, derived from the log
   * (FR-6): reads the rolling-year window (a year is the documented
   * streak horizon), buckets focus records into local days at the
   * configured `dayStartHour`, and counts. Any edit / delete / manual
   * add is reflected on the next call — there is no stored counter to
   * drift, and the moment today's goal is met, today joins the run.
   */
  public async getGoalSnapshot(): Promise<GoalSnapshot> {
    const goal = readGoalConfig();
    const dayStartHour = readDayStartHour();
    const now = new Date();
    const records = await getSessionsBetween(
      new Date(now.getTime() - STREAK_WINDOW_DAYS * 86_400_000),
      now,
      this.dir,
    );
    const buckets = computeDailyBuckets(records, dayStartHour);
    const streak = computeStreaks(buckets, goal, now, dayStartHour);
    const today = buckets.get(dayKey(now, dayStartHour));
    return {
      focusMinutes: Math.round((today?.focusMinutes ?? 0) * 10) / 10,
      completedFocusSessions: today?.completedFocusSessions ?? 0,
      streak,
    };
  }

  // ------------------------------------------------------------------
  // The log view's source surface (#13 item 4)
  // ------------------------------------------------------------------

  /**
   * One month of the log, read after the write tail has flushed —
   * the view never races its own (or the engine's) queued writes.
   */
  public async listMonth(monthKey: string): Promise<SessionRecord[]> {
    await this.flush();
    return readMonthSessions(monthKey, this.dir);
  }

  /**
   * Edit one stored record (the log view's Save) — the atomic
   * rewrite path, serialized behind the engine appends' tail so an
   * edit and an append to the same month can never interleave.
   */
  public async updateSession(
    previous: SessionRecord,
    next: SessionRecord,
  ): Promise<boolean> {
    return this.enqueueWrite(
      () => updateStoredSession(previous, next, this.dir),
      false,
    );
  }

  /**
   * Remove one stored record (the log view's two-step Delete).
   */
  public async deleteSession(record: SessionRecord): Promise<boolean> {
    return this.enqueueWrite(
      () => deleteStoredSession(record, this.dir),
      false,
    );
  }

  /**
   * Manually add a record (sessions completed away from Zotero) —
   * it counts toward the day's totals like any logged focus
   * (FR-8 acceptance).
   */
  public async addSession(record: SessionRecord): Promise<void> {
    await this.enqueueWrite(() => appendSession(record, this.dir), undefined);
  }

  // ------------------------------------------------------------------
  // The export / backup surface (FR-13 / #22)
  // ------------------------------------------------------------------

  /** The whole log, oldest first, read after the write tail flushed. */
  public async listAll(): Promise<SessionRecord[]> {
    await this.flush();
    return listAllSessions(this.dir);
  }

  // ------------------------------------------------------------------
  // The tag manager's log surface (FR-9 / #65)
  // ------------------------------------------------------------------

  /** How many logged sessions carry `tag`, in any spelling. */
  public async countTag(tag: string): Promise<number> {
    const records = await this.listAll();
    return records.filter((record) => carriesTag(record, tag)).length;
  }

  /**
   * Rename a tag on every logged session that carries it (any
   * spelling becomes `to`; a session that already had both keeps one
   * chip). Each record goes through the atomic `updateSession` path
   * behind the write tail. Returns the number of sessions rewritten.
   */
  public async renameTag(from: string, to: string): Promise<number> {
    let changed = 0;
    for (const record of await this.listAll()) {
      if (!carriesTag(record, from)) {
        continue;
      }
      const tags = normalizeTags(
        record.tags.map((tag) => (sameTag(tag, from) ? to : tag)),
      );
      if (await this.updateSession(record, { ...record, tags })) {
        changed += 1;
      }
    }
    return changed;
  }

  /**
   * Remove a tag from every logged session that carries it. Returns
   * the number of sessions rewritten; a session keeps its other tags.
   */
  public async removeTag(tag: string): Promise<number> {
    let changed = 0;
    for (const record of await this.listAll()) {
      if (!carriesTag(record, tag)) {
        continue;
      }
      const tags = record.tags.filter((candidate) => !sameTag(candidate, tag));
      if (await this.updateSession(record, { ...record, tags })) {
        changed += 1;
      }
    }
    return changed;
  }

  /**
   * Run a log mutation behind the engine appends' own tail — the
   * restore path (FR-13), which rewrites whole months and must never
   * interleave with an append. Unlike `enqueueWrite` the error is the
   * caller's to handle: a restore the user asked for has to report
   * why it did not happen.
   */
  public exclusive<T>(op: () => Promise<T>): Promise<T> {
    const result = this.writes.then(op);
    this.writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Restore a backup into this service's log (FR-13 / #22) behind the
   * write tail — merge appends what the log lacks, replace sets the
   * current months aside and writes the backup's. Errors propagate:
   * the pane reports why a restore did not happen.
   */
  public restore(
    backup: SessionBackup,
    mode: RestoreMode,
    applyPreferences?: (prefs: PrefSnapshot) => number,
  ): Promise<RestoreReport> {
    return this.exclusive(() =>
      restoreBackup(backup, mode, { dir: this.dir, applyPreferences }),
    );
  }

  /**
   * Serialize a log mutation behind the engine appends' own tail: a
   * rewrite (edit/delete) and a line append to the same month must
   * never interleave — the rewrite would swallow the append. A
   * failed write is logged, never thrown — the caller sees the
   * `fallback` and the tail stays open for the next write.
   */
  private enqueueWrite<T>(op: () => Promise<T>, fallback: T): Promise<T> {
    const run = async (): Promise<T> => {
      try {
        return await op();
      } catch (error) {
        ztoolkit.log(`Session log write failed: ${String(error)}`);
        return fallback;
      }
    };
    const result = this.writes.then(run);
    this.writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/**
 * The production singleton — attached to the engine in `onStartup`
 * (`src/hooks.ts`) and exposed as `Zotero.Flow.api.session`.
 */
export const sessionService = new SessionService();

/**
 * Production engagement sampler (#13 item 3): `Services.focus` reports
 * the application-level active window — non-null whenever any Zotero
 * window (main, reader popout, preferences) holds OS focus, and null
 * while another app has it. Feature-detected: without `Services` the
 * tracker relies on the window events alone, and `undefined` skips
 * the sample entirely (a `false` would poison the accounting).
 */
function defaultSampleEngaged(): boolean | undefined {
  const services = (
    globalThis as typeof globalThis & {
      Services?: { focus?: { activeWindow?: unknown } };
    }
  ).Services;
  const focus = services?.focus;
  if (!focus) {
    return undefined;
  }
  return focus.activeWindow != null;
}

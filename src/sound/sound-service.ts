import type {
  PomodoroTimer,
  TimerCompleteEvent,
  TimerPhase,
  TimerPhaseChangeEvent,
  TimerStatusChangeEvent,
} from "../core/timer";
import { config } from "../../package.json";
import {
  getMixPref,
  getPref,
  setVolumeMapPref,
  type VolumeMap,
} from "../store/prefs";
import { SoundEngine } from "./engine";
import type { ChimeKind } from "./synthesis";

/**
 * The alarm wiring (FR-3 / issue #7): the missing half of the sound
 * engine — it connects the production timer's events to the audio graph.
 *
 * - `complete` → the end-of-interval chime, fired synchronously inside
 *   the event handler so the first sample lands as the ring completes
 *   (FR-3 acceptance: "no perceptible delay"). Focus and breaks use
 *   their separately configured chime ids (`chimeFocus` / `chimeBreak`).
 * - The metronome mirrors the engine state — running focus → on, anything
 *   else (pause, break, idle) → off — including the interval restored
 *   from a previous session at startup.
 * - Interval switches apply the remembered soundscape mix (FR-4); an
 *   empty mix keeps whatever is playing ("keep manual").
 * - A Zotero pref observer re-reads every live sound pref (volumes,
 *   mute-all, metronome enable) the moment it changes.
 *
 * The engine is injected, so the test suite drives the exact same wiring
 * against a recorder without touching an AudioContext.
 */

/**
 * The engine surface the wiring needs — `SoundEngine` satisfies it
 * structurally, tests substitute a recorder.
 */
export interface AlarmEngine {
  playChime(kind: ChimeKind): void;
  startMetronome(): void;
  stopMetronome(): void;
  isMetronomeRunning(): boolean;
  refreshFromPrefs(): void;
  readonly mixer: { applyMix(volumes: VolumeMap): void } | null;
  dispose(): void;
}

export interface SoundService {
  readonly engine: AlarmEngine;
  /** Re-read every sound pref and re-sync the metronome (observer hook). */
  refresh(): void;
  /** Drop subscriptions and stop audio (shutdown path). */
  dispose(): void;
}

/** Prefs whose change must re-read the audio graph immediately. */
const LIVE_SOUND_PREFS = [
  "masterVolume",
  "chimeVolume",
  "metronomeVolume",
  "muteAll",
  "metronome",
] as const;

/** The documented chime ids (addon/prefs.js model). */
const CHIME_IDS: ReadonlySet<string> = new Set([
  "bell",
  "digital",
  "woodblock",
  "chime",
  "none",
]);

/**
 * The chime id configured for the interval type that just ended. An
 * out-of-model pref value falls back to "none" (silent) rather than
 * throwing inside the engine.
 */
function chimeFor(phase: TimerPhase): ChimeKind {
  const raw: string =
    phase === "focus" ? getPref("chimeFocus") : getPref("chimeBreak");
  return CHIME_IDS.has(raw) ? (raw as ChimeKind) : "none";
}

export function createSoundService(
  timer: PomodoroTimer,
  engine: AlarmEngine = new SoundEngine(),
): SoundService {
  const onComplete = (event: TimerCompleteEvent): void => {
    engine.playChime(chimeFor(event.phase));
  };

  /** The metronome has no rules of its own — it mirrors the engine. */
  const syncMetronome = (): void => {
    const snapshot = timer.getSnapshot();
    const want =
      getPref("metronome") &&
      snapshot.status === "running" &&
      snapshot.phase === "focus";
    if (want && !engine.isMetronomeRunning()) {
      engine.startMetronome();
    } else if (!want && engine.isMetronomeRunning()) {
      engine.stopMetronome();
    }
  };

  const onPhaseChange = (event: TimerPhaseChangeEvent): void => {
    if (event.to !== null) {
      // FR-4: switch to the remembered mix; an empty mix keeps the
      // currently playing sounds ("keep manual").
      const mix = getMixPref(event.to === "focus" ? "focus" : "break");
      if (Object.keys(mix).length > 0) {
        engine.mixer?.applyMix(mix);
        // Keep the live-mix record in lockstep so the mixer UI's
        // sliders reflect what is actually audible (#8).
        setVolumeMapPref("soundVolumes", mix);
      }
    }
    syncMetronome();
  };

  const onStatusChange = (_event: TimerStatusChangeEvent): void => {
    syncMetronome();
  };

  timer.on("complete", onComplete);
  timer.on("phaseChange", onPhaseChange);
  timer.on("statusChange", onStatusChange);

  const refresh = (): void => {
    engine.refreshFromPrefs();
    syncMetronome();
  };

  const observerSymbols = LIVE_SOUND_PREFS.map((key) =>
    Zotero.Prefs.registerObserver(
      `${config.prefsPrefix}.${key}`,
      () => refresh(),
      true,
    ),
  );

  // Cover an interval restored before this wiring ran — restore emits
  // no events for the wiring to hear.
  syncMetronome();

  return {
    engine,
    refresh,
    dispose: () => {
      for (const symbol of observerSymbols) {
        Zotero.Prefs.unregisterObserver(symbol);
      }
      timer.off("complete", onComplete);
      timer.off("phaseChange", onPhaseChange);
      timer.off("statusChange", onStatusChange);
      engine.dispose();
    },
  };
}

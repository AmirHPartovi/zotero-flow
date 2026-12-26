import { getPercentPref, getPref } from "../store/prefs";
import {
  type ChimeKind,
  synthesizeBell,
  synthesizeChime,
  synthesizeDigital,
  synthesizeTick,
  synthesizeWoodblock,
} from "./synthesis";
import { SoundscapeMixer } from "./soundscapes";

/**
 * The sound engine (FR-3 / issue #7): WebAudio in Zotero's chrome
 * context. Issue #4's spike resolved the playback path —
 * `AudioContext` resolved through the toolkit's global lookup works in
 * plugin sandboxes, and because every sound is *synthesized* (see
 * synthesis.ts), no file IO or decode step exists to fail. The
 * `test/sound-engine.test.ts` suite proves the path inside a live
 * Zotero on every CI run.
 *
 * Audio graph:
 *
 *   chime source ──▶ chimeGain ─────────────────┐
 *   metronome ─────▶ metronomeGain ─────────────┤
 *                                                ├─▶ masterGain ──▶ destination
 *   soundscape ───▶ per-sound gain ─▶ duckGain ─┘
 *
 * - `masterGain` applies masterVolume and muteAll to every path.
 * - `duckGain` sits only on the soundscape bus so a chime can duck the
 *   ambience (FR-4, −12 dB) without touching its own level.
 * - The context is created lazily on first use; if it is unavailable
 *   the engine degrades to a silent no-op (`isAvailable() === false`).
 */

/** −12 dB in linear gain (FR-4 auto-duck). */
const DUCK_GAIN = Math.pow(10, -12 / 20);

type AudioContextCtor = typeof AudioContext;

/** Resolve the AudioContext constructor from the sandbox or a window. */
function resolveAudioContextCtor(): AudioContextCtor | null {
  const direct = (globalThis as Record<string, unknown>).AudioContext;
  if (typeof direct === "function") {
    return direct as AudioContextCtor;
  }
  try {
    const viaToolkit = ztoolkit.getGlobal("AudioContext");
    if (typeof viaToolkit === "function") {
      return viaToolkit as AudioContextCtor;
    }
  } catch {
    // No window yet — fall through.
  }
  return null;
}

/** Chime buffer cache (short one-shots; generated once per kind). */
const chimeCache = new Map<Exclude<ChimeKind, "none">, AudioBuffer>();

function getChimeBuffer(
  ctx: AudioContext,
  kind: Exclude<ChimeKind, "none">,
): AudioBuffer {
  let buffer = chimeCache.get(kind);
  if (!buffer) {
    const data =
      kind === "bell"
        ? synthesizeBell(ctx.sampleRate)
        : kind === "chime"
          ? synthesizeChime(ctx.sampleRate)
          : kind === "digital"
            ? synthesizeDigital(ctx.sampleRate)
            : synthesizeWoodblock(ctx.sampleRate);
    buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
    buffer.copyToChannel(new Float32Array(data), 0);
    chimeCache.set(kind, buffer);
  }
  return buffer;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private duckGain: GainNode | null = null;
  private chimeGain: GainNode | null = null;
  private metronomeGain: GainNode | null = null;
  private metronomeTimer: number | null = null;
  private nextTickAt = 0;
  private tickBuffer: AudioBuffer | null = null;
  private unavailableLogged = false;

  /** The soundscape mixer (FR-4); present only when audio works. */
  readonly mixer: SoundscapeMixer | null;

  constructor() {
    const ctor = resolveAudioContextCtor();
    if (!ctor) {
      this.mixer = null;
      return;
    }
    try {
      const ctx = new ctor();
      const master = ctx.createGain();
      master.connect(ctx.destination);
      const duck = ctx.createGain();
      duck.connect(master);
      const chime = ctx.createGain();
      chime.connect(master);
      const metronome = ctx.createGain();
      metronome.connect(master);
      this.ctx = ctx;
      this.masterGain = master;
      this.duckGain = duck;
      this.chimeGain = chime;
      this.metronomeGain = metronome;
      this.mixer = new SoundscapeMixer(ctx, duck);
      this.refreshFromPrefs();
    } catch (error) {
      ztoolkit.log(`AudioContext unavailable: ${String(error)}`);
      this.ctx = null;
      this.mixer = null;
    }
  }

  /** True when WebAudio works in this Zotero (spike #4). */
  isAvailable(): boolean {
    return this.ctx !== null;
  }

  /** Re-read every sound pref and apply it live (pref observer hook). */
  refreshFromPrefs(): void {
    if (
      !this.ctx ||
      !this.masterGain ||
      !this.chimeGain ||
      !this.metronomeGain
    ) {
      return;
    }
    const master = getPercentPref("masterVolume", 70);
    const mute = getPref("muteAll");
    const effective = mute ? 0 : master;
    const now = this.ctx.currentTime;
    this.rampTo(this.masterGain, perceptualGain(effective), now, 0.1);
    this.rampTo(
      this.chimeGain,
      perceptualGain(getPercentPref("chimeVolume", 70)),
      now,
      0.1,
    );
    this.rampTo(
      this.metronomeGain,
      perceptualGain(getPercentPref("metronomeVolume", 40)),
      now,
      0.1,
    );
  }

  /**
   * Play an end-of-interval chime (FR-3). Ducks the soundscapes while
   * it rings (FR-4), then restores over ~1 s.
   */
  playChime(kind: ChimeKind): void {
    const ctx = this.ensureRunning();
    if (!ctx || !this.chimeGain || kind === "none") {
      return;
    }
    if (getPref("muteAll")) {
      return;
    }
    try {
      const buffer = getChimeBuffer(ctx, kind);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.chimeGain);
      source.start();
      source.onended = () => {
        source.disconnect();
      };
      this.duckSoundscapes(buffer.duration);
    } catch (error) {
      ztoolkit.log(`Chime playback failed: ${String(error)}`);
    }
  }

  /** Metronome: a lookahead scheduler keeps 1 Hz ticks drift-free. */
  startMetronome(): void {
    const ctx = this.ensureRunning();
    if (!ctx || this.metronomeTimer !== null) {
      return;
    }
    this.nextTickAt = ctx.currentTime + 0.15;
    this.metronomeTimer = setInterval(() => {
      this.scheduleMetronomeTicks();
    }, 200) as unknown as number;
  }

  stopMetronome(): void {
    if (this.metronomeTimer !== null) {
      clearInterval(
        this.metronomeTimer as unknown as Parameters<typeof clearInterval>[0],
      );
      this.metronomeTimer = null;
    }
  }

  isMetronomeRunning(): boolean {
    return this.metronomeTimer !== null;
  }

  /** Stop everything and close the context (shutdown path). */
  dispose(): void {
    this.stopMetronome();
    this.mixer?.dispose();
    if (this.ctx) {
      void this.ctx.close().catch(() => {
        // Closing a closed context — ignore.
      });
      this.ctx = null;
    }
  }

  // ------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------

  /** Get the context, resuming it if the platform started it suspended. */
  private ensureRunning(): AudioContext | null {
    if (!this.ctx) {
      if (!this.unavailableLogged) {
        ztoolkit.log("Sound engine disabled: no AudioContext in this Zotero");
        this.unavailableLogged = true;
      }
      return null;
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {
        // Autoplay policy — the next user interaction retries.
      });
    }
    return this.ctx;
  }

  private scheduleMetronomeTicks(): void {
    const ctx = this.ctx;
    if (!ctx || !this.metronomeGain || this.metronomeTimer === null) {
      return;
    }
    if (getPref("muteAll")) {
      return;
    }
    // Schedule every tick that falls inside the next 0.4 s window.
    while (this.nextTickAt < ctx.currentTime + 0.4) {
      try {
        const tick = this.getTickBuffer(ctx);
        const source = ctx.createBufferSource();
        source.buffer = tick;
        source.connect(this.metronomeGain);
        source.start(this.nextTickAt);
        source.onended = () => {
          source.disconnect();
        };
      } catch (error) {
        ztoolkit.log(`Metronome tick failed: ${String(error)}`);
      }
      this.nextTickAt += 1; // 1 Hz
    }
  }

  private getTickBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.tickBuffer) {
      const data = synthesizeTick(ctx.sampleRate);
      this.tickBuffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
      this.tickBuffer.copyToChannel(new Float32Array(data), 0);
    }
    return this.tickBuffer;
  }

  /**
   * Duck the soundscape bus for `seconds`, then ramp back (FR-4).
   * Overlapping chimes re-anchor the ramp — the last one wins.
   */
  private duckSoundscapes(seconds: number): void {
    const ctx = this.ctx;
    const duck = this.duckGain;
    if (!ctx || !duck || !getPref("duckingEnabled")) {
      return;
    }
    const now = ctx.currentTime;
    const gain = duck.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(DUCK_GAIN, now + 0.06);
    gain.setValueAtTime(DUCK_GAIN, now + seconds);
    gain.linearRampToValueAtTime(1, now + seconds + 0.8);
  }

  private rampTo(
    node: GainNode,
    value: number,
    now: number,
    seconds: number,
  ): void {
    const gain = node.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(value, now + seconds);
  }
}

/** Perceptual volume curve (square law, as hardware mixers behave). */
function perceptualGain(percent: number): number {
  const v = Math.min(100, Math.max(0, percent)) / 100;
  return v * v;
}

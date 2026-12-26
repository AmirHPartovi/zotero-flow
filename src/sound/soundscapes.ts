import { getVolumeMapPref, type VolumeMap } from "../store/prefs";
import {
  applyEnvelope,
  bandPass,
  brownNoise,
  bumpEnvelope,
  highPass,
  lowPass,
  makeLoopable,
  mixInto,
  mulberry32,
  normalize,
  pinkNoise,
  whiteNoise,
} from "./synthesis";

/**
 * The soundscape library & mixer (FR-4 / issue #8) — free in v1.
 *
 * Ten ambient loops, each **synthesized at runtime** from seeded noise
 * generators (see src/sound/synthesis.ts — the issue #4 spike outcome:
 * no bundled audio files, nothing to license, and every loop is
 * seamless by construction thanks to the equal-power crossfade).
 *
 * The mixer owns per-sound `GainNode`s under a shared ducking bus and
 * enforces FR-4's cap of 3 simultaneous sounds. Buffers are cached only
 * while a sound plays (~4 MB per active channel at 48 kHz — the idle
 * footprint is zero).
 */

/** One library entry. `generate` returns a seamless mono loop. */
export interface SoundscapeDef {
  id: string;
  /** Loop length in seconds (before the crossfade shortens it). */
  seconds: number;
  generate(sampleRate: number, rng: () => number): Float32Array;
}

/** The seed for each sound is fixed so a sound always sounds the same. */
function seeded(id: string): () => number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return mulberry32(hash >>> 0);
}

// ---------------------------------------------------------------------------
// Generators (pure — each returns a normalized, loopable buffer)
// ---------------------------------------------------------------------------

/** Rain — filtered white noise with a distant rumble and gentle swells. */
function generateRain(sr: number, rng: () => number): Float32Array {
  const length = 18 * sr;
  const hiss = lowPass(highPass(whiteNoise(length, rng), sr, 320), sr, 5500);
  applyEnvelope(hiss, bumpEnvelope(length, sr, 3, 7, 2.5, 0.18, rng));
  const rumble = lowPass(brownNoise(length, rng), sr, 220);
  const out = mixInto(hiss, rumble, 0.35);
  return makeLoopable(normalize(out, 0.7), Math.round(0.1 * sr));
}

/** Brown noise — the deep, steady classic. */
function generateBrown(sr: number, rng: () => number): Float32Array {
  const out = lowPass(brownNoise(18 * sr, rng), sr, 1000);
  return makeLoopable(normalize(out, 0.55), Math.round(0.1 * sr));
}

/** Pink noise — balanced, softer than white. */
function generatePink(sr: number, rng: () => number): Float32Array {
  const out = lowPass(pinkNoise(18 * sr, rng), sr, 6000);
  return makeLoopable(normalize(out, 0.5), Math.round(0.1 * sr));
}

/** Café — layered murmur with sparse cup clinks. */
function generateCafe(sr: number, rng: () => number): Float32Array {
  const length = 20 * sr;
  const murmur = lowPass(highPass(pinkNoise(length, rng), sr, 240), sr, 1400);
  const murmur2 = lowPass(pinkNoise(length, rng), sr, 700);
  const out = mixInto(murmur, murmur2, 0.6);
  // Sparse clinks: a decaying resonant ping at a random pitch.
  let pos = rng() * 3 * sr;
  while (pos < length) {
    const freq = 1800 + rng() * 1400;
    const amp = 0.06 + rng() * 0.09;
    const dur = Math.round(0.18 * sr);
    const at = Math.round(pos);
    for (let i = 0; i < dur && at + i < length; i += 1) {
      const t = i / sr;
      out[at + i] +=
        amp * Math.exp(-t / 0.05) * Math.sin(2 * Math.PI * freq * t);
    }
    pos += (2 + rng() * 6) * sr;
  }
  return makeLoopable(normalize(out, 0.6), Math.round(0.1 * sr));
}

/** Fireplace — a low bed with random crackles. */
function generateFireplace(sr: number, rng: () => number): Float32Array {
  const length = 18 * sr;
  const bed = lowPass(brownNoise(length, rng), sr, 480);
  applyEnvelope(bed, bumpEnvelope(length, sr, 2, 6, 2, 0.25, rng));
  // Crackles: short noise bursts with fast exponential decay.
  let pos = rng() * 0.5 * sr;
  while (pos < length) {
    const at = Math.round(pos);
    const dur = Math.round((0.02 + rng() * 0.07) * sr);
    const amp = 0.1 + rng() * 0.5;
    const burst = highPass(
      whiteNoise(Math.min(dur, length - at), rng),
      sr,
      900,
    );
    for (let i = 0; i < burst.length; i += 1) {
      burst[i] *= amp * Math.exp(-i / (0.015 * sr));
    }
    for (let i = 0; i < burst.length && at + i < length; i += 1) {
      bed[at + i] += burst[i];
    }
    pos += (0.12 + rng() * 1.1) * sr;
  }
  return makeLoopable(normalize(bed, 0.65), Math.round(0.1 * sr));
}

/** Forest — wind swell with occasional bird chirps. */
function generateForest(sr: number, rng: () => number): Float32Array {
  const length = 20 * sr;
  const wind = lowPass(pinkNoise(length, rng), sr, 700);
  applyEnvelope(wind, bumpEnvelope(length, sr, 5, 9, 3, 0.45, rng));
  // Birds: 2–4 quick descending sine glides per call.
  let pos = rng() * 4 * sr;
  while (pos < length) {
    const at = Math.round(pos);
    const notes = 2 + Math.floor(rng() * 3);
    const baseFreq = 2200 + rng() * 2300;
    const amp = 0.05 + rng() * 0.07;
    let t0 = at;
    for (let n = 0; n < notes; n += 1) {
      const noteDur = Math.round((0.06 + rng() * 0.03) * sr);
      const f0 = baseFreq * (0.9 + rng() * 0.2);
      const f1 = f0 * (0.7 + rng() * 0.15);
      for (let i = 0; i < noteDur && t0 + i < length; i += 1) {
        const t = i / noteDur;
        const freq = f0 + (f1 - f0) * t;
        const envelope = Math.sin(t * Math.PI);
        wind[t0 + i] +=
          amp * envelope * Math.sin(2 * Math.PI * freq * (i / sr));
      }
      t0 += Math.round((0.09 + rng() * 0.05) * sr);
    }
    pos += (3 + rng() * 7) * sr;
  }
  return makeLoopable(normalize(wind, 0.55), Math.round(0.1 * sr));
}

/** Waves — brown-noise swells with a foam layer. */
function generateWaves(sr: number, rng: () => number): Float32Array {
  const length = 22 * sr;
  const swell = bumpEnvelope(length, sr, 8, 13, 3.5, 0.85, rng);
  const body = lowPass(brownNoise(length, rng), sr, 850);
  applyEnvelope(body, swell);
  const foam = bandPass(whiteNoise(length, rng), sr, 1200, 6000);
  for (let i = 0; i < length; i += 1) {
    foam[i] *= (1 - (swell[i] ?? 1)) * (1 - (swell[i] ?? 1)) * 0.8;
  }
  const out = mixInto(body, foam, 1);
  return makeLoopable(normalize(out, 0.7), Math.round(0.15 * sr));
}

/** Wind — a steady bed plus gusting high layer. */
function generateWind(sr: number, rng: () => number): Float32Array {
  const length = 18 * sr;
  const bed = lowPass(pinkNoise(length, rng), sr, 500);
  const gusts = bandPass(pinkNoise(length, rng), sr, 400, 1800);
  applyEnvelope(gusts, bumpEnvelope(length, sr, 4, 9, 2.5, 0.9, rng));
  const out = mixInto(bed, gusts, 1);
  return makeLoopable(normalize(out, 0.6), Math.round(0.1 * sr));
}

/** Night crickets — two chirping individuals over a faint dark bed. */
function generateCrickets(sr: number, rng: () => number): Float32Array {
  const length = 18 * sr;
  const out = lowPass(brownNoise(length, rng), sr, 300);
  for (const individual of [
    { center: 4300, minGap: 0.4, maxGap: 0.9 },
    { center: 3700, minGap: 0.6, maxGap: 1.2 },
  ]) {
    const pulses = bandPass(
      whiteNoise(length, rng),
      sr,
      individual.center - 400,
      individual.center + 400,
    );
    const gate = new Float32Array(length);
    let pos = rng() * 0.8 * sr;
    while (pos < length) {
      const chirpAt = Math.round(pos);
      const pulseCount = 4 + Math.floor(rng() * 2);
      const pulseLen = Math.round(0.018 * sr);
      const gap = Math.round(0.018 * sr);
      for (let p = 0; p < pulseCount; p += 1) {
        const at = chirpAt + p * (pulseLen + gap);
        for (let i = 0; i < pulseLen && at + i < length; i += 1) {
          gate[at + i] = 1;
        }
      }
      pos +=
        (individual.minGap + rng() * (individual.maxGap - individual.minGap)) *
        sr;
    }
    for (let i = 0; i < length; i += 1) {
      out[i] += 0.5 * pulses[i] * gate[i];
    }
  }
  return makeLoopable(normalize(out, 0.5), Math.round(0.1 * sr));
}

/** Keyboard café — typing bursts over a very faint room tone. */
function generateKeyboard(sr: number, rng: () => number): Float32Array {
  const length = 18 * sr;
  const out = lowPass(pinkNoise(length, rng), sr, 900);
  for (let i = 0; i < length; i += 1) {
    out[i] *= 0.12;
  }
  // Typing bursts: 3–9 key clicks rapid-fire, then a pause.
  let pos = rng() * 0.5 * sr;
  while (pos < length) {
    const keys = 3 + Math.floor(rng() * 7);
    for (let k = 0; k < keys; k += 1) {
      const at = Math.round(pos);
      const amp = 0.15 + rng() * 0.3;
      const clickLen = Math.round(0.008 * sr);
      const click = bandPass(whiteNoise(clickLen, rng), sr, 500, 3500);
      for (let i = 0; i < clickLen && at + i < length; i += 1) {
        out[at + i] += amp * click[i] * Math.exp(-i / (0.003 * sr));
      }
      // A faint key "thock" fundamental.
      const freq = 1500 + rng() * 700;
      const thockDur = Math.round(0.01 * sr);
      for (let i = 0; i < thockDur && at + i < length; i += 1) {
        const t = i / sr;
        out[at + i] +=
          0.35 * amp * Math.exp(-t / 0.004) * Math.sin(2 * Math.PI * freq * t);
      }
      pos += (0.06 + rng() * 0.08) * sr;
    }
    pos += (0.6 + rng() * 2.0) * sr;
  }
  return makeLoopable(normalize(out, 0.55), Math.round(0.1 * sr));
}

/** The FR-4 library: exactly the ten documented sounds. */
export const SOUNDSCAPES: SoundscapeDef[] = [
  { id: "rain", seconds: 18, generate: generateRain },
  { id: "brown", seconds: 18, generate: generateBrown },
  { id: "pink", seconds: 18, generate: generatePink },
  { id: "cafe", seconds: 20, generate: generateCafe },
  { id: "fireplace", seconds: 18, generate: generateFireplace },
  { id: "forest", seconds: 20, generate: generateForest },
  { id: "waves", seconds: 22, generate: generateWaves },
  { id: "wind", seconds: 18, generate: generateWind },
  { id: "crickets", seconds: 18, generate: generateCrickets },
  { id: "keyboard", seconds: 18, generate: generateKeyboard },
];

export function getSoundscapeDef(id: string): SoundscapeDef | undefined {
  return SOUNDSCAPES.find((def) => def.id === id);
}

// ---------------------------------------------------------------------------
// Mixer
// ---------------------------------------------------------------------------

/** FR-4: at most 3 simultaneous sounds. */
export const MAX_CONCURRENT_SOUNDCAPES = 3;

/** Crossfade for start/stop (FR-4: 300 ms). */
const FADE_SECONDS = 0.3;

interface Channel {
  source: AudioBufferSourceNode;
  gain: GainNode;
  volume: number;
  /** Timer that finishes a fade-out stop (cleared on restart). */
  stopTimer: number | null;
}

/**
 * Plays up to 3 soundscapes simultaneously under a shared bus.
 *
 * The bus (`duckGain`) is supplied by the engine so a chime can duck all
 * soundscapes at once (FR-4 auto-duck −12 dB). All state changes are
 * reflected synchronously in `getActiveIds()` — the UI never inspects
 * audio nodes.
 */
export class SoundscapeMixer {
  private readonly ctx: AudioContext;
  private readonly bus: AudioNode;
  private readonly channels = new Map<string, Channel>();

  constructor(ctx: AudioContext, bus: AudioNode) {
    this.ctx = ctx;
    this.bus = bus;
  }

  /** Ids currently audible (fading-out channels excluded). */
  getActiveIds(): string[] {
    const ids: string[] = [];
    for (const [id, channel] of this.channels) {
      if (channel.stopTimer === null) {
        ids.push(id);
      }
    }
    return ids;
  }

  /** Count of channels not currently fading out. */
  getPlayingCount(): number {
    let count = 0;
    for (const channel of this.channels.values()) {
      if (channel.stopTimer === null) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Start a soundscape at `volumePercent` (0–100). Returns false when
   * the id is unknown, audio is unavailable, or the 3-sound cap is hit
   * (a fading-out channel does not count against the cap).
   */
  play(id: string, volumePercent: number): boolean {
    const def = getSoundscapeDef(id);
    if (!def) {
      return false;
    }
    const existing = this.channels.get(id);
    if (existing && existing.stopTimer === null) {
      // Already playing — just (re)set the volume.
      this.setVolume(id, volumePercent);
      return true;
    }
    if (existing) {
      // Fading out — cancel the stop and fade back in.
      if (existing.stopTimer !== null) {
        clearTimeout(
          existing.stopTimer as unknown as Parameters<typeof clearTimeout>[0],
        );
        existing.stopTimer = null;
      }
      this.rampChannel(existing, volumePercent);
      return true;
    }
    if (this.getPlayingCount() >= MAX_CONCURRENT_SOUNDCAPES) {
      return false;
    }
    try {
      // Generate first, then size the buffer to the (crossfade-
      // shortened) loop so the source loops the exact seamless region.
      const data = def.generate(this.ctx.sampleRate, seeded(id));
      const buffer = this.ctx.createBuffer(1, data.length, this.ctx.sampleRate);
      buffer.copyToChannel(data, 0);
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0, this.ctx.currentTime);
      gain.gain.linearRampToValueAtTime(
        this.volumeToGain(volumePercent),
        this.ctx.currentTime + FADE_SECONDS,
      );
      source.connect(gain).connect(this.bus);
      source.start();
      this.channels.set(id, {
        source,
        gain,
        volume: volumePercent,
        stopTimer: null,
      });
      return true;
    } catch (error) {
      ztoolkit.log(`Failed to start soundscape ${id}: ${String(error)}`);
      return false;
    }
  }

  /** Stop one soundscape with a 300 ms fade. */
  stop(id: string): void {
    const channel = this.channels.get(id);
    if (!channel) {
      return;
    }
    this.fadeOutAndRemove(id, channel);
  }

  /** Stop everything (used on shutdown and interval switches). */
  stopAll(): void {
    for (const id of [...this.channels.keys()]) {
      this.stop(id);
    }
  }

  /** Live volume update (0–100). */
  setVolume(id: string, volumePercent: number): void {
    const channel = this.channels.get(id);
    if (!channel) {
      return;
    }
    this.rampChannel(channel, volumePercent);
  }

  /**
   * Apply a full mix (FR-4): stop sounds not in the map, start missing
   * ones, update volumes. `volumes` maps sound id → 0–100.
   */
  applyMix(volumes: VolumeMap): void {
    for (const id of this.getActiveIds()) {
      if (!(id in volumes)) {
        this.stop(id);
      }
    }
    for (const [id, volume] of Object.entries(volumes)) {
      this.play(id, volume);
    }
  }

  /** Immediately teardown every channel (no fades — shutdown path). */
  dispose(): void {
    for (const [id, channel] of [...this.channels.entries()]) {
      if (channel.stopTimer !== null) {
        clearTimeout(
          channel.stopTimer as unknown as Parameters<typeof clearTimeout>[0],
        );
      }
      try {
        channel.source.stop();
      } catch {
        // Already stopped.
      }
      channel.source.disconnect();
      channel.gain.disconnect();
      this.channels.delete(id);
    }
  }

  private volumeToGain(volumePercent: number): number {
    // Perceptual (square) curve — quiet at the low end, as mixers behave.
    const v = Math.min(100, Math.max(0, volumePercent)) / 100;
    return v * v;
  }

  private rampChannel(channel: Channel, volumePercent: number): void {
    channel.volume = volumePercent;
    const now = this.ctx.currentTime;
    channel.gain.gain.cancelScheduledValues(now);
    channel.gain.gain.setValueAtTime(channel.gain.gain.value, now);
    channel.gain.gain.linearRampToValueAtTime(
      this.volumeToGain(volumePercent),
      now + 0.08,
    );
  }

  private fadeOutAndRemove(id: string, channel: Channel): void {
    if (channel.stopTimer !== null) {
      return; // Already fading.
    }
    const now = this.ctx.currentTime;
    channel.gain.gain.cancelScheduledValues(now);
    channel.gain.gain.setValueAtTime(channel.gain.gain.value, now);
    channel.gain.gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
    channel.stopTimer = setTimeout(
      () => {
        channel.stopTimer = null;
        try {
          channel.source.stop();
        } catch {
          // Already stopped.
        }
        channel.source.disconnect();
        channel.gain.disconnect();
        this.channels.delete(id);
      },
      (FADE_SECONDS + 0.1) * 1000,
    ) as unknown as number;
  }
}

/**
 * Convenience: the saved per-sound volumes (`soundVolumes` pref) for the
 * mixer UI. A sound is "on" when its volume is > 0.
 */
export function getSavedVolumes(): VolumeMap {
  return getVolumeMapPref("soundVolumes");
}

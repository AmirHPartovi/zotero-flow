/**
 * Pure DSP for the sound engine (FR-3 chimes & metronome, FR-4
 * soundscapes) — issue #4 spike outcome: **everything is synthesized at
 * runtime**, no audio files are bundled.
 *
 * Every function here is plain math on `Float32Array` (no AudioContext,
 * no DOM), so the whole layer runs identically inside a live Zotero and
 * inside the test suite. Deterministic seeding (`mulberry32`) makes the
 * generators reproducible; a final `makeLoopable` crossfade gives every
 * soundscape a seamless loop point without any audio-editing assets.
 */

// ---------------------------------------------------------------------------
// RNG
// ---------------------------------------------------------------------------

/**
 * Deterministic RNG (mulberry32). Same seed → same buffer, which is what
 * makes the generators unit-testable and the loop seams reproducible.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Noise generators
// ---------------------------------------------------------------------------

/** Uniform white noise in [-1, 1). */
export function whiteNoise(length: number, rng: () => number): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = rng() * 2 - 1;
  }
  return out;
}

/**
 * Brown noise — a leaky integrator over white noise (deep, steady).
 * The 1.02 leak prevents DC drift over long buffers.
 */
export function brownNoise(length: number, rng: () => number): Float32Array {
  const out = new Float32Array(length);
  let last = 0;
  for (let i = 0; i < length; i += 1) {
    const white = rng() * 2 - 1;
    last = (last + 0.02 * white) / 1.02;
    out[i] = last * 3.5;
  }
  return out;
}

/** Pink noise — Paul Kellet's refined filter (equal energy per octave). */
export function pinkNoise(length: number, rng: () => number): Float32Array {
  const out = new Float32Array(length);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  for (let i = 0; i < length; i += 1) {
    const white = rng() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    out[i] = pink * 0.11;
  }
  return out;
}

// ---------------------------------------------------------------------------
// One-pole filters (in place)
// ---------------------------------------------------------------------------

/** Simple RC one-pole low-pass. */
export function lowPass(
  data: Float32Array,
  sampleRate: number,
  cutoffHz: number,
): Float32Array {
  const dt = 1 / sampleRate;
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const alpha = dt / (rc + dt);
  let last = data[0] ?? 0;
  for (let i = 0; i < data.length; i += 1) {
    last += alpha * (data[i] - last);
    data[i] = last;
  }
  return data;
}

/** One-pole high-pass (signal minus its low-passed self). */
export function highPass(
  data: Float32Array,
  sampleRate: number,
  cutoffHz: number,
): Float32Array {
  const dt = 1 / sampleRate;
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const alpha = rc / (rc + dt);
  let prevIn = data[0] ?? 0;
  let prevOut = 0;
  for (let i = 0; i < data.length; i += 1) {
    const input = data[i];
    prevOut = alpha * (prevOut + input - prevIn);
    prevIn = input;
    data[i] = prevOut;
  }
  return data;
}

/** Band-pass as a cascade of the two one-poles. */
export function bandPass(
  data: Float32Array,
  sampleRate: number,
  loHz: number,
  hiHz: number,
): Float32Array {
  return lowPass(highPass(data, sampleRate, loHz), sampleRate, hiHz);
}

// ---------------------------------------------------------------------------
// Envelopes
// ---------------------------------------------------------------------------

/**
 * Random bump train used as a slow amplitude envelope (ocean swells,
 * wind gusts). Gaussian bumps at random intervals; output stays within
 * [1 - depth, 1].
 */
export function bumpEnvelope(
  length: number,
  sampleRate: number,
  minGapSeconds: number,
  maxGapSeconds: number,
  widthSeconds: number,
  depth: number,
  rng: () => number,
): Float32Array {
  const env = new Float32Array(length);
  const width = Math.max(1, Math.round(widthSeconds * sampleRate));
  let pos = rng() * maxGapSeconds * sampleRate;
  while (pos < length + width) {
    const center = Math.round(pos);
    const from = Math.max(0, center - width);
    const to = Math.min(length, center + width);
    for (let i = from; i < to; i += 1) {
      const x = (i - center) / width;
      env[i] += Math.exp(-x * x * 3);
    }
    pos +=
      (minGapSeconds + rng() * (maxGapSeconds - minGapSeconds)) * sampleRate;
  }
  for (let i = 0; i < length; i += 1) {
    env[i] = 1 - depth * Math.min(1, env[i]);
  }
  return env;
}

/** Multiply a signal by an envelope, in place. */
export function applyEnvelope(
  data: Float32Array,
  envelope: Float32Array,
): Float32Array {
  for (let i = 0; i < data.length; i += 1) {
    data[i] *= envelope[i] ?? 1;
  }
  return data;
}

/** Mix `source` into `target` at `gain` (target = target + gain*source). */
export function mixInto(
  target: Float32Array,
  source: Float32Array,
  gain: number,
): Float32Array {
  for (let i = 0; i < target.length; i += 1) {
    target[i] += gain * (source[i] ?? 0);
  }
  return target;
}

// ---------------------------------------------------------------------------
// Level utilities
// ---------------------------------------------------------------------------

/** Scale `data` so its peak magnitude equals `peak` (no-op if silent). */
export function normalize(data: Float32Array, peak: number): Float32Array {
  let max = 0;
  for (let i = 0; i < data.length; i += 1) {
    const magnitude = Math.abs(data[i]);
    if (magnitude > max) {
      max = magnitude;
    }
  }
  if (max > 0 && Number.isFinite(max)) {
    const scale = peak / max;
    for (let i = 0; i < data.length; i += 1) {
      data[i] *= scale;
    }
  }
  return data;
}

/** Short fade-in/out at the buffer edges to kill boundary clicks. */
export function applyEdgeFade(
  data: Float32Array,
  sampleRate: number,
  milliseconds: number,
): Float32Array {
  const n = Math.min(
    Math.floor((milliseconds / 1000) * sampleRate),
    Math.floor(data.length / 2),
  );
  for (let i = 0; i < n; i += 1) {
    const gain = i / n;
    data[i] *= gain;
    data[data.length - 1 - i] *= gain;
  }
  return data;
}

/** Root-mean-square magnitude (level sanity in tests and tuning). */
export function rms(data: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    sum += data[i] * data[i];
  }
  return Math.sqrt(sum / Math.max(1, data.length));
}

// ---------------------------------------------------------------------------
// Seamless looping
// ---------------------------------------------------------------------------

/**
 * Make a buffer loop without a seam by crossfading the tail into the
 * head and returning the shortened result (equal-power curves — correct
 * for uncorrelated noise material).
 *
 * The returned buffer has `data.length - n` samples; at the wrap point
 * the signal continues from the original tail into the original head,
 * so the discontinuity is no larger than the signal's own natural
 * sample-to-sample step.
 */
export function makeLoopable(
  data: Float32Array,
  crossfadeSamples: number,
): Float32Array {
  const n = Math.min(Math.floor(crossfadeSamples), Math.floor(data.length / 4));
  if (n <= 0) {
    return data;
  }
  const tailStart = data.length - n;
  for (let i = 0; i < n; i += 1) {
    const t = (i + 0.5) / n;
    const tail = data[tailStart + i];
    const head = data[i];
    data[i] =
      tail * Math.cos(t * Math.PI * 0.5) + head * Math.sin(t * Math.PI * 0.5);
  }
  return data.subarray(0, tailStart);
}

// ---------------------------------------------------------------------------
// One-shot synthesis: chimes & metronome (FR-3)
// ---------------------------------------------------------------------------

/** All chime kinds; "none" is handled by the engine, not synthesized. */
export type ChimeKind = "bell" | "digital" | "woodblock" | "chime" | "none";

/** Additive strike: partials with exponential decays. */
function additiveStrike(
  length: number,
  sampleRate: number,
  partials: Array<{ freq: number; amp: number; decay: number }>,
  startSample = 0,
): Float32Array {
  const out = new Float32Array(length);
  for (let i = startSample; i < length; i += 1) {
    const t = (i - startSample) / sampleRate;
    let sample = 0;
    for (const { freq, amp, decay } of partials) {
      sample += amp * Math.exp(-t / decay) * Math.sin(2 * Math.PI * freq * t);
    }
    out[i] = sample;
  }
  return out;
}

/** Bell — a single calm tubular strike (D5) with inharmonic shimmer. */
export function synthesizeBell(sampleRate: number): Float32Array {
  const seconds = 3.2;
  const length = Math.round(seconds * sampleRate);
  const out = additiveStrike(length, sampleRate, [
    { freq: 587.33, amp: 0.55, decay: 2.6 }, // D5
    { freq: 1174.66, amp: 0.14, decay: 1.6 }, // octave
    { freq: 1620.5, amp: 0.09, decay: 1.1 }, // inharmonic 2.76x
    { freq: 3171.6, amp: 0.05, decay: 0.7 }, // inharmonic 5.4x
  ]);
  return applyEdgeFade(normalize(out, 0.85), sampleRate, 6);
}

/** Chime — a soft ascending three-note arpeggio (E5 → G5 → B5). */
export function synthesizeChime(sampleRate: number): Float32Array {
  const seconds = 2.0;
  const length = Math.round(seconds * sampleRate);
  const out = new Float32Array(length);
  const notes = [659.25, 783.99, 987.77];
  notes.forEach((freq, index) => {
    const start = Math.round(index * 0.18 * sampleRate);
    const note = additiveStrike(
      length,
      sampleRate,
      [
        { freq, amp: 0.6, decay: 0.9 },
        { freq: freq * 2.01, amp: 0.12, decay: 0.5 },
      ],
      start,
    );
    mixInto(out, note, 1);
  });
  return applyEdgeFade(normalize(out, 0.8), sampleRate, 6);
}

/** Digital — two short band-limited square blips (A5, then E6). */
export function synthesizeDigital(sampleRate: number): Float32Array {
  const seconds = 0.42;
  const length = Math.round(seconds * sampleRate);
  const out = new Float32Array(length);
  const blipLength = Math.round(0.09 * sampleRate);
  const blipFreqs = [880, 1318.51];
  blipFreqs.forEach((freq, index) => {
    const start = Math.round((0.04 + index * 0.18) * sampleRate);
    for (let i = 0; i < blipLength && start + i < length; i += 1) {
      const t = i / sampleRate;
      // Band-limited square: fundamental + first two odd harmonics.
      const sample =
        Math.sin(2 * Math.PI * freq * t) +
        0.32 * Math.sin(2 * Math.PI * freq * 3 * t) +
        0.16 * Math.sin(2 * Math.PI * freq * 5 * t);
      // 10 ms soft edges.
      const edge = Math.min(1, i / (0.01 * sampleRate));
      const tail = Math.min(1, (blipLength - i) / (0.01 * sampleRate));
      out[start + i] += sample * edge * tail;
    }
  });
  return applyEdgeFade(normalize(out, 0.6), sampleRate, 4);
}

/** Wood block — a damped 820 Hz knock with a lower thump. */
export function synthesizeWoodblock(sampleRate: number): Float32Array {
  const seconds = 0.35;
  const length = Math.round(seconds * sampleRate);
  const out = additiveStrike(length, sampleRate, [
    { freq: 820, amp: 0.9, decay: 0.055 },
    { freq: 410, amp: 0.4, decay: 0.035 },
    { freq: 1750, amp: 0.18, decay: 0.025 },
  ]);
  // A short breath of filtered noise for the "wood" texture.
  const breath = bandPass(
    whiteNoise(length, mulberry32(7)),
    sampleRate,
    900,
    3200,
  );
  for (let i = 0; i < length; i += 1) {
    out[i] += 0.25 * breath[i] * Math.exp(-i / (0.02 * sampleRate));
  }
  return applyEdgeFade(normalize(out, 0.8), sampleRate, 4);
}

/** Metronome tick — a dry, quiet click (~2 kHz). */
export function synthesizeTick(sampleRate: number): Float32Array {
  const seconds = 0.06;
  const length = Math.round(seconds * sampleRate);
  const out = additiveStrike(length, sampleRate, [
    { freq: 2000, amp: 0.7, decay: 0.012 },
    { freq: 1000, amp: 0.3, decay: 0.008 },
  ]);
  const click = bandPass(
    whiteNoise(length, mulberry32(11)),
    sampleRate,
    1500,
    4500,
  );
  for (let i = 0; i < length; i += 1) {
    out[i] += 0.3 * click[i] * Math.exp(-i / (0.006 * sampleRate));
  }
  return applyEdgeFade(normalize(out, 0.5), sampleRate, 2);
}

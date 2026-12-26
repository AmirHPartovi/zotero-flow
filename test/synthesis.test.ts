import { assert } from "chai";
import {
  applyEdgeFade,
  brownNoise,
  bumpEnvelope,
  highPass,
  lowPass,
  makeLoopable,
  mixInto,
  mulberry32,
  normalize,
  pinkNoise,
  rms,
  synthesizeBell,
  synthesizeChime,
  synthesizeDigital,
  synthesizeTick,
  synthesizeWoodblock,
  whiteNoise,
} from "../src/sound/synthesis";
import { SOUNDSCAPES } from "../src/sound/soundscapes";

/**
 * Pure-DSP acceptance for the sound engine (FR-3 / FR-4, issue #4
 * spike). Everything here is math on Float32Array — no AudioContext —
 * so the suite runs inside a live Zotero and would run in Node too.
 */
const SR = 48000;

// Precomputed at module scope so describe bodies only *define* tests
// (mocha/no-setup-in-describe forbids member calls there).
const SOUNDSCAPE_CASES = SOUNDSCAPES.map((def) => ({
  id: def.id,
  seconds: def.seconds,
  generate: def.generate.bind(def),
}));

function assertFinite(data: Float32Array, label: string): void {
  // Scan in plain JS, assert once. Per-sample chai calls (with their
  // per-sample template-string messages) ran ~1000× slower and blew
  // mocha's 10 s timeout on Zotero 7 — the oldest supported runtime.
  let bad = -1;
  for (let i = 0; i < data.length; i += 1) {
    if (!Number.isFinite(data[i])) {
      bad = i;
      break;
    }
  }
  assert.equal(bad, -1, `${label}[${bad}] is not a finite number`);
}

function assertBounded(data: Float32Array, peak: number, label: string): void {
  // Same fast-scan approach as assertFinite; report the worst sample.
  let worst = 0;
  let worstAt = 0;
  for (let i = 0; i < data.length; i += 1) {
    const value = Math.abs(data[i]);
    if (value > worst) {
      worst = value;
      worstAt = i;
    }
  }
  assert.isAtMost(
    worst,
    peak,
    `${label}[${worstAt}] exceeds ±${peak} (worst ${worst})`,
  );
}

describe("sound synthesis (FR-3/FR-4, spike #4)", function () {
  describe("deterministic RNG", function () {
    it("reproduces the same sequence for the same seed", function () {
      const a = mulberry32(42);
      const b = mulberry32(42);
      for (let i = 0; i < 100; i += 1) {
        assert.equal(a(), b());
      }
    });

    it("differs between seeds and stays in [0, 1)", function () {
      const a = mulberry32(1);
      const b = mulberry32(2);
      let differences = 0;
      for (let i = 0; i < 100; i += 1) {
        const x = a();
        const y = b();
        assert.isAtLeast(x, 0);
        assert.isBelow(x, 1);
        if (x !== y) {
          differences += 1;
        }
      }
      assert.isAbove(differences, 90);
    });
  });

  describe("noise generators", function () {
    it("white noise is bounded and has expected energy", function () {
      const data = whiteNoise(SR, mulberry32(7));
      assert.lengthOf(data, SR);
      assertFinite(data, "white");
      assertBounded(data, 1, "white");
      // Uniform [-1,1) has RMS 1/sqrt(3) ≈ 0.577.
      assert.closeTo(rms(data), 0.577, 0.05);
    });

    it("brown noise is bounded and moves slowly (low frequency)", function () {
      const data = brownNoise(SR * 2, mulberry32(9));
      assertFinite(data, "brown");
      assertBounded(data, 1.5, "brown");
      // Consecutive-sample steps stay small — that is what makes brown
      // noise sound deep instead of hissy.
      let bigSteps = 0;
      for (let i = 1; i < data.length; i += 1) {
        if (Math.abs(data[i] - data[i - 1]) > 0.1) {
          bigSteps += 1;
        }
      }
      assert.isBelow(bigSteps / data.length, 0.01);
    });

    it("pink noise is bounded and audible", function () {
      const data = pinkNoise(SR, mulberry32(11));
      assertFinite(data, "pink");
      assertBounded(data, 1, "pink");
      assert.isAbove(rms(data), 0.03);
      assert.isBelow(rms(data), 0.5);
    });
  });

  describe("one-pole filters", function () {
    it("low-pass attenuates highs and keeps lows", function () {
      const length = SR; // 1 s
      const high = new Float32Array(length);
      const low = new Float32Array(length);
      for (let i = 0; i < length; i += 1) {
        high[i] = Math.sin((2 * Math.PI * 5000 * i) / SR);
        low[i] = Math.sin((2 * Math.PI * 100 * i) / SR);
      }
      const filteredHigh = rms(lowPass(high.slice(), SR, 400));
      const filteredLow = rms(lowPass(low.slice(), SR, 400));
      assert.isBelow(filteredHigh, 0.15, "5 kHz should be crushed by LP@400");
      assert.isAbove(filteredLow, 0.6, "100 Hz should pass LP@400");
    });

    it("high-pass attenuates lows and keeps highs", function () {
      const length = SR;
      const high = new Float32Array(length);
      const low = new Float32Array(length);
      for (let i = 0; i < length; i += 1) {
        high[i] = Math.sin((2 * Math.PI * 4000 * i) / SR);
        low[i] = Math.sin((2 * Math.PI * 60 * i) / SR);
      }
      const filteredHigh = rms(highPass(high.slice(), SR, 400));
      const filteredLow = rms(highPass(low.slice(), SR, 400));
      assert.isAbove(filteredHigh, 0.6, "4 kHz should pass HP@400");
      assert.isBelow(filteredLow, 0.15, "60 Hz should be crushed by HP@400");
    });
  });

  describe("envelopes and mixing", function () {
    it("bump envelope stays within [1-depth, 1]", function () {
      const env = bumpEnvelope(SR * 10, SR, 3, 7, 2, 0.5, mulberry32(3));
      assertFinite(env, "envelope");
      // Range check in one plain pass (see assertFinite for why not
      // per-sample assertions).
      let lowest = Infinity;
      let highest = -Infinity;
      for (let i = 0; i < env.length; i += 1) {
        const value = env[i];
        if (value < lowest) {
          lowest = value;
        }
        if (value > highest) {
          highest = value;
        }
      }
      assert.isAtLeast(lowest, 0.5 - 1e-6);
      assert.isAtMost(highest, 1 + 1e-6);
    });

    it("mixInto adds scaled signal", function () {
      const target = new Float32Array([1, 2, 3]);
      const source = new Float32Array([10, 20, 30]);
      mixInto(target, source, 0.5);
      assert.deepEqual([...target], [6, 12, 18]);
    });

    it("normalize hits the target peak exactly", function () {
      const data = normalize(new Float32Array([0.1, -0.3, 0.25]), 0.9);
      let peak = 0;
      for (const value of data) {
        peak = Math.max(peak, Math.abs(value));
      }
      assert.closeTo(peak, 0.9, 1e-6);
    });

    it("edge fade starts and ends at (near) silence", function () {
      const data = applyEdgeFade(new Float32Array(SR / 10).fill(1), SR, 10);
      assert.isBelow(Math.abs(data[0] ?? 0), 0.02);
      assert.isBelow(Math.abs(data[data.length - 1] ?? 0), 0.02);
      assert.isAbove(Math.abs(data[Math.floor(data.length / 2)] ?? 0), 0.9);
    });
  });

  describe("seamless looping", function () {
    it("returns a buffer shortened by the crossfade", function () {
      const data = whiteNoise(1000, mulberry32(5));
      const looped = makeLoopable(data.slice(), 100);
      assert.lengthOf(looped, 900);
      assertFinite(looped, "looped");
    });

    it("makes the wrap seam no worse than natural sample steps", function () {
      // Brown noise has tiny natural steps; a raw wrap would jump.
      const raw = brownNoise(SR * 5, mulberry32(21));
      const naturalSteps: number[] = [];
      for (let i = 1; i < raw.length; i += 1) {
        naturalSteps.push(Math.abs(raw[i] - raw[i - 1]));
      }
      naturalSteps.sort((a, b) => a - b);
      const medianStep = naturalSteps[Math.floor(naturalSteps.length / 2)] ?? 0;

      const looped = makeLoopable(raw.slice(), Math.round(0.1 * SR));
      const seamStep = Math.abs(
        (looped[0] ?? 0) - (looped[looped.length - 1] ?? 0),
      );
      // The crossfade blends head+tail; the seam may reach a few natural
      // steps, but never the raw end-to-end jump of unrelated samples.
      assert.isBelow(
        seamStep,
        Math.max(6 * medianStep, 0.02),
        "loop seam should be smooth relative to the signal",
      );
    });
  });

  describe("chime & tick one-shots (FR-3)", function () {
    const cases: Array<[string, (sr: number) => Float32Array, number]> = [
      ["bell", synthesizeBell, 2.5],
      ["chime", synthesizeChime, 1.5],
      ["digital", synthesizeDigital, 0.3],
      ["woodblock", synthesizeWoodblock, 0.25],
      ["tick", synthesizeTick, 0.04],
    ];
    for (const [name, synthesize, minSeconds] of cases) {
      it(`${name} synthesizes a bounded, decaying one-shot`, function () {
        const data = synthesize(SR);
        assert.isAtLeast(data.length, minSeconds * SR * 0.9);
        assertFinite(data, name);
        assertBounded(data, 1, name);
        assert.isAbove(rms(data), 0.01, `${name} must have energy`);
        // The tail must have decayed (no clipped ending).
        const tail = data.subarray(data.length - 100);
        assert.isBelow(rms(tail), 0.05, `${name} must decay to silence`);
      });
    }
  });

  describe("soundscape library (FR-4)", function () {
    it("ships exactly the ten documented sounds", function () {
      assert.deepEqual(
        SOUNDSCAPES.map((def) => def.id),
        [
          "rain",
          "brown",
          "pink",
          "cafe",
          "fireplace",
          "forest",
          "waves",
          "wind",
          "crickets",
          "keyboard",
        ],
      );
    });

    for (const { id, seconds, generate } of SOUNDSCAPE_CASES) {
      it(`${id} generates a bounded, seamless, audible loop`, function () {
        // A lower sample rate keeps the suite fast; the math is
        // rate-independent.
        const sr = 22050;
        const data = generate(sr, mulberry32(77));
        assert.isAtLeast(data.length, (seconds - 1) * sr);
        assertFinite(data, id);
        assertBounded(data, 1, id);
        assert.isAbove(rms(data), 0.01, `${id} must be audible`);
        // Loop seam: no jump larger than a few natural steps.
        const seamStep = Math.abs(
          (data[0] ?? 0) - (data[data.length - 1] ?? 0),
        );
        const steps: number[] = [];
        for (
          let i = 1;
          i < data.length;
          i += Math.max(1, Math.floor(data.length / 5000))
        ) {
          steps.push(Math.abs(data[i] - data[i - 1]));
        }
        steps.sort((a, b) => a - b);
        const medianStep = steps[Math.floor(steps.length / 2)] ?? 0;
        assert.isBelow(
          seamStep,
          Math.max(6 * medianStep, 0.05),
          `${id} loop seam should be smooth`,
        );
      });
    }
  });
});

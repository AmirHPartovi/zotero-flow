import { assert } from "chai";
import { SoundEngine } from "../src/sound/engine";
import { MAX_CONCURRENT_SOUNDCAPES } from "../src/sound/soundscapes";

/**
 * Live audio acceptance — the issue #4 spike, re-run on every CI smoke
 * job: WebAudio works in Zotero's chrome-privileged plugin context, and
 * every engine path (chime, metronome, mixer) executes without error.
 * Audible quality is covered by the manual smoke checklist; what this
 * suite proves is that the API path exists and nothing throws.
 *
 * One engine (and therefore one AudioContext) is shared by the suite —
 * browsers cap concurrent contexts, so per-test construction would be
 * flaky.
 */
describe("sound engine in live Zotero (FR-3/FR-4, spike #4)", function () {
  let engine: SoundEngine;

  before(function () {
    engine = new SoundEngine();
  });

  after(function () {
    engine.dispose();
  });

  afterEach(function () {
    engine.mixer?.stopAll();
    engine.stopMetronome();
  });

  it("resolves an AudioContext in the chrome context", function () {
    // The spike: if this fails, the documented fallback (sound-less
    // notifications) has to be activated — see ARCHITECTURE §7.
    assert.isTrue(
      engine.isAvailable(),
      "AudioContext is unavailable in this Zotero — spike #4 fallback needed",
    );
  });

  it("plays every chime kind without throwing", function () {
    if (!engine.isAvailable()) {
      this.skip();
    }
    for (const kind of ["bell", "digital", "woodblock", "chime"] as const) {
      engine.playChime(kind);
    }
  });

  it("starts and stops the metronome cleanly", function () {
    if (!engine.isAvailable()) {
      this.skip();
    }
    assert.isFalse(engine.isMetronomeRunning());
    engine.startMetronome();
    assert.isTrue(engine.isMetronomeRunning());
    engine.stopMetronome();
    assert.isFalse(engine.isMetronomeRunning());
    // A second stop is a no-op, a restart works.
    engine.stopMetronome();
    engine.startMetronome();
    assert.isTrue(engine.isMetronomeRunning());
  });

  it("mixer plays soundscapes and enforces the 3-sound cap", function () {
    if (!engine.isAvailable() || !engine.mixer) {
      this.skip();
    }
    const mixer = engine.mixer;
    assert.isTrue(mixer.play("rain", 40));
    assert.isTrue(mixer.play("cafe", 25));
    assert.isTrue(mixer.play("brown", 60));
    assert.equal(mixer.getPlayingCount(), MAX_CONCURRENT_SOUNDCAPES);
    // The 4th concurrent sound is refused (FR-4).
    assert.isFalse(mixer.play("waves", 30));
    assert.deepEqual([...mixer.getActiveIds()].sort(), [
      "brown",
      "cafe",
      "rain",
    ]);
    // Unknown ids are refused without side effects.
    assert.isFalse(mixer.play("orchestra", 50));
  });

  it("replaying a playing sound updates its volume instead of duplicating", function () {
    if (!engine.isAvailable() || !engine.mixer) {
      this.skip();
    }
    const mixer = engine.mixer;
    assert.isTrue(mixer.play("rain", 40));
    assert.isTrue(mixer.play("rain", 70));
    assert.equal(mixer.getPlayingCount(), 1, "no duplicate channel");
  });

  it("a fading-out channel does not count against the cap", function () {
    if (!engine.isAvailable() || !engine.mixer) {
      this.skip();
    }
    const mixer = engine.mixer;
    assert.isTrue(mixer.play("rain", 40));
    assert.isTrue(mixer.play("cafe", 25));
    assert.isTrue(mixer.play("brown", 60));
    mixer.stop("cafe"); // starts a 300 ms fade — the slot frees immediately
    assert.equal(mixer.getPlayingCount(), 2);
    assert.isTrue(
      mixer.play("waves", 30),
      "a fading channel must not block a new sound",
    );
  });

  it("applyMix swaps the playing set (remembered mixes, FR-4)", function () {
    if (!engine.isAvailable() || !engine.mixer) {
      this.skip();
    }
    const mixer = engine.mixer;
    mixer.applyMix({ rain: 40, cafe: 25 });
    assert.equal(mixer.getPlayingCount(), 2);
    mixer.applyMix({ rain: 40, waves: 55 });
    assert.equal(mixer.getPlayingCount(), 2);
    assert.deepEqual(
      [...mixer.getActiveIds()].sort(),
      ["rain", "waves"],
      "cafe should be swapped out for waves",
    );
  });
});

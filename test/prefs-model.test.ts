import { assert } from "chai";
import { config } from "../package.json";
import {
  getPercentPref,
  getVolumeMapPref,
  parseShortcutPref,
  setPref,
  setVolumeMapPref,
} from "../src/store/prefs";

/**
 * The preference data model is the single source of truth shared by
 * docs/ARCHITECTURE.md §4, addon/prefs.js and src/store/prefs.ts.
 * This suite fails when any of them drift apart.
 */
const PREFS_MODEL: Record<string, string | number | boolean> = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  cycleLength: 4,
  autoStartBreaks: true,
  autoStartFocus: false,
  resumeOnRestart: true,
  chimeFocus: "bell",
  chimeBreak: "chime",
  chimeVolume: 70,
  metronome: false,
  metronomeVolume: 40,
  muteAll: false,
  toastNotifications: true,
  systemNotifications: true,
  masterVolume: 70,
  soundVolumes: "{}",
  mixFocus: "{}",
  mixBreak: "{}",
  duckingEnabled: true,
  shortcutStartPause: "accel shift F",
  shortcutSkip: "accel shift N",
  shortcutPopover: "accel shift D",
  shortcutScroll: "accel alt S",
  shortcutZen: "accel alt Z",
  commitmentMode: false,
  tagColors:
    '{"Reading":"#FF5A36","Writing":"#7C6BFF","Review":"#2FB8A8","Admin":"#F5A623"}',
  goalMode: "minutes",
  goalMinutes: 120,
  goalSessions: 8,
  dayStartHour: 0,
  titleCountdown: false,
  scrollDefaultSpeed: 16,
  scrollPresets: "4,16,64",
  scrollSpeeds: "{}",
  autopilot: false,
  scrollPillAutoShow: true,
  scrollPillCollapsed: false,
  accent: "ember",
  reducedMotion: "system",
};

// Titles and keys are precomputed so the describe body only *defines*
// tests (mocha/no-setup-in-describe forbids calls there).
const PREF_ENTRIES = Object.entries(PREFS_MODEL).map(([key, expected]) => ({
  key,
  expected,
  literal: JSON.stringify(expected),
}));

describe("preference data model", function () {
  for (const { key, expected, literal } of PREF_ENTRIES) {
    it(`should register default ${key} = ${literal}`, function () {
      const value = Zotero.Prefs.get(
        `${config.prefsPrefix}.${key}`,
        true,
      ) as unknown;
      assert.isDefined(
        value,
        `${key} is not registered — check addon/prefs.js`,
      );
      assert.strictEqual(value, expected);
      assert.strictEqual(
        typeof value,
        typeof expected,
        `${key} has the wrong type`,
      );
    });
  }

  it("should register exactly the documented set of prefs", function () {
    // Nothing extra, nothing missing — keeps the model in sync with
    // docs/ARCHITECTURE.md §4. (getChildList returns full pref paths.)
    const documented = new Set(
      PREF_ENTRIES.map((entry) => `${config.prefsPrefix}.${entry.key}`),
    );
    const childList: string[] = Zotero.Prefs.rootBranch.getChildList(
      config.prefsPrefix,
      {},
    );
    for (const full of childList) {
      assert.isTrue(
        documented.has(full),
        `unexpected pref ${full} — update docs/ARCHITECTURE.md §4 and this test`,
      );
    }
  });

  describe("volume map prefs (mixer)", function () {
    const KEY = "soundVolumes" as const;

    afterEach(function () {
      // Restore the documented default so later suites see clean state.
      setPref(KEY, "{}");
    });

    it("round-trips a volume map through its JSON pref", function () {
      setVolumeMapPref(KEY, { rain: 40, cafe: 25, brown: 100 });
      assert.deepEqual(getVolumeMapPref(KEY), {
        rain: 40,
        cafe: 25,
        brown: 100,
      });
    });

    it("drops zero, negative and invalid entries", function () {
      setVolumeMapPref(KEY, {
        rain: 40,
        off: 0,
        negative: -10,
        broken: "x",
      });
      assert.deepEqual(getVolumeMapPref(KEY), { rain: 40 });
    });

    it("clamps volumes above 100", function () {
      setVolumeMapPref(KEY, { rain: 250 });
      assert.deepEqual(getVolumeMapPref(KEY), { rain: 100 });
    });

    it("treats corrupt JSON as an empty mix", function () {
      setPref(KEY, "{{{not json");
      assert.deepEqual(getVolumeMapPref(KEY), {});
    });
  });

  describe("shortcut prefs", function () {
    afterEach(function () {
      setPref("shortcutStartPause", "accel shift F");
    });

    it("parses modifiers and a single-character key", function () {
      setPref("shortcutStartPause", "accel shift F");
      assert.deepEqual(parseShortcutPref("shortcutStartPause"), {
        modifiers: "accel shift",
        key: "F",
      });
      // Lowercase input normalizes to upper.
      setPref("shortcutStartPause", "accel f");
      assert.deepEqual(parseShortcutPref("shortcutStartPause"), {
        modifiers: "accel",
        key: "F",
      });
    });

    it("disables on 'none' or unparseable values", function () {
      setPref("shortcutStartPause", "none");
      assert.isNull(parseShortcutPref("shortcutStartPause"));
      setPref("shortcutStartPause", "");
      assert.isNull(parseShortcutPref("shortcutStartPause"));
      // Multi-character tokens are not single keys.
      setPref("shortcutStartPause", "accel Enter");
      assert.isNull(parseShortcutPref("shortcutStartPause"));
    });
  });

  describe("percentage prefs", function () {
    afterEach(function () {
      setPref("chimeVolume", 70);
    });

    it("clamps numbers into 0–100", function () {
      setPref("chimeVolume", 250);
      assert.equal(getPercentPref("chimeVolume", 70), 100);
      setPref("chimeVolume", -5);
      assert.equal(getPercentPref("chimeVolume", 70), 0);
    });

    it("survives string writes from the preference pane binding", function () {
      // Zotero.Prefs.set() coerces to the pref's *existing* type (the
      // pref service has no transient strings): a numeric string from
      // the `preference=` binding lands as the number itself…
      setPref("chimeVolume", "55" as unknown as number);
      assert.equal(getPercentPref("chimeVolume", 70), 55);
      // …and an unparseable string is converted to int32 0 by
      // setIntPref before the reader ever sees it — indistinguishable
      // from a real 0.
      setPref("chimeVolume", "garbage" as unknown as number);
      assert.equal(getPercentPref("chimeVolume", 70), 0);

      // A genuinely string-typed value must not poison the math either.
      // The pref service refuses to change the type of a pref with a
      // registered default (NS_ERROR_UNEXPECTED), so delete the pref
      // first — after that, a string write creates a string-typed pref,
      // exactly like a pref that was first written by foreign code.
      const key = `${config.prefsPrefix}.chimeVolume`;
      Services.prefs.deleteBranch(key);
      Services.prefs.setStringPref(key, "81");
      assert.equal(getPercentPref("chimeVolume", 70), 81);
      Services.prefs.setStringPref(key, "garbage");
      assert.equal(
        getPercentPref("chimeVolume", 70),
        70,
        "unparseable values fall back to the documented default",
      );

      // Restore an int-typed pref for the rest of the suite (the
      // registered default was removed with the branch).
      Services.prefs.deleteBranch(key);
      setPref("chimeVolume", 70);
      assert.strictEqual(
        Services.prefs.getPrefType(key),
        Services.prefs.PREF_INT,
        "chimeVolume is int-typed again",
      );
    });
  });
});

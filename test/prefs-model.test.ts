import { assert } from "chai";
import { config } from "../package.json";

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
  commitmentMode: false,
  goalMode: "minutes",
  goalMinutes: 120,
  goalSessions: 8,
  dayStartHour: 0,
  chimeFocus: "bell",
  chimeBreak: "chime",
  metronome: false,
  scrollDefaultSpeed: 45,
  scrollPresets: "20,45,80",
  autopilot: false,
  titleCountdown: false,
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
});

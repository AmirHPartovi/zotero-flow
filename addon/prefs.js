// Default preferences — keys are prefixed with `extensions.zotero.flow.*`
// at build time (see zotero-plugin.config.ts -> build.prefs.prefix).
// This is the single source of truth for the preference data model
// (docs/ARCHITECTURE.md §4). Arrays are stored as comma-separated strings;
// mixer maps are stored as JSON strings (see src/store/prefs.ts helpers).

// --- Timer (FR-1) ---------------------------------------------------
pref("focusMinutes", 25);
pref("shortBreakMinutes", 5);
pref("longBreakMinutes", 15);
pref("cycleLength", 4);
pref("autoStartBreaks", true);
pref("autoStartFocus", false);
pref("resumeOnRestart", true);

// --- Sound engine (FR-3) ---------------------------------------------
// Chime ids: bell | digital | woodblock | chime | none
pref("chimeFocus", "bell");
pref("chimeBreak", "chime");
pref("chimeVolume", 70); // 0–100
pref("metronome", false);
pref("metronomeVolume", 40); // 0–100
pref("muteAll", false);

// --- Notifications (FR-3) --------------------------------------------
pref("toastNotifications", true);
pref("systemNotifications", true);

// --- Soundscape mixer (FR-4) ------------------------------------------
// masterVolume applies to every audio path (chimes + soundscapes).
pref("masterVolume", 70); // 0–100
// Per-sound volume map as JSON: {"rain":40,"cafe":25} (0–100 each).
// A sound is "on" when its volume is > 0 in the active view.
pref("soundVolumes", "{}");
// Remembered mixes applied on interval switch (FR-4). Empty = keep manual.
pref("mixFocus", "{}");
pref("mixBreak", "{}");
pref("duckingEnabled", true);

// --- Keyboard shortcuts (#9 / FR-2) -----------------------------------
// Format: space-separated XUL tokens, last token is the key:
// "accel shift F" → modifiers "accel shift", key "F".
// "none" disables a shortcut.
pref("shortcutStartPause", "accel shift F");
pref("shortcutSkip", "accel shift N");
pref("shortcutPopover", "accel shift D");
// Auto-scroll toggle (#16 / FR-10, AUTO-SCROLL §2.1: Ctrl/Cmd+Alt+S).
pref("shortcutScroll", "accel alt S");
// Zen mode toggle (#23 / FR-14: Ctrl/Cmd+Alt+Z — the reader-scoped
// pair of the auto-scroll key).
pref("shortcutZen", "accel alt Z");

// --- Behavior ---------------------------------------------------------
pref("commitmentMode", false);
// Session tag palette (FR-9 / #14) — tag → hex color, the contract the
// statistics chart (FR-12) and the CSV export (FR-13) read.
pref(
  "tagColors",
  '{"Reading":"#FF5A36","Writing":"#7C6BFF","Review":"#2FB8A8","Admin":"#F5A623"}',
);
pref("goalMode", "minutes");
pref("goalMinutes", 120);
pref("goalSessions", 8);
pref("dayStartHour", 0);
pref("titleCountdown", false);

// --- Auto-scroll (FR-10, Phase 3) --------------------------------------
// Reading paces: the default is the Steady preset (16 px/s — about a
// page a minute at 100 % zoom); Slow / Steady / Brisk are the pill's
// one-tap chips (#70: 4 / 16 / 64).
pref("scrollDefaultSpeed", 16);
pref("scrollPresets", "4,16,64");
// Per-reader-type last speed as JSON: {"pdf":60} (#16 / FR-10 §2.1:
// PDF / EPUB / snapshot each remember their last speed; falls back to
// scrollDefaultSpeed for types with no entry yet).
pref("scrollSpeeds", "{}");
pref("autopilot", false);
// The auto-scroll tab is present in every open reader (#67): mounted
// collapsed when a reader opens or is selected, no run until play.
// Presence only — scrollPillCollapsed still decides raised vs. sunk.
pref("scrollPillAutoShow", true);
// The pill opens collapsed to its bottom edge (the "show controls" tab)
// until expanded again — remembered across runs.
pref("scrollPillCollapsed", false);

// --- Appearance (FR-15, Phase 5) ----------------------------------------
pref("accent", "ember");
pref("reducedMotion", "system");

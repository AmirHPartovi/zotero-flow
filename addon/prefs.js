// Default preferences — keys are prefixed with `extensions.zotero.flow.*`
// at build time (see zotero-plugin.config.ts -> build.prefs.prefix).
// This is the single source of truth for the preference data model
// (docs/ARCHITECTURE.md §4). Arrays are stored as comma-separated strings.
pref("focusMinutes", 25);
pref("shortBreakMinutes", 5);
pref("longBreakMinutes", 15);
pref("cycleLength", 4);
pref("autoStartBreaks", true);
pref("autoStartFocus", false);
pref("resumeOnRestart", true);
pref("commitmentMode", false);
pref("goalMode", "minutes");
pref("goalMinutes", 120);
pref("goalSessions", 8);
pref("dayStartHour", 0);
pref("chimeFocus", "bell");
pref("chimeBreak", "chime");
pref("metronome", false);
pref("scrollDefaultSpeed", 45);
pref("scrollPresets", "20,45,80");
pref("autopilot", false);
pref("titleCountdown", false);
pref("accent", "ember");
pref("reducedMotion", "system");

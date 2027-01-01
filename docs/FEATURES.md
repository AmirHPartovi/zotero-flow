# Feature specification

This is the complete specification for Zotero Flow. Requirements are numbered **FR-1 … FR-17** and referenced by the phase issues. "Flow parity" notes anchor each requirement to the researched behavior of the [Flow app](RESEARCH.md#1-flow-app--feature-inventory). Defaults are chosen to match Flow's out-of-box behavior where a Flow default is known; otherwise they are marked as our own choice.

## FR-1 Timer engine

**Flow parity:** pomodoro with work intervals and breaks; configurable durations, cycles and auto-start.

- Interval types: **Focus** (default 25 min, range 1–180), **Short break** (default 5, range 1–30), **Long break** (default 15, range 1–60)
- **Cycle length**: long break after every N focus sessions (default 4, range 2–8)
- **Auto-start** toggles, independent for breaks and focus (defaults: breaks auto-start ON, focus OFF)
- Controls: start, pause, resume, skip (next interval), reset cycle
- The engine is a pure state machine (no DOM), unit-testable in Node
- **Persistence:** on Zotero quit, running state is stored (phase, remaining, elapsed); on restart the timer resumes with the correct remaining time. A pref offers "pause on quit" instead
- At each interval end: log the session, fire notification + chime, advance the cycle
- **Session dots:** N dots = cycle length; each completed focus session fills one dot; the current session pulses

**Prefs:** `extensions.zotero.flow.focusMinutes`, `.shortBreakMinutes`, `.longBreakMinutes`, `.cycleLength`, `.autoStartBreaks`, `.autoStartFocus`, `.resumeOnRestart`

**Acceptance:** kill Zotero mid-focus → relaunch → remaining time is correct; skip/limits behave; cycle dots advance 4→long break.

## FR-2 Presence: chip, popover, title, HUD

**Flow parity:** menu-bar countdown; floating timer; black minimal timer with session dots.

- **Toolbar chip** (always visible, every main window): idle → dot + "Flow"; running → live `mm:ss` with a 24 px micro progress arc; break → teal variant; commitment mode → lock glyph
- **Timer popover** (click chip; ~340 × 460 px): 120 px progress ring with countdown, interval label, session dots, interval switcher (Focus / Short / Long), task row (auto-filled, editable), controls (skip / pause / stop), footer with streak + daily-goal progress, soundscape quick-toggle, gear → preferences
- **Window-title countdown** (optional, default off): append `(18:42)` to the main window title while focusing
- **Focus HUD** (P5): mini ring in the reader corner during zen mode

**Acceptance:** chip updates every second with zero noticeable CPU; popover opens/closes with `Esc`; two main windows each show a synced chip.

## FR-3 Interval sounds & notifications

**Flow parity:** customizable notification sounds for end of Flow and end of Break; break-reminder notifications; metronome for deep focus.

- End-of-focus chime and end-of-break chime selectable **separately** (Bell / Digital / Wood block / Chime / None), each with preview button
- **Metronome tick** during focus (default off) with volume control; the timer page's soundscape strip carries the metronome and mute-all toggles (#69), so both are one click away mid-session and stay in step with the pane's checkboxes
- Toast in-app (bottom-right, auto-dismiss 6 s, clickable actions) and a **system notification** (title/body per interval type) with actions: *Start focus* / *Take a break*
- All sounds are synthesized at runtime via WebAudio — nothing bundled, nothing to license (see [SOUNDS.md](../SOUNDS.md) for the technique behind every sound)

**Acceptance:** chimes play with no perceptible delay at interval end; notification actions start the correct next interval; mute-all pref respected.

## FR-4 Ambient soundscape library & mixer (v1, free)

**Flow parity:** soundscapes are a paid feature in Flow — here they ship free in v1.

- Ten procedural loops synthesized at runtime: Rain, Brown noise, Pink noise, Café, Fireplace, Forest, Waves, Wind, Night crickets, Keyboard café — seamless loop points by construction (equal-power crossfade at the loop point)
- **Mixer:** play up to 3 sounds simultaneously; per-sound volume 0–100 %; master volume; last mix remembered per interval type (e.g., rain while focusing, silence on breaks — configurable)
- Auto-duck (−12 dB) while a chime/notification plays; crossfade 300 ms on start/stop
- Per-sound documentation (`SOUNDS.md`): the synthesis technique for every loop — zero bundled assets, zero licensing surface

**Acceptance:** 3-sound mix loops seamlessly for 25 min without clicks; volume changes apply live; switching intervals applies the remembered mix.

## FR-5 Commitment mode

**Flow parity:** commitment mode for self-control.

- Off by default; when ON, during **focus** intervals the skip and stop controls are disabled
- Switch it from the popover header (#71): a toggle beside the title shows a closed lock while commitment mode is on and an open lock while it is off (`aria-pressed` mirrors the pref); the Behavior pane's checkbox is the same pref
- The lock is engaged **per focus interval** (#71): turning commitment mode off mid-interval does not lift a lock that is already engaged — that interval keeps its lock until it ends, so the 3-second hold remains the only early exit; turning it on during an unlocked focus interval locks that interval at once
- Emergency exit exists (never trap the user): a "End session early" affordance appears on hover, requiring a **3-second press-and-hold**; the session is then logged with `broken: true`
- Breaks are always skippable (matches pomodoro practice; Flow's commitment applies to focus)
- The chip shows a lock glyph while a focus interval is locked

**Acceptance:** with commitment ON, no button, shortcut or menu item ends a focus interval early except the 3-second hold; the broken session is visible in the log.

## FR-6 Daily goal & streaks

**Flow parity:** streak feature (premium in Flow); daily goal.

- Goal in **minutes (default 120) or sessions (default 8)**; day boundary at local midnight with configurable day start (00:00–06:00)
- Progress surfaces: popover footer (bar + "6/8"), the today tally beneath the popover's ring (#73 — the day's completed focus sessions and focus time, from the same snapshot the footer reads, so the two can never disagree), chip tooltip, statistics KPI
- **Streak** = consecutive days meeting the goal; **always recalculated from the session log** (never a stored counter that could drift), shown as current + best
- Today counts toward the streak the moment the goal is met; a session log edit recalculates instantly

**Acceptance:** editing/deleting sessions changes the streak correctly; day-start offset respected at the chosen local time.

## FR-7 Task & project linking (items & collections)

**Flow parity:** tasks & projects — reimagined as Zotero-native objects.

- A session's **task** is a Zotero **item** (the paper being read); its **project** is a **collection**
- **Auto-detect:** when a session starts, the item open in the active reader tab is preselected; if the library tab is focused, the selected item is used
- Manual override: item/collection search picker; **free-text fallback** for non-library tasks (e.g., "Grant proposal")
- Sessions store item ID + collection ID snapshot (title/ID frozen at session time, so log entries survive item deletion)
- Clicking a past session's task selects the item in the library or opens it in the reader

**Acceptance:** start a session while reading a PDF → session is attributed to that item and its collection without any typing.

## FR-8 Session log & interruptions

**Flow parity:** sessions overview & details; delete sessions; manually add sessions; grouped by date; total duration of interruptions in Edit Session view.

- Every interval is logged: start/end timestamps, planned vs actual minutes, type, item/collection, tags, note, completed/broken flags
- **Interruption tracking:** while a focus interval runs, time with the Zotero window unfocused (or no reader tab active) accumulates as interruptions; total shown in session details
- Log view grouped by date with per-day totals; edit (times, task, tags, note), delete, and **manual add** (sessions completed away from Zotero)
- Broken sessions are visually distinct but kept (honesty over guilt)

**Acceptance:** switching to a browser for 4 minutes mid-session records ~4 min of interruptions; a manually added session counts toward the day's goal.

## FR-9 Session tags

**Flow parity:** tags to organize sessions; color-coded bars in the statistics chart.

- Tags per session with a color dot each (default palette: Reading, Writing, Review, Admin)
- Suggestions surfaced from the linked item's tags, then the tag palette (every configured tag, so the first tag is one click — #66), then recently used tags. **A suggestion adopts on the press itself** — the item picker's rule, so no focus move can close the list before the click lands; the arrow keys walk into the list and Enter adopts, and the editor stays open while focus is inside it
- **One global tag list, one page (UI-UX §2.8).** A tag becomes global the moment the plugin uses it — typed into the timer, adopted from a suggestion, or worn by a logged session — and the popover's **Session tags** page lists every one of them, each with its color and the number of sessions wearing it: add, recolor, rename and delete. Renaming or deleting may also update past sessions (asked first); a delete never deletes a session. The tag editor's "Manage tags…" row and the preference pane's button both open the page — the pane's Session tags section is only the door
- **Every tag has a color (#65):** a new tag gets an automatic color the moment it is typed, and one resolver colors the chips, the log and the chart
- Tags drive statistics color-coding (FR-12)

**Acceptance:** a session tagged "Review" contributes a teal segment to the chart's bar.

## FR-10 Auto-scroll (all readers)

Full specification in [AUTO-SCROLL.md](AUTO-SCROLL.md). Summary:

- Continuous auto-scroll for the **PDF, EPUB and snapshot** readers at 1–200 px/s (default 16 — the Steady preset), zoom-compensated
- Floating control island (play/pause, a − / + stepper, slider, presets 4/16/64, direction, collapse to a bottom-edge tab, close, auto-hide); keyboard shortcuts
- **The tab is always there (#67):** every open reader shows the collapsed bottom-edge tab with or without a session — one press raises the island, play scrolls, nothing runs before; the pane can switch presence off
- **Smart pause** on any manual input; one-key resume; auto-stop at document end
- Independent of the pomodoro timer (works with or without a running session)

## FR-11 Reading autopilot

- Auto-scroll is independent of the timer: with no session started it runs and stops on its own
- **A run ends with the focus interval** (always on): when a running focus interval completes, is reset or is paused, every live run pauses; the pill names the timer, and one key restarts the run
- **Reading autopilot** (optional, default off): a running focus interval also starts or resumes scrolling the active reader of every window, and the next focus interval resumes it again — the reader breathes with the pomodoro cycle
- The follow rides the tab events too (#72): selecting another reader during a running focus interval starts it scrolling at once; a reader still loading is retried for a few seconds instead of being written off
- One toggle in the popover and in preferences; a status line in the pill shows "autopilot · following timer"; when the toggle cannot act yet it says why in a calm toast — "Autopilot starts with your next focus session" or "Open a document to auto-scroll" (#72)

**Acceptance:** with autopilot ON, scrolling pauses within 1 s of a break starting and resumes with the next focus interval.

## FR-12 Statistics dashboard

**Flow parity:** statistics to track completed sessions; categorized color-coded chart; trend badge.

- Ranges: **Today / Week / Month / All**; KPI cards: focus time, sessions vs goal, current streak, trend badge (vs previous period)
- Bar chart (7 or 30 days) **color-coded by tag**, stacked per day (Flow's categorized chart) — through the one `colorForTag` resolver the chips and the log use, so every tag has its color (its palette entry, else its automatic one — #65) and a tag outside the default palette is never gray (#68); the legend lists every tag in the range, and a range with no tagged session says so in one calm line
- **Reading heatmap:** GitHub-style 12-week grid of daily focus minutes
- Per-collection and per-item tables with spark bars (top 10, "show all")
- Opens from the popover ("View statistics") and the Tools menu

**Implementation (#20, landed):** the ranges are trailing day-windows on the FR-6 day boundary; the chart shows the day's hours for Today, 7 / 30 day bars for Week / Month and monthly bars for All; a session with several tags splits its minutes evenly between them so the bars always add up to the log. The heatmap (12 weeks, day totals equal to the goal's daily aggregates, cells lit by quarters of the daily goal) and the two tables (share of the range, spark bars, top 10 + "Show all", an item row opening its item) landed with #21; export is #22.

## FR-13 Export & backup

**Flow parity:** CSV export includes tags, total time and interruptions.

- **CSV** columns: date, start, end, planned min, actual min, type, item title, collection, tags, interruptions min, completed — the Flow column set plus Zotero columns
- **JSON backup/restore**: full export/import of preferences + session log (schema-versioned), used also for migration between machines
- Files saved via the system save dialog; UTF-8 with BOM for Excel-friendly CSV

**Implementation (#22, landed):** `toCsv` writes one row per session — the column set above, local dates and times, RFC 4180 quoting, a UTF-8 BOM, CRLF line ends; the dashboard's export row exports the range it shows (so the focus rows sum to the KPI — the Phase 4 exit criterion, pinned by `test/export.test.ts`) and Preferences ▸ Data exports the whole log. The JSON backup carries every preference and the whole log in one `schemaVersion`-ed file; a restore re-adopts each record through the store's reader (older backups migrate on import), after a confirmation that offers the policy: **merge** adds the sessions the log lacks and changes nothing else, **replace** moves the current log into a `replaced-<timestamp>` folder (nothing deleted) and applies the backup's settings live.

## FR-14 Zen mode & focus HUD

**Flow parity:** the floating, distraction-free timer experience.

- Zen mode (shortcut + popover toggle): dims all Zotero chrome; the reader stays fully readable; a minimal HUD shows the ring, dots and remaining time in the corner
- Any interaction with hidden chrome (toolbar, panels) restores the UI
- Combined with autopilot + soundscapes, this is the plugin's "deep reading" mode

**Implementation (#23, landed):** zen is the reader edition — entering needs a reader tab, and the toggle says so in a calm toast ("Open a document to enter zen mode") instead of dimming the library. The window's chrome rows (the menubar/titlebar and the tab strip with its toolbar, plus the context pane) dim in place — no reflow, the page never moves — and stay interactive: hovering a row brings it back, a press on it leaves zen. The reader keeps its own toolbar and sidebar (reading chrome: zoom, select, annotate). The HUD floats at the top corner of the reading area (`#primary-view`), below the reader's toolbar: a mini ring that is also the start / pause / resume button, the 28 px countdown, the phase in words (with "paused" when paused) and the cycle dots, plus an × — and an open popover takes its place until it closes. Leaving is always one gesture away: Escape (unless the reader or the popover consumed it), the `Ctrl/⌘+Alt+Z` shortcut (`shortcutZen`, recordable in the pane), the HUD's ×, a press on the dimmed chrome, or leaving the reader tab; switching to another reader keeps zen and moves the HUD. The popover's footer carries the toggle beside the reading autopilot (the two reading modes on one line above the soundscape strip), and entering zen closes the popover so the HUD is the timer surface. `Zotero.Flow.api.zen` exposes `toggle` / `enter` / `exit` / `isActive` per window.

## FR-15 Theming & accessibility

**Flow parity:** System/Dark/Light; Voice Control; Larger Text; Differentiate Without Color; Sufficient Contrast; Reduced Motion.

- Follows Zotero's theme automatically (light/dark), plus 5 accent presets; all colors exposed as CSS custom properties
- Reduced motion: respect `prefers-reduced-motion` **and** a plugin pref — all transitions become instant
- Larger-text mode (up to 200 %), high-contrast palette variant, full keyboard navigation (chip, popover, stats, pill are tab-reachable; visible focus rings); the popover's focus trap wraps from its root and at both ends onto visible controls only, its timer keys keep working after a click on any control, and nothing interactive nests inside a button — the #51 audit
- Icons never carry meaning alone (labels or shapes always accompany color)
- **RTL:** full mirroring for fa-IR (popover layout, stats tables, pill contents); ring direction and numerals stay LTR

## FR-16 Localization, data & privacy

**Flow parity:** 19 languages — we start with en-US + fa-IR and a community framework.

- Fluent (`.ftl`) locale files; en-US is the source locale; fa-IR ships in v1; locale contributions accepted via PR
- **All data local:** preferences in `extensions.zotero.flow.*`; session log as monthly JSONL files under `[profile]/zotero-flow/`. No network calls, no telemetry, no accounts — verified by CI test that greps for network APIs
- Data location documented in the README and in preferences ("Open data folder" — Preferences ▸ Data shows the path and reveals the folder; #22)

## FR-17 To-Do decks

Beyond Flow — a simple to-do list in the plugin's calm voice: **decks** of **columns** of **cards** (a board), behind a small To-Do button in the timer popover, in a window about the size of the statistics dashboard. Local like everything else: the decks live in the data folder, back up with the rest (FR-13), and import / export as CSV. Full spec: [ARCHITECTURE §3–§4](ARCHITECTURE.md) and [UI-UX §2.9](UI-UX-DESIGN.md#29-to-do-window).

- **Entry:** a To-Do icon in the popover header, beside history and statistics, opens the **To-Do window** — the dashboard's shell (dimmed backdrop, a centered dialog, Escape / backdrop close, focus returned on close). Two pages: the **decks page** (the collection) and the **deck page** (the board); the back chevron returns, and a deck deleted in one window disappears from every other without a restart.
- **Decks:** create one with a name (an inline field; Enter saves, Escape cancels, a blank name is refused), rename it, delete it — a confirmation names what goes with it ("Its 3 cards go with it"), then it is gone for good. A new deck opens with three columns, *To do · Doing · Done*, each editable or deletable like any other. The decks page's `⋯` menu holds what should not sit in front of the eyes: *Import decks (CSV)…* and *Export all decks (CSV)…*.
- **Columns:** add (an inline field), rename, delete — deleting archives its cards, never destroys them (the confirmation says so) — and reorder: by drag and drop on the header, or with *Move left / Move right* in the column's `⋯` menu (the keyboard's way, disabled at either end).
- **Cards:** a title is the only required field; a tag, a description and a due date + time are optional. The **compact card on the board shows only its title and its tag** — the rest opens in the detail form (one dialog for add and edit: title, tags from the FR-9 palette with the chips editor, the column, the deadline, the description; Enter in the title saves, Escape closes the form alone, an impossible date keeps it open with one calm line). Cards move between columns by drag and drop and through the form's column picker. *Archive* takes a card off the board and keeps it — the deck's `⋯` menu lists the archived cards with *Restore* (to the column it left) and a two-step *Delete for good?*.
- **Drag and drop** (`src/ui/todo-dnd.ts`): a 4 px lift threshold keeps a click a click; past it a ghost follows the pointer (the one element on the board allowed a shadow) and a 2 px accent indicator marks the slot; Escape cancels mid-drag, a release outside every column changes nothing. Under reduced motion the settle is instant.
- **Data:** one JSON file per deck under `[profile]/zotero-flow/decks/`, written atomically behind one serialized write tail; a damaged file is quarantined, never deleted; the JSON backup carries every deck (its envelope's `schemaVersion` is 2 — an older plugin refuses it rather than dropping them) and both restore policies treat the decks the way they treat the log.
- **CSV:** a **deck file** is one row per card — `column, title, tags, due date, due time, description, archived` — and a **collection file** adds a leading `deck` column; columns appear in first-use order and cards in row order. The session CSV's conventions apply (RFC 4180, UTF-8 BOM, CRLF, local calendar values). *Import cards* (the deck page) appends a deck file's rows to the open deck, creating the columns it lacks; *Import decks* (the decks page) makes every deck in the file a new one — a name that exists gets a quiet suffix ("Reading (2)") — and nothing is ever overwritten. A malformed row is skipped and counted in the toast.
- **A deadline is a calendar date, not a moment:** `dueOn` (`YYYY-MM-DD`) and `dueTime` (`HH:MM`) are stored as typed and never parsed as UTC — the #74 rule applied to a date that must not shift with the time zone.
- **Tags are the session tags:** a card's tag comes from the FR-9 palette, resolved through `colorForTag`, so a tag has one color everywhere and the tag manager (#65) manages it.

**Non-goals for v1:** linking a card to a Zotero item, starting a focus session from a card, due-date reminders, recurring cards, checklists inside a card, merge / replace on CSV import, reordering the decks page.

**Acceptance:**

- From the chip: popover → To-Do puts the decks page on screen in one click; a deck can be created, renamed and deleted with the keyboard alone
- A card is one click to add (title, Enter); the board shows only titles and tags; an archived card is recoverable
- A card dropped into another column is still there after a restart, in the slot it was dropped on; every reorder is achievable from the keyboard
- Export a deck, edit the file in a spreadsheet, import it into a fresh deck — every card is there, in its column

# Roadmap

This document is the implementation plan for **Zotero Flow**. Work is organized into phases **P0–P6**; each phase maps to a set of GitHub issues labeled `phase-0` … `phase-6`. Estimates are focused developer-days for one developer; they assume the [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) scaffold and the technical decisions recorded in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Guiding principles

1. **Parity first** — faithfully replicate Flow's core loop (timer, sounds, commitment, stats) before adding anything new.
2. **Zotero-native** — items, collections and tags are the data model, not a parallel task list.
3. **Calm UI** — one accent, dark-first, zero clutter. Every screen must feel quiet.
4. **Everything free & local** — no accounts, no telemetry, no paywalled features (streaks and soundscapes are premium in Flow; here they are free).
5. **Reader-first** — every feature must be reachable without leaving the reader tab.

## Version milestones

| Version | After phase | What ships | Status |
|---------|-------------|------------|--------|
| v0.1.0-alpha | P1 | A usable, good-looking pomodoro timer with sounds inside Zotero | ✅ shipped as `v0.1.0-alpha.2` (2026-12-27) |
| v0.3.0-beta | P2 | Full Flow parity: commitment mode, daily goal, streaks, item/collection linking, session log | ✅ shipped (2026-12-29) |
| v0.6.0-beta | P3 | Auto-scroll in all built-in readers + reading autopilot | next |
| v0.9.0-rc | P4 | Statistics dashboard, heatmap, CSV/JSON export | — |
| v1.0.0 | P5 | Zen mode, theming & accessibility, localization, docs & announcement | — |
| v1.1.0 | P6 | To-Do decks — decks of columns of cards, drag and drop, archive, CSV import / export | in progress |

---

## Phase 0 — Foundations (~2 dev-days)

**Goal:** a skeleton that builds, installs, updates, and passes CI on Zotero 7 and the latest stable major.

**Scope**
- [x] Scaffold from [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) (TypeScript + esbuild via the `zotero-plugin` build tool)
- [x] `manifest.json` with `applications.zotero` block: `strict_min_version: "7.0"`, `strict_max_version: "11.*"`, update URL
- [x] CI (GitHub Actions): lint → typecheck → unit tests → build XPI; smoke-install job for Z7 + latest stable
- [x] Release pipeline: tag → build → GitHub Release + JSON update manifest on `gh-pages` — exercised end-to-end on `v0.1.0-alpha.2` and again on `v0.3.0-beta` (XPI + SHA-256 + changelog on the release; `update-beta.json` + `.nojekyll` published to `gh-pages` and served live via GitHub Pages, so the update feed resolves); #2 closed 2026-12-29. Optional cosmetic cleanup left: delete the checksum-only `v0.1.0-alpha.1` release and the stray tags `v0.0.1-alpha.2` / `0.0.1-alpha.2` / `v0.1.0-alpha.0`
- [x] Preferences skeleton (register a pane via `Zotero.PreferencePanes.register`)
- [x] Fluent i18n skeleton (`locale/en-US/*.ftl`)
- [x] Repo hygiene: issue templates, `CONTRIBUTING.md`, code of conduct

**Exit criteria:** the dev XPI installs on Zotero 7 and the latest stable (Zotero 11 as of 2026-12), shows a placeholder toolbar button, and CI is green.

**Issues:** labeled [`phase-0`](https://github.com/AmirHPartovi/zotero-flow/issues?q=label%3Aphase-0)

## Phase 1 — Core Pomodoro + sound engine (~8 dev-days)

**Goal:** the daily driver — the complete pomodoro loop with Flow-grade look and feel, including the full soundscape library (v1 commitment).

**Scope**
- [x] Timer engine: focus / short break / long break; configurable durations (focus 1–180 min, short 1–30, long 1–60), long-break interval (every 2–8 focus sessions), separate auto-start toggles for breaks and focus, pause/resume/skip/reset; state persists across Zotero restarts (#5)
- [x] Session dots — Flow's signature cycle indicator
- [x] Toolbar countdown chip (idle / running / break states) (#6)
- [x] Timer popover: 120 px progress ring, session dots, interval switcher, controls, task row (#6; streak & daily-goal footer lands with #11)
- [x] Preference pane: durations, cycle, auto-start, sounds, behavior (#9 — controls bound manually through `src/store/prefs.ts`, edits take effect immediately via pref observers)
- [x] Sound engine: end-of-interval chimes (separately configurable per interval type), optional metronome tick (FR-3 core; the notification actions landed with #7 — see the Notifications bullet)
- [x] **Ambient soundscape library & mixer engine**: 10 procedural loops (rain, brown noise, café, fireplace, forest, waves, wind, crickets, pink noise, keyboard), per-sound volume, master volume, mixes of up to 3 sounds, ducking during notifications — fully synthesized, nothing bundled (spike #4)
- [x] **Mixer UI** (#8's second half): the soundscape quick-toggle strip in the timer popover (§2.2), the mixer panel — grid of sound cards with volume sliders, 3-bar equalizer, master volume, "save mix for focus/break" chips (§2.4); the `soundVolumes` pref is the live-mix record, kept in lockstep by the UI and the sound service
- [x] Notifications: in-app toast + system notification with actions (FR-3) — chime/metronome/mix wiring on the shared engine (`src/sound/sound-service.ts`), the actionable toast (`src/ui/toast.ts`) and the notifier (`src/ui/notifications.ts`); the remembered mix is applied on interval switch (#7/#8)
- [x] Keyboard shortcuts (start/pause, skip, open popover) — #9: XUL `<key>` sets per main window, user-recordable in the pane (Ctrl/⌘ required), conflict-checked against Zotero's own keys
- [x] Optional window-title countdown behind `titleCountdown` (default off)
- [x] Audio spike: verified & documented — WebAudio works in Zotero's chrome context ([architecture — known risks](docs/ARCHITECTURE.md#7-known-risks--spikes))

**Exit criteria:** complete a full pomodoro cycle without leaving Zotero; timer survives restart; sounds, soundscapes and preferences behave after restart.

**Issues:** labeled [`phase-1`](https://github.com/AmirHPartovi/zotero-flow/issues?q=label%3Aphase-1)

## Phase 2 — Focus parity: commitment, goals, tracking (~7 dev-days) — complete, shipped as `v0.3.0-beta`

**Goal:** everything that makes Flow sticky — commitment, goals, streaks and honest session tracking.

**Scope**
- [x] Commitment mode: skip/stop locked during focus; emergency exit requires a 3-second hold and marks the session as broken — landed (#10): the pure `isFocusLocked` guard (pref on + a running-or-paused focus interval — breaks never lock, pausing stays free) gates the popover (skip disabled, stop hidden, switcher disabled), the skip shortcut and the ArrowRight key; the deliberate 3-second press-and-hold ends the interval, logs it `broken: true` unconditionally (even below the one-minute floor — a hold is a decision, not a stray click) with a quiet "ended early · N min logged" toast, and shows the lock glyph on chip + popover; the Behavior pane gains the toggle
- [x] Daily goal (minutes or sessions), configurable day start — landed (#11): the goal prefs bind in the Behavior pane (mode picker, minutes/sessions inputs with the FR-6 ranges, day start 0–6), `SessionService.getGoalSnapshot()` derives today's progress and the streaks from the rolling-year log at the configured boundary, and the popover footer renders the streak label + the 4 px daily-goal bar ("72 of 120 min today") while the chip tooltip carries a ≥2-day streak
- [x] Streaks: consecutive goal-met days, always recalculated from the session log — landed (#11): `src/stats/aggregate.ts` is pure (buckets focus records into local days through the one `computeDayWindow` definition, counts the run ending today-or-yesterday — today joins the moment the goal is met — and the best run in the window); any edit / delete / manual add reflects on the next snapshot because there is no stored counter anywhere
- [x] Session ↔ item/collection linking — landed (#12): `src/link/item-link.ts` (the single adapter over the item/collection/reader APIs, feature-detected) auto-detects the item in the active reader tab — else the library selection, attachments resolving to their parent, notes never — at every focus start; a free-text task or a manual link is intent and never stomped, a stale auto link yields to what the reader is on now; the popover's task row grew the search picker (typed queries, arrow-walked rows, Enter adopts, Esc closes the picker alone) plus the clear affordance, and every record freezes the item title + primary collection at link time; the log view renders the frozen title (deletion-safe), the detail carries the snapshot with "Open in library", and a linked session's title opens its item — its reader tab, else the library selection
- [x] Session tags (color-coded) — landed (#14): the tag → color mapping lives in the `tagColors` pref (the contract the FR-12 chart's color coding and the FR-13 CSV column read; corrupt values degrade to the default palette — Reading ember / Writing violet / Review teal / Admin amber); the popover's task row grew the chips line (color dot + name per tag, an add-tag editor whose suggestions surface the linked item's own Zotero tags first and the log's recently used ones — derived from records, never a stored counter), and the log view renders dots on rows and named chips in the detail (color never carries meaning alone); the record's `tags` field is set from the live chips and the log's edit form keeps editing it
- [x] Session log — complete (#13): the store (monthly `sessions-YYYY-MM.jsonl`, crash-safe appends, atomic rewrites for edits/deletes, corrupt-file quarantine, `schemaVersion` migration on startup) is wired to the engine — completed intervals always log, abandoned ones after ≥ 1 min, the popover task row feeds each note, interruption tracking fills `interruptionsMinutes`, exposed as `Zotero.Flow.api.session`; the log view (the popover's third page) browses months of sessions grouped by day with per-day focus totals, edits records inline (times, task, tags, note) through the atomic rewrite path, deletes (two-step) and adds manual sessions that count toward the day's goal
- [x] Interruption tracking: time spent outside the Zotero window during a focus interval is recorded per session — landed (#13 item 3): per-window focus events plus a 1 Hz engagement sample riding the engine's own tick fill `interruptionsMinutes` (3 s grace period, pause-aware; breaks log zero)

**Exit criteria:** a week of real reading produces correct stats, streaks, per-paper and per-collection totals, and interruption data.

**Issues:** labeled [`phase-2`](https://github.com/AmirHPartovi/zotero-flow/issues?q=label%3Aphase-2)

## Phase 3 — Auto-scroll (~7 dev-days) — engines and reader coverage landed (#15, #16, #17, #18 — PDF, snapshot and EPUB, each verified on a live reader; #19 autopilot); split view (#46 item 3) remains

**Goal:** hands-free reading in every built-in reader — the flagship feature beyond Flow.

**Scope**
- [x] Scroll engine for the PDF reader: requestAnimationFrame loop, 1–200 px/s, zoom-compensated, sub-pixel accumulation — landed (#15): `src/scroller/controller.ts` (the pure engine — a per-reader rAF loop with sub-pixel accumulation, the ≤ 100 ms dt clamp, end-of-document detection and a rebase-on-divergence rule so a manual scroll or zoom re-anchor is never fought), `src/scroller/containers.ts` (§3.2's feature-detected candidate walk: `#viewerContainer`, then the scrollable ancestor of `.pdfViewer`, then the document itself) and `src/scroller/scroller-service.ts` (the tabID → controller map and the single adapter over the reader internals, exposed as `Zotero.Flow.api.scroller`); controllers die three ways — explicit stop, the completed run (end hook + the gentle toast), or their own attached-container guard when the tab closes (no zombie loops); a sweep on every call drops stale entries. The adapter descends into the view iframe the reader nests under `#primary-view` (`resolveViewDocument` — pdf.js's `viewer.html` lives there, so detection on the reader document alone never finds a PDF container; the live pass caught this), and a tab closed mid-scroll leaves a dead wrapper that the attached guard and the sweep now read as detached instead of throwing
- [x] Floating control pill: play/pause, speed slider, presets (Slow 20 / Steady 45 / Brisk 80 px/s), direction flip, auto-hide — landed (#16): `src/scroller/pill.ts` (the §2.3 surface — the round play/pause, the 1–200 slider with wheel ±1 fine-tuning, the live px/s readout, the preset chips, the direction flip, close, the status line beneath — paused resume hint / reached-the-end / not-available-here —, the 3 s idle fade to 60 %, drag-to-lift and double-click resume) mounted per window by `src/scroller/pill-manager.ts` (bottom-center over the active reader's iframe, a 250 ms honesty sync that repositions and unmounts on reader close, zero timers while idle) with the per-type speed memory behind the new `scrollSpeeds` pref (PDF, snapshot and EPUB each remember their last speed) and the activation surfaces — the reader-toolbar button through the public `renderToolbar` hook (`src/scroller/reader-toolbar.ts`, defensively feature-detected), the `shortcutScroll` keyset key (Ctrl/⌘+Alt+S, user-recordable in the pane like the other three) and the §2.1 live keys Alt+↑/↓ (±5 px/s) and Alt+←/→ (direction flip) while a run is active. **Verified on a live reader** by `test/scroller-live.test.ts` (a real PDF opened in Zotero's reader on every CI run): the toolbar button mounts through the event's `append()` slot and its click reaches the hosting window (`reader._window`), the pill anchors inside the reader `<browser>` rect, and a wheel inside the view pauses the run
- [x] Live pass on a real reader — landed: `test/scroller-live.test.ts` opens a hand-built 40-page PDF in Zotero's reader inside the CI smoke matrix and asserts §3.2's detection against the real nested pdf.js document, the real rAF loop advancing `#viewerContainer`, the end-of-document hook, the toolbar button + its click wiring, the pill's anchor, the #17 wheel pause and the quiet stop on tab close. The manual §4 items that need eyes (smoothness at 20/45/80 px/s across zoom levels, the keys inside a focused reader) stay on the release checklist
- [x] Tab-switch lifecycle (§3.1/§3.4) — landed with #17: when another tab is selected the pill manager pauses the run and unmounts the pill (no cross-tab scrolling, zero timers while the reader is hidden); the shortcut re-attaches on return and resumes the paused controller wherever the reader was left
- [ ] Split view: the pill commands the pane under the pointer — `#primary-view`'s view iframe is the pane today (a split view carries a second one under `#secondary-view`)
- [x] Smart pause: any manual input pauses scrolling without touching the timer; one-key resume — landed (#17): `src/scroller/smart-pause.ts` watches the view document passively — `wheel`, `touchstart`, a pressed-pointer drag, the unmodified keyboard scroll keys (never inside a text field), a non-collapsed selection, the view frame's `resize` and the container's `ResizeObserver` (sidebar drag, pane resize, zoom; the observer's initial notification is ignored) — plus the reader document's `body[data-tool]` through a `MutationObserver` (Zotero's own `setTool` marker: anything but the pointer tool is annotating). `ScrollerService` binds one watcher per controller over the same view (it dies with the controller) and arms the 400 ms grace window after every resume; the pill's paused hint and double-click resume were already there. Pause is instant (the next frame is cancelled), so reduced motion needs no special case
- [x] Snapshot reader support — landed (#18, the snapshot half): the snapshot view document (the iframe under `#primary-view`) scrolls through its root scroller, whose computed `overflow-y` reads "visible" so §3.2's predicate never names it — `detectScrollContainer` now falls back to `scrollingElement` whenever the document has a scroll range; verified on a live snapshot by `test/scroller-live-snapshot.test.ts` (a 20-section HTML page imported as a snapshot: detection, the real rAF loop, the #17 wheel pause, the `snapshot` type key for the speed memory)
- [x] EPUB reader support (#18, the EPUB half) — landed, option (a). Zotero's EPUB reader is paginated by default (column layout with `overflow: hidden` — nothing scrolls), and its View ▸ Scrolled mode makes the content viewport the scroller. The reader's `flowMode` (`"paginated"` / `"scrolled"`, reported through debounced view stats) plus the synchronous `flow-mode-paginated` / `flow-mode-scrolled` body class drive the pill: in paginated flow it reads "Paginated view — View ▸ Scrolled to auto-scroll" instead of a bare "not available here", and the moment the reader switches to Scrolled the command that opened the pill completes itself (the sync watches for the container; no second click). In scrolled flow the root scroller — the same fallback as the snapshot row — is driven at the same 1–200 px/s with the identical pill, shortcuts and smart pause. Verified on a real EPUB inside the CI smoke matrix (`test/scroller-live-epub.test.ts`: the paginated hint, the recovery through `reader.flowMode = "scrolled"`, real scrolling, pause/resume) and on scratch flow documents (`test/scroller-epub.test.ts`). Option (b) — a page-flip autopilot for paginated EPUBs — stays a v1 non-goal (AUTO-SCROLL §1)
- [x] Reading autopilot: auto-scroll during focus intervals, pause during breaks (optional) — landed (#19): `src/scroller/autopilot.ts` ties the scroll engine to the pomodoro engine behind the `autopilot` pref (default off): a running focus interval scrolls the active reader of every main window, a break, a paused timer or idle pauses it, and the next focus resumes it. It acts only when the engine moves (`phaseChange`, `statusChange`) and when the pref changes, so a manual pause always wins until the engine moves; with the pref off nothing is wired. The toggle lives in the popover's goal footer and in the pane's Auto-scroll section; the pill's status line reads "Autopilot · following the timer" while a run follows the timer
- [x] Keyboard shortcuts: toggle scroll, speed ±, direction — landed with the pill (#16): the toggle rides the #9 keyset machinery (pref `shortcutScroll`, conflict-checked, live-rebuilt); the speed/direction keys are window-level capture listeners, inert without a live run
- [ ] End-of-document handling: stop + gentle toast; optional loop back to top — the stop + gentle toast shipped with the engine (#15); the optional loop-back-to-top pref remains
- [x] Auto-scroll preference section (UI-UX §2.7) — landed with #19 / #46 item 2: the pane's Auto-scroll section binds the default speed (1–200 px/s, clamped on write), the three preset speeds (the `scrollPresets` comma string, each slot clamped to 1–200) and the reading-autopilot toggle, replacing the Phase 0 placeholder
- [x] Island UI, reading presets & the timer tie — landed 2026-12-30: the §2.3 surface is an island docked to the reader's on-screen rect (the dock clips it as it sinks) with a − / + stepper (±1 px/s, hold to repeat), the styled slider and the collapse button — the island sinks behind the reader's bottom edge and leaves an edge tab (dot + chevron-up) that one press raises, remembered in the new `scrollPillCollapsed` pref; the presets default to `4,8,12` (Slow / Steady / Brisk — reading paces) and `scrollDefaultSpeed` to the Steady preset (8 px/s); FR-11 gained its always-on rule — a live run pauses when a running focus interval completes, is reset or is paused, and the pill says "Paused with the focus timer" — while the autopilot pref keeps the opt-in start-on-focus

**Exit criteria:** read a 40-page PDF hands-free at a comfortable speed — no jitter, no fighting the user, no leaked rAF loops after tab switches.

**Issues:** labeled [`phase-3`](https://github.com/AmirHPartovi/zotero-flow/issues?q=label%3Aphase-3)

## Phase 4 — Statistics & export (~6 dev-days) — complete (#20, #21, #22)

**Goal:** Flow-grade insight, sliced the Zotero way.

**Scope**
- [x] Statistics view (#20): the window-level dashboard opens from the popover's header button and Tools ▸ "Zotero Flow Statistics" (`Zotero.Flow.api.stats.toggle(win)` from the console); ranges Today / Week / Month / All are trailing day-windows on the `dayStartHour` boundary (the one FR-6 day window, the last 7, the last 30, the whole log); KPI cards — focus time with its trend badge against the equally long previous period (none for All, none against an empty period), sessions against the range's goal (the daily goal × its days; All shows the day spread instead), and the current streak reusing the FR-6 aggregates; every number comes from the pure `src/stats/dashboard.ts`, so the view reconciles with the log by construction
- [x] Bar charts color-coded by session tag (#20): stacked SVG bars — the day's hours for Today, 7 / 30 day bars for Week / Month, monthly bars for All (the most recent 24) — colored by the `tagColors` mapping, a legend with totals, native tooltips; a session with several tags splits its minutes evenly between them and untagged sessions take the neutral segment, so a bar's segments always add up to its honest total
- [x] Reading heatmap (#21): a GitHub-style 12-week grid of daily focus minutes, Monday-first and ending today, bucketed through the very `computeDailyBuckets` the goal and the streaks use (so its day totals are the dashboard's daily aggregates by construction, `dayStartHour` honored); four quarters of the daily goal light a cell (4 = met), each cell carries a tooltip with the date, the focus time and the session count, and the range-independent grid shows whenever the horizon holds any focus
- [x] Per-collection and per-item focus tables (#21): focus time, completed sessions and the share of the range's focus time (a "Not linked" remainder closes each table so the shares add up to the whole), spark bars against the table's widest row, the top 10 rows with "Show all"; an item row opens its item the way the log view does (#12: its reader tab, else the library selection) and the dashboard makes room; a year of data (1000+ sessions) is a few milliseconds of pure arithmetic (`test/stats-lookback.test.ts`)
- [x] CSV export with Flow's column set (tags, total time and interruptions) + extended Zotero columns (item, collection) — landed (#22): `src/stats/export.ts` serializes any set of records — `date, start, end, planned min, actual min, type, item title, collection, tags, interruptions min, completed`, RFC 4180 quoting, a UTF-8 BOM so Excel opens it cleanly, local dates and times — and the dashboard's export row (CSV primary, JSON backup secondary) exports the range it shows through the system save dialog, so Σ `actual min` over the focus rows *is* the KPI by construction (`test/export.test.ts` pins the reconciliation — this phase's exit criterion); the preference pane's Data section exports the whole log the same way
- [x] JSON backup / restore of all plugin data — landed (#22): `src/store/backup.ts` writes one `schemaVersion`-ed JSON file carrying every preference and the whole session log; a restore re-adopts every record through the store's own reader (an older backup migrates on import exactly like an older log does on startup), after a confirmation step that offers the policy — **merge** adds the sessions the log lacks (by id) and touches nothing else, **replace** moves the current month files into a `replaced-<timestamp>` folder (nothing deleted) and applies the backup's settings live; the preference pane's Data section also shows the data folder and opens it (FR-16)

**Exit criteria:** export a month of sessions to CSV and reconcile the totals against the dashboard — met: the export takes the dashboard's own range records and the suite asserts the sum against `computeDashboard`'s focus time.

**Issues:** labeled [`phase-4`](https://github.com/AmirHPartovi/zotero-flow/issues?q=label%3Aphase-4)

## Phase 5 — Polish, localization & v1.0 (~6 dev-days)

**Goal:** ship it.

**Scope**
- [x] Zen reading mode: dim chrome, mini focus HUD in the reader corner — landed (#23): the popover's "Zen mode" chip (beside the reading autopilot) or the `Ctrl/⌘+Alt+Z` shortcut dims Zotero's chrome rows in place — no reflow, hover peeks, a press leaves — while the reader keeps its own toolbar and sidebar; the HUD floats at the top corner of the reading area (a mini ring that is the start / pause / resume button, the 28 px countdown, the phase and the cycle dots, an ×), and Escape, the shortcut, the ×, a chrome press or leaving the reader tab always restores everything. Verified on a live reader by `test/zen.test.ts`
- [ ] Theme accents (5 presets) + full light/dark following Zotero's theme
- [ ] Accessibility pass: reduced motion, high-contrast, larger text, full keyboard navigation, RTL mirroring for fa-IR
- [ ] Localization: en-US (default), fa-IR (bundled), Fluent-based community framework
- [ ] Optional: inspirational quotes on break end (Flow parity), `.ics` calendar export of sessions
- [ ] Docs: screenshots, demo GIFs, plugin listing page, announcement

**Exit criteria:** v1.0.0 tagged, listed, announced.

**Issues:** labeled [`phase-5`](https://github.com/AmirHPartovi/zotero-flow/issues?q=label%3Aphase-5)

## Phase 6 — To-Do decks (~8 dev-days) — in progress

**Goal:** a simple to-do list in the plugin's calm voice, beyond Flow: decks of columns of cards behind a small To-Do button in the popover, local like everything else.

**Scope**

- [x] Spec, design & data model (#85): FR-17 in FEATURES.md, UI-UX §2.9 with its wireframe, the architecture (layout, service, deck record, CSV shapes, the backup envelope's schema 2), this phase, the README's row 17
- [x] The data layer (#86): `src/todo/model.ts` owns every rule (a required title, a calendar-date deadline kept as typed — #74 —, the moves, archive / restore, the column delete that archives its cards), `src/todo/deck-store.ts` persists one JSON file per deck behind one serialized write tail with atomic rewrites, quarantine and a startup migration pass; the JSON backup carries the decks (schema 2; merge by id, replace moves the folder aside; a v1 envelope leaves them untouched)
- [x] The To-Do window & the decks page (#87): the popover's To-Do button hands over to the per-window overlay (the dashboard's shell); create / rename / delete a deck through an inline field and a confirmation; the `⋯` menu shared by every surface; every open window follows the store
- [x] The deck board — columns (#88): add / rename / delete (its cards archived, the confirmation naming the count), *Move left / Move right* as the keyboard's reorder, a deck starting as To do · Doing · Done, the calm empty line
- [x] Cards (#89): the compact card shows only its title and tag; the detail form (title required, the palette's tag chips, the column picker, the native date / time inputs, the description) serves add and edit; Archive → the archived list → Restore; the two-step delete
- [x] Drag & drop (#90): one pointer-based mechanism for cards and columns — the lift threshold, the ghost, the accent indicator, Escape cancels, a release outside changes nothing — beside the keyboard equivalents
- [x] CSV import & export (#91): the deck file and the collection file on the session CSV's conventions, kept behind the `⋯` menus; *Import cards* appends to the open deck, *Import decks* adds new decks with a quiet suffix on a clash; a malformed row is skipped and counted
- [ ] A week of real use on Win / macOS / Linux: the AUTO-SCROLL-style manual pass (the drag's feel across zoom levels and themes, 200 % text, RTL once #24 lands)

**Exit criteria:** from the chip, a deck with three columns and a handful of cards is one click away; a card dropped into another column survives a restart in its slot; export a deck, edit it in a spreadsheet, import it into a fresh deck and find every card in its column; every reorder is achievable from the keyboard.

**Issues:** labeled [`phase-6`](https://github.com/AmirHPartovi/zotero-flow/issues?q=label%3Aphase-6)

---

## Out of scope (and why)

| Idea | Why not |
|------|----------|
| App / website blocking | An OS-level job, not something a Zotero plugin can or should do. We ship zen mode + interruption logging instead. |
| Cloud sync (iCloud-style) | Local-first by principle; JSON backup/restore covers portability. |
| Apple Watch / phone widgets | No Zotero there. The reader HUD and toolbar chip are our "always visible" surfaces. |
| AI summaries / chat | Out of mission: focus and reading, not analysis. |

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Reader internals (`_iframe`, DOM selectors) are not a stable public API and may change in Zotero 9+ | Isolate all reader access behind `ScrollerService`; feature-detect selectors; degrade gracefully with a notice; watch the [zotero-dev](https://groups.google.com/g/zotero-dev) list |
| Audio playback in a chrome-privileged window is undocumented | 1-day spike in P1 with a fallback chain (see [architecture](docs/ARCHITECTURE.md#7-known-risks--spikes)) |
| Zotero's new faster major-release cadence (8 → 9 → 10 → …) | Wide compatibility range in manifest, CI smoke matrix on the oldest supported major (7) + the latest stable, avoid internal APIs except behind feature-detected shims |
| Multiple main windows / split readers | All UI and scroll controllers keyed per window/tab; never assume a single main window |

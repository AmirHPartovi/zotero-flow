# Architecture

Technical plan for Zotero Flow. Companion to [FEATURES.md](FEATURES.md) (what) — this document is the *how*: stack, module layout, data model, compatibility strategy, testing and release.

## 1. Stack

- **Language:** TypeScript (strict)
- **Scaffold/build:** [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) — esbuild-based `zotero-plugin` build tool producing the XPI; Hot-reload dev setup against Zotero 7–11
- **Runtime helpers:** [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit) (reader access, UI helpers, preferences)
- **UI:** no framework — plain DOM + SVG (progress ring), CSS custom properties for theming. Keeps the XPI small and startup instant
- **i18n:** Fluent (`.ftl`), Zotero's native plugin localization
- **Tests:** Mocha inside a live Zotero (`zotero-plugin test` — see §6); pure logic is driven through injectable ManualClock and recorder engines; Playwright-free manual smoke checklist per release
- **Audio:** fully synthesized at runtime (WebAudio `AudioContext`; pure-DSP generators in `src/sound/synthesis.ts`) — the issue #4 spike verified the chrome-context path, so no audio files are bundled at all. See [SOUNDS.md](../SOUNDS.md)

## 2. Repository layout

```
zotero-flow/
├── src/
│   ├── core/
│   │   ├── timer.ts          # TimerService: pure state machine
│   │   ├── events.ts         # tiny typed EventEmitter
│   │   └── clock.ts          # injectable clock (testability)
│   ├── store/
│   │   ├── prefs.ts          # typed access to extensions.zotero.flow.*
│   │   ├── session-store.ts  # monthly JSONL append/edit, schema versioning
│   │   ├── session-service.ts # timer events -> session records, today stats, log-view source
│   │   ├── interruptions.ts  # pure away-time accounting, grace period (FR-8)
│   │   ├── tags.ts           # tag palette, colors & suggestions (FR-9)
│   │   └── focus-watch.ts    # window focus events -> interruption tracker
│   ├── link/
│   │   └── item-link.ts      # item/collection detection & resolution
│   ├── stats/
│   │   ├── aggregate.ts      # pure: streaks & goal buckets today; KPIs and chart
│   │   │                     # aggregations land with the statistics view (#20)
│   │   └── export.ts         # CSV + JSON backup/restore (#22 — not yet written)
│   ├── sound/
│   │   ├── synthesis.ts      # pure DSP: noise, filters, chimes, loop math
│   │   ├── engine.ts         # chimes, metronome, ducking, master volume
│   │   ├── soundscapes.ts    # 10 procedural loops + mixer (FR-4)
│   │   └── sound-service.ts  # timer events → chime/metronome/mix wiring (FR-3/FR-4)
│   ├── scroller/
│   │   ├── controller.ts     # per-reader scroll controller (rAF loop)
│   │   ├── containers.ts     # per-type container detection
│   │   ├── scroller-service.ts # tabID → controller map + reader adapter (FR-10 / #15)
│   │   ├── pill.ts           # the floating control pill (FR-10 / #16)
│   │   ├── pill-manager.ts   # per-window pill binding + Alt+arrow keys (FR-10 / #16)
│   │   ├── reader-toolbar.ts # the renderToolbar activation button (FR-10 / #16)
│   │   ├── smart-pause.ts    # the §2.2 input watchers over the view (FR-10 / #17)
│   │   └── autopilot.ts      # the engine → scroll tie behind the autopilot pref (FR-11 / #19)
│   ├── ui/
│   │   ├── toolbar.ts        # countdown chip (FR-2) + per-window registration
│   │   ├── popover.ts        # timer popover (FR-2) and its three pages (FR-4, FR-8)
│   │   ├── mixer.ts          # soundscape strip + mixer view (FR-4 / #8)
│   │   ├── logview.ts        # session log view (FR-8 / #13)
│   │   ├── title-countdown.ts # optional window-title countdown (FR-2)
│   │   ├── toast.ts          # actionable interval-end toast (FR-3)
│   │   ├── notifications.ts  # interval-end toast + system notification (FR-3)
│   │   ├── shortcuts.ts      # global XUL keysets per main window (#9)
│   │   ├── shortcut-helpers.ts # conflict scan against Zotero's own keys (#9)
│   │   ├── prefs-pane.ts     # preference-pane binding & recorder (#9)
│   │   ├── preferences.ts    # pref-pane registration
│   │   └── dom.ts            # XHTML/SVG helpers, formatters, icons
│   └── hooks.ts              # lifecycle wiring, Zotero.Flow namespace
├── addon/
│   ├── manifest.json         # applications.zotero block
│   ├── prefs.js              # default prefs
│   ├── locale/               # Fluent strings
│   └── content/              # preferences.xhtml + preferences.css (pane),
                             # icons, styles.css (design tokens — audio is
                             # synthesized, see src/sound/)
├── addon/locale/en-US/*.ftl  # Fluent strings (fa-IR lands with #25)
└── zotero-plugin.config.ts
```

## 3. Lifecycle & services

- `addon/bootstrap.js` (the template's scaffold) implements `install / startup / shutdown / uninstall` + `onMainWindowLoad / onMainWindowUnload` (the bootstrapped plugin contract for Zotero 7+) and forwards them to `src/hooks.ts`; every hook waits for `Zotero.initializationPromise` / `unlockPromise` / `uiReadyPromise` before touching the UI
- All services live on a singleton `Zotero.Flow`; UI registers itself per main window (multi-window safe: every window gets a chip; the popover binds to its window's document)
- **TimerService** — pure state machine (`idle → focusing ⇄ paused → shortBreak → … → longBreak → idle`), driven by an injectable clock; emits `tick`, `phaseChange`, `complete`, `statusChange`. No DOM, no timers leak into shutdown
- **SessionStore** — appends session records to `[profile]/zotero-flow/sessions-YYYY-MM.jsonl`; crash-safe line appends as shipped, atomic rewrites (temp file + rename) for the #13 edit/delete path; `schemaVersion` field with migration pass on startup; corrupted files are quarantined, never deleted
- **SessionService** — the engine → session-log link (#13): completed intervals always log, abandoned ones after ≥ 1 min of engine time. Interruption accounting (FR-8 / #13 item 3): the pure `InterruptionTracker` (`src/store/interruptions.ts`) absorbs an engagement sample on every engine tick — 1 Hz, zero extra timers, sampling stops with the ticks (`Services.focus.activeWindow != null`, feature-detected) — plus the `focus`/`blur` events every main window forwards (`src/store/focus-watch.ts`); a 3 s grace period keeps in-app churn (menus, reader iframes, window switches) out of the books, pausing freezes the accounting (paused time is excluded from `actualMinutes` already), and the away time lands in each focus record's `interruptionsMinutes`
- **Session log view (FR-8 / #13 item 4)** — the popover's third page (`src/ui/logview.ts`): one month behind a ‹ › navigator, sessions grouped by local day with per-day focus summaries (breaks listed but never counted), rows expanding inline into details, the edit form (task, tags, start date + time, duration) and a two-step delete; the footer's add form records sessions completed away from Zotero — they count toward the day's totals like any logged focus. Everything flows through the service's `SessionLogSource` surface (`listMonth` / `updateSession` / `deleteSession` / `addSession`): reads wait for the write tail to flush, and every mutation is serialized behind the engine appends' own tail, so an atomic rewrite and a same-month append can never interleave
- **Commitment mode (FR-5 / #10)** — the pure `isFocusLocked(timer)` guard (`src/store/prefs.ts`: the `commitmentMode` pref on + a focus interval that is running or paused — pausing is allowed and never defeats the lock, breaks never lock, idle unlocks) gates every early exit from one definition: the popover's skip / stop / interval switcher (stop is hidden outright, §2.2 item 5) and ArrowRight key, plus the global skip shortcut. The only exit is the deliberate 3-second hold on the popover's "End session early" button (pointer press or Space/Enter; any early release — pointer up/leave, key up, blur, the popover closing, the lock lifting — cancels): completing it asks the session service to `markNextSessionBroken()` *before* `timer.reset()`, so the record the engine writes on leaving the interval carries `broken: true` and logs unconditionally — the 1-minute floor exists to keep stray clicks out of the log, and a 3-second hold is the opposite of a stray click. The hold completes on its window timer alone (the danger-tinted fill sweep is pure decoration, frozen under reduced motion), the lock glyph rides chip + popover while active, and the broken session renders with the log view's danger border — kept, never deleted
- **Daily goal & streaks (FR-6 / #11)** — `src/stats/aggregate.ts` is the pure math: focus records bucket into local days through the one `computeDayWindow` definition (a night-owl 01:00 session belongs to yesterday's day at `dayStartHour` 2), each day met or not against the goal (`minutes` mode counts the honest focus total, `sessions` mode the completed pomodoros), and the streaks — the run ending today (which joins the moment the goal is met) or yesterday while today is open, plus the best run in the window — are always derived from records, never stored. `SessionService.getGoalSnapshot()` reads the rolling-year log, buckets, and counts; any edit / delete / manual add reflects on the next snapshot. The popover's goal footer (streak label + the 4 px progress bar, refreshed on open and interval ends — never per tick) and the chip tooltip's ≥2-day streak line render it; the P4 statistics KPIs will reuse the same aggregates
- **Item & collection linking (FR-7 / #12)** — `src/link/item-link.ts` is the single adapter module over the Zotero item/collection/reader surface (§5: every access feature-detected, so a future break is a one-file fix). Detection (the item open in the active reader tab, else the library selection; attachments resolve to their parent, notes never qualify) and resolution (display title + the primary collection, both frozen into the session record at link time) live there, alongside the picker's candidate search (`Zotero.Search` with a whole-library fallback) and the click-through (an already-open reader tab, else selection in the library). `SessionService` adopts an auto-detected link at every focus start — a free-text task or a manual link is intent and never stomped; a stale auto link yields to what the reader is on now — and exposes `currentLink` / `linkItem` / `linkCollection` / `clearLink` for the popover's task-row picker; the log view renders the frozen titles (deletion-safe by construction) and a linked session's title opens its item
- **Session tags (FR-9 / #14)** — `src/store/tags.ts` holds the pure side: the default palette (Reading ember / Writing violet / Review teal / Admin amber), the `tagColors` pref reader (JSON tag → `#rrggbb`, corrupt values degrade to the default palette), the case-insensitive resolver (unknown tags carry the neutral dot — names always ride along) and the suggestion ranking over records (most recent first, ties by frequency, derived from the log exactly like the streaks — never a stored counter). `SessionService.currentTags` / `setTags` ride the singleton; `suggestTags` reads the last two months of records. The popover's task row renders the chips line (dot + name + remove glyph, an add-tag editor whose suggestions surface the linked item's own Zotero tags first, `getItemTagNames`, then the recently used ones); the log view renders dots on rows and named chips in the detail; the tag → color mapping is the contract the FR-12 chart's color coding and the FR-13 CSV column read
- **SoundEngine / Soundscapes** — see §7 spike; audio graph: master gain → ducking gain → per-sound gains
- **ScrollerService (FR-10 / #15)** — `src/scroller/scroller-service.ts` is the map of `tabID → ScrollController` plus the single adapter over the reader surface (§5: `Zotero.Reader.getByTabID` → the feature-detected `_iframe` → §3.2's detection inside the iframe document), exposed as `Zotero.Flow.api.scroller`. The adapter descends into the view iframe the reader nests under `#primary-view` (`resolveViewDocument` in `containers.ts`) — pdf.js's `viewer.html` lives in that nested document, so `#viewerContainer` is one level below the reader's own document (the live pass is what pinned this down; a reader that inlines its view falls back to its own document). Snapshot views (#18) scroll through their root scroller — computed `overflow-y` reads "visible" there, so `detectScrollContainer` falls back to `scrollingElement` whenever the document has a scroll range — and so does an EPUB in the reader's Scrolled view, while an EPUB in its default paginated flow has nothing to scroll (`epubFlowModeOf` names that case for the pill's hint; #18, PR #57). The engine itself (`src/scroller/controller.ts`) is pure — the rAF scheduler and the frame clock are injectable like the timer's `Clock`, so the acceptance suite drives frames through a scripted queue; each frame advances a float position by `speed × dt` (dt ≤ 100 ms) and commands `Math.round(position)` through a direct `scrollTop` assignment (instant by construction — the `ScrollBehavior` "instant" token is not uniformly accepted across the supported ESR bases), a foreign scroll position rebases the accumulator (§3.4), and the document edge stops the loop with a one-shot end hook (the gentle toast) — see [AUTO-SCROLL.md §3](AUTO-SCROLL.md#3-engine-specification). Controllers die three ways: explicit stop, the completed run, or their own attached-container guard when the tab closes mid-scroll; a sweep on every service call drops stale entries (the attached guard reads a dead content wrapper — the tab-closed case — as detached instead of throwing)
- **Smart pause (FR-10 / #17)** — `src/scroller/smart-pause.ts` is the pure §2.2 watcher over the view the engine scrolls: passive listeners on the view document (`wheel`, `touchstart`, a pressed-pointer `pointermove`, the unmodified keyboard scroll keys outside text fields, `selectionchange` with a non-collapsed selection), the view frame's `resize`, a `ResizeObserver` on the container (sidebar drag, pane resize, zoom — the initial notification is ignored) and a `MutationObserver` on the reader document's `body[data-tool]` (Zotero's own `setTool` marker: anything but the pointer tool is annotating). `ScrollerService` creates one watcher per controller over the same `ReaderScrollContext` (so it dies with the controller) and arms the 400 ms grace window after every resume (`start` from paused, `resume`, `toggle`); pausing is the engine's own instant `pause()`, so reduced motion needs no special case. The pill manager completes the §3.1 lifecycle: a `Zotero.Notifier` `"tab"` observer (#46 item 1, PR #54) pauses the run and unmounts the pill the moment another tab is selected, with the 250 ms sync as the belt-and-braces fallback (no cross-tab scrolling, zero timers while the reader is hidden), and the shortcut re-attaches on return
- **Reader scroll pill (FR-10 / #16)** — `src/scroller/pill.ts` is the pure §2.3 surface (round play/pause, the 1–200 slider with wheel ±1, the live readout, preset chips, direction flip, close, the status line — paused resume hint / end note / "not available here" —, the 3 s idle fade, drag-to-lift, double-click resume) over an injected `ScrollPillHost`; `src/scroller/pill-manager.ts` binds one pill per main window, bottom-center over the active reader's iframe rect (`createWindowScrollUI` is the testable core — active tab, rect and reader type all injectable; the production adapters keep every `Zotero_Tabs` / `Reader._iframe` / content-type access in this one file), keeps it honest through a 250 ms sync (reposition on pane resizes, the synthetic "ended" state while the reader outlives its run, unmount on reader close) and owns §2.1's live keys — Alt+↑/↓ (±5 px/s) and Alt+←/→ (direction), window-capture, inert without a live run. Speeds persist per reader type in the `scrollSpeeds` pref (PDF, snapshot and EPUB). Activation: the `shortcutScroll` keyset key (the #9 machinery — recordable, conflict-checked, live-rebuilt) and the reader-toolbar button through the public `renderToolbar` hook (`src/scroller/reader-toolbar.ts` — the thin, defensive adapter: it mounts through the event's official `append()` slot and resolves the hosting chrome window through `reader._window`, both pinned by the live-reader suite, and its click lands in the manager's tested `toggleTab`)
- **Shortcuts (#9)** — a dedicated XUL `<keyset>` per main window (`src/ui/shortcuts.ts`), rebuilt the moment a shortcut pref changes; values are recorded in the preference pane (Ctrl/⌘ required, so plain typing never triggers anything) and checked for conflicts against Zotero's own `<key>` elements (`src/ui/shortcut-helpers.ts`) — a conflict is warned about in the pane, since Zotero resolves duplicate keys by document order
- **Preference pane (#9)** — the markup's `onload` calls back into `hooks.onPrefsEvent` with the pane window; `src/ui/prefs-pane.ts` binds every control manually (reads `getPref`, writes `setPref` — never Zotero's verbatim `preference=` binding) and every write is live: timer prefs reconfigure the engine through `watchTimerPrefs`, sound prefs ride the sound service's observers, behavior prefs are read where they matter
- **Soundscape UI (FR-4 / #8)** — the popover's second page. `src/ui/popover.ts` swaps exactly one view (timer or mixer) into the panel, so tab order and the focus trap always match the visible page; `src/ui/mixer.ts` builds the quick-toggle strip and the mixer — the sound-card grid, the 3-bar equalizer, the 3-sound cap, master volume and the save-mix chips — against an injected `MixerHost` (the production `SoundEngine` satisfies it structurally; the acceptance suite drives a recorder). The `soundVolumes` pref is the single record of the live mix: every UI action and every interval-switch `applyMix` (sound-service.ts) writes it back, so the strip, the sliders and the chips can never disagree with what is audible. Without an AudioContext the strip is not mounted at all and the mixer page is unreachable (the spike #4 fallback)

## 4. Data model

**Preferences** (`extensions.zotero.flow.*`, defaults in `addon/prefs.js` — the single source of truth, mirrored by `test/prefs-model.test.ts`):

- *Timer (FR-1)*: `focusMinutes=25`, `shortBreakMinutes=5`, `longBreakMinutes=15`, `cycleLength=4`, `autoStartBreaks=true`, `autoStartFocus=false`, `resumeOnRestart=true`
- *Sound engine (FR-3)*: `chimeFocus="bell"`, `chimeBreak="chime"` (ids: `bell | digital | woodblock | chime | none`), `chimeVolume=70`, `metronome=false`, `metronomeVolume=40`, `muteAll=false`
- *Notifications (FR-3)*: `toastNotifications=true`, `systemNotifications=true`
- *Soundscape mixer (FR-4)*: `masterVolume=70`, `soundVolumes="{}"` (the live-mix record — kept in lockstep by the mixer UI and by the service's `applyMix`), `mixFocus="{}"`, `mixBreak="{}"` (JSON maps `{"rain":40}` — a sound is on when its volume is > 0), `duckingEnabled=true`
- *Shortcuts (#9)*: `shortcutStartPause="accel shift F"`, `shortcutSkip="accel shift N"`, `shortcutPopover="accel shift D"`, `shortcutScroll="accel alt S"` (#16 — Ctrl/⌘+Alt+S per AUTO-SCROLL §2.1; space-separated XUL tokens, last token = the key `F` or a keycode `VK_F5`/`VK_SPACE`, `"none"` disables)
- *Behavior*: `commitmentMode=false`, `goalMode=minutes`, `goalMinutes=120`, `goalSessions=8`, `dayStartHour=0`, `titleCountdown=false`
- *Session tags (FR-9)*: `tagColors='{"Reading":"#FF5A36","Writing":"#7C6BFF","Review":"#2FB8A8","Admin":"#F5A623"}'` (tag → hex JSON, the FR-12/13 color contract; corrupt values fall back to the default palette)
- *Auto-scroll (FR-10)*: `scrollDefaultSpeed=45`, `scrollPresets=[20,45,80]` (comma string), `scrollSpeeds="{}"` (the per-reader-type last speed as JSON — #16; PDF, snapshot and EPUB), `autopilot=false`
- *Appearance (FR-15)*: `accent="ember"`, `reducedMotion="system"`

Foreign writes (about:config, or contexts still using Zotero's `preference=` binding) can land verbatim strings; all read paths go through the typed helpers in `src/store/prefs.ts`, which parse, clamp and fall back to documented defaults.

**Session record** (one JSONL line):

```json
{
  "id": "s_2x1qk7d9f_a1b2",
  "schemaVersion": 1,
  "type": "focus",
  "startedAt": "2026-12-26T05:50:00.000Z",
  "endedAt": "2026-12-26T06:15:12.000Z",
  "plannedMinutes": 25,
  "actualMinutes": 25.2,
  "completed": true,
  "broken": false,
  "interruptionsMinutes": 3.1,
  "itemId": "ABCD1234",
  "itemTitle": "A Survey on Flip Distance",
  "collectionId": "XYZ",
  "collectionName": "Computational Geometry",
  "tags": ["Reading"],
  "note": "",
  "commitmentMode": true
}
```

Titles/names are frozen into the record so the log survives item deletion. Aggregations (streaks, KPIs) are always computed from records — never cached as truth (FR-6). Ids are `s_<base36 ms>_<4 hex>` (`createSessionId`); timestamps are UTC `toISOString()` strings, rendered in local time by the log view; `commitmentMode` carries the pref's value at log time on every record, breaks included.

## 5. Compatibility strategy

- Manifest: `"strict_min_version": "7.0"`, `"strict_max_version": "11.*"` — mirrors how actively maintained plugins ride Zotero's rapid major-release cadence. The policy: the ceiling is the newest major verified by the CI smoke matrix, and it is bumped with each release after the matrix goes green.
- **Public APIs only**, where one exists: `Zotero.PreferencePanes.register`, `Zotero.Reader.registerEventListener` (for reader toolbar injection), `Zotero.Reader.getByTabID`; everything internal (`_iframe`, DOM selectors) is wrapped in one adapter module with feature detection, so a Zotero 9 breakage is a one-file fix
- No `localStorage`/`sessionStorage` (unsupported in Zotero plugins); ESM-friendly imports only (Zotero 8 removed legacy JSM patterns); standard promises only (Bluebird is gone in Z8)
- CI smoke matrix: the latest patch release of the Zotero 7 line (pinned in `ci.yml`, bumped by hand — the oldest supported major) + the current stable major (Zotero 11 as of 2026-12), resolved live from Zotero's download redirect; a pre-release channel for upcoming betas is planned but not yet part of the matrix

## 6. Testing, CI & release

- **Unit (Mocha inside a live Zotero — `npm test` / `zotero-plugin test`, files in `test/`):** startup & registration smoke, prefs data-model guard, timer state machine (phase transitions, persistence, `startPhase`/`statusChange`), sound DSP + engine acceptance, session store round-trips (append, atomic rewrites, the startup migration), interruption accounting (grace period, window events vs. engagement samples, pause freezing — FR-8), the FR-2 surfaces (chip, popover, title countdown), and the FR-3 alarm wiring (chimes at interval end, metronome mirroring, remembered mixes, toast + system notification actions) driving ManualClock engines and a recorder engine against the real main window, and the #9 suite (shortcut parsing & the recorder core, conflict detection against the live keysets, the per-window keyset with its pref-driven rebuilds, the timer-pref watcher, and the real pane markup — read from `chrome://` — mounted into the main window and driven end-to-end: clamped edits, chime previews through a swapped engine, recording, conflict warnings and clearing), and the FR-4 mixer suite (the strip's toggles and their pref persistence, the mixer page's card grid and volume sliders, the 3-sound cap, master volume with live apply, the save-mix chips, and the service+popover integration — one recorder driving both wirings so an interval switch is seen applying the remembered mix everywhere), and the #13 session-log suite (the atomic rewrite path — in-place edits, the unknown-id no-op, cross-month moves, unadoptable lines carried verbatim; the schema migration — legacy adoption with a stable id, idempotence, future-version passthrough; the log view — day grouping with per-day focus totals, the inline detail / edit / two-step delete / manual add flows, month navigation, the popover's third page with the header history button and the engine keys staying on the timer page), and the FR-5 commitment suite (`test/commitment.test.ts`: the pure lock guard across phases and prefs, the popover gating — hidden stop, revealed hold, disabled switcher, defense in depth against synthetic clicks, the swallowed ArrowRight —, the 3-second hold's start/cancel/complete with the broken record logged below the one-minute floor and the quiet toast, the service's one-shot broken marker, the chip glyph and the skip-shortcut guard), and the FR-6 goal suite (`test/goal.test.ts`: the pure day bucketing under a day-start offset, goal-met in both modes, the streak walks — today joining the moment it is met, an open today keeping the run alive, gaps, best runs, the night-owl boundary, sessions-mode counting completed pomodoros —, the service integration where manual add / edit / delete recalculate instantly, the popover footer's render + interval-end refresh with the no-fetch-on-ticks guard, and the chip's streak tooltip; the pane's goal controls land in the pane suite), and the FR-7 link suite (`test/link.test.ts`: the pure helpers — the primary-collection pick, the candidate ranking, the detection precedence —; the service's adoption path — auto-detect at focus start, free text and manual links never stomped, stale autos replaced, collection-only links, the record's frozen fields —; and the popover's task-row picker — the hint / search / adopt flow on scratch DOM, arrow-walking with Enter, Esc scoped to the picker, the clear affordance, and an unresolvable key keeping the free text — plus the log view's linked rendering in `test/logview-ui.test.ts`), and the FR-9 tags suite (`test/tags.test.ts`: the mapping — parse, corrupt fallback, resolve, normalize —, the suggestion ranking from records, the service's tag path with suggestions derived from the log, the popover's chips row with its add/remove/editor flow, and the log view's dots-and-chips rendering), and the FR-10 scroller suite (`test/scroller.test.ts`: §3.2's detection against scratch iframe documents — the `#viewerContainer` candidate, the scrollable-ancestor fallback, the null case and the predicate —; the controller on a scripted frame queue — the 1–200 clamp, the constant advance, the sub-pixel accumulator, the dt clamp, the parked-at-the-edge end with its one-shot hook and zero leaked frames, the reversed direction, pause/resume, the live direction flip, the foreign-position rebase, the quiet stop on a closed container and disposal —; and the service — the per-tab controller map with scripted resolution, toggle/pause/resume/stop, the clamped pref-sourced speed, the completed-run drop with the end hook, the stale-entry sweep and the shutdown disposeAll, plus the `Zotero.Flow.api.scroller` exposure), the #16 pill suite (`test/scroller-pill.test.ts`: the component on a scripted host — the running/paused/ended/unavailable renders, the round button and double-click resume, the slider and wheel ±1, the preset chips, the direction flip, close, the drag lift that ignores control presses, the idle fade and disposal —; the per-type speed pref (fallback, clamp, persistence); and the manager with scripted seams — the pill mounting over a scripted reader rect, pause/resume toggling, the quiet no-reader case, the unavailable pill, the per-type speed seeding a restart, the Alt+arrow keys incl. their inertness without a run, the ended state that survives while the reader lives and unmounts on its close, and the close/destroy paths), the #17 smart-pause suite (`test/scroller-smart-pause.test.ts`: every §2.2 trigger on a scratch view document with typed events — wheel, touch, drags vs hovers, the scroll keys vs shortcuts and text fields, selections, the tool marker, resizes incl. the observer's initial notification, the grace window on an injected clock, disposal — plus the service wiring: one watcher per controller, the grace after every resume, the watcher dying with the controller, the no-document context), the guards suite (`test/scroller-guards.test.ts`: the live-pass findings pinned on scratch DOM — the view-iframe descent, the snapshot root scroller, the dead-wrapper guards in the engine, and the pill manager's tab-switch pause + re-attach), and **the live-reader suite (`test/scroller-live.test.ts`)** — the automated half of the AUTO-SCROLL §4 pass: a hand-built 40-page PDF is imported into the throwaway library and opened in Zotero's real reader inside the CI smoke matrix, and the suite asserts the production adapters end to end — §3.2's detection against the real nested pdf.js document, the real rAF loop advancing `#viewerContainer`, the end-of-document hook, the toolbar button mounted through `append()` whose click reaches the hosting window, the pill anchored inside the reader rect, a wheel inside the view pausing the run, and the quiet stop when the tab closes mid-scroll), and `test/scroller-live-snapshot.test.ts` (the same pass on a real snapshot: root-scroller detection, real scrolling, the wheel pause, the `snapshot` type key); later: CSV serialization
- **Smoke checklist:** per-phase manual pass on Win/macOS/Linux (full FR acceptance criteria)
- **CI (GitHub Actions, `.github/workflows/`):** `ci.yml` on push/PR → lint + typecheck + build XPI (artifact) + privacy guard (zero-network grep) + live smoke matrix (Zotero 7 + latest stable); `release.yml` on `tag v*` → XPI + SHA-256 checksum + conventional-commit changelog on the GitHub Release, and `update.json`/`update-beta.json` (with SHA-512 hash) published to `gh-pages` for Zotero's update feed
- **Release cadence:** follows the roadmap milestones (v0.1.0-alpha → v1.0.0); semver once v1.0 ships

## 7. Known risks & spikes

| # | Risk / spike | When | Fallback |
|---|---|---|---|
| 1 | ~~**Audio playback in chrome context**~~ **RESOLVED (P1)**: WebAudio `AudioContext` works in the plugin sandbox; every sound is synthesized at runtime (no bundled assets, seamless loops by construction). Proven by `test/sound-engine.test.ts` on every CI smoke run; documented in [SOUNDS.md](../SOUNDS.md). Fallback if a future Zotero drops it: engine degrades to a silent no-op, notifications still fire | P1, day 1 | — |
| 2 | ~~**Reader tab lifecycle detection**~~ **RESOLVED (#46 item 1, PR #54)**: the pill manager registers one `Zotero.Notifier` `"tab"` observer for every window — `select` pauses the other live tabs and unmounts the pill at once, `close` drops the controller eagerly — the same observer Zotero's own reader subscribes to; the 250 ms sync stays as the fallback (repositioning, a reader reload that fires no tab event), and `test/scroller-tab-lifecycle.test.ts` proves the production observer on a live reader. Split view (#46 item 3) remains: one controller per tab, `#primary-view`'s pane | P3 | 250 ms polling fallback (cheap, safe) — current |
| 3 | ~~**PDF.js container selectors across reader versions**~~ **RESOLVED (P3 live pass)**: `#viewerContainer` is Zotero's PDF scroller, nested in the view iframe under `#primary-view`; the live-reader suite pins the shape on every CI run | P3 spike | Ordered candidate list + generic "scrollable ancestor" algorithm; graceful "not available" state |
| 4 | Zotero 9 breaking changes | ongoing | Adapter isolation (§5) + pre-release channel |

## 8. Privacy & performance

- Zero network calls, zero telemetry (CI greps for `fetch(`/`XMLHttpRequest`/`WebSocket` in src)
- Idle CPU ≈ 0 (event-driven; no polling when nothing runs); scroller rAF only while actively scrolling; UI updates throttled to 1 Hz
- Memory: audio buffers decoded lazily; session files streamed per month; target < 50 MB RSS overhead

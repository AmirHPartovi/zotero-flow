# Research: Flow app & Zotero platform study

> Research date: 2026-12-26. This document records what was verified about (1) the [Flow — Focus & Pomodoro Timer](https://www.flow.app) app by Yugen GmbH, and (2) the Zotero plugin platform, and how each Flow feature maps to Zotero Flow. Every claim in the feature spec traces back to a source listed at the bottom.

## 1. Flow app — feature inventory

Flow is a Pomodoro-based focus timer for iPhone, iPad, Mac, Apple Vision and Apple Watch, developed by **Yugen GmbH** (Frankfurt, Germany). 1M+ App Store downloads, 100k+ daily users. Its identity: *"a tiny but mighty app"* with a strictly minimal, dark, distraction-free interface.

### 1.1 Timer & sessions (free)

- Pomodoro timer with work intervals and breaks
- Multiple duration options for work sessions and breaks; configurable cycles and auto-start behavior (duration / breaks / cycles / auto-start are the four settings groups)
- Custom session titles
- **Metronome** for deep focus
- **Inspirational quotes** for motivation
- **Commitment mode** for self-control (Flow's strict mode)
- Notifications to remind of breaks; **customizable notification sounds for end of Flow and end of Break** (separately)
- Continue-working / take-break choice after each session

### 1.2 Statistics & tracking (mostly free)

- Statistics to track completed sessions; sessions overview & details
- Delete individual sessions; **manually add sessions** to statistics
- Sessions visually **grouped by date**
- **Tags** to organize sessions; overhauled chart with **categorized, color-coded bars by tag**
- **Trend badge** in statistics
- **CSV export including tags, total time and interruptions**
- **Interruptions**: total duration of interruptions shown in the Edit Session view

### 1.3 Premium ($2.99/mo, $17.99/yr, $39.99 lifetime — US App Store)

- **Streak feature**
- App blocker & web blocker (distraction blocking)
- Timer sync across iPhone, iPad, Mac
- Calendar integration (Apple Calendar; per Zapier's review, part of premium)
- iCloud sync of statistics

### 1.4 Platform presence

- **Menu bar timer on macOS** with countdown; the app "can float on top of other windows" (Zapier, Medium review)
- Apple Watch: dedicated watchOS app, circular widget, haptic notifications, Live Activity in Smart Stack
- iPhone/iPad: Home & Lock Screen widgets, daily statistics widget, Live Activities & Dynamic Island
- Apple Health sync; Shortcuts/App Intents (get session statistics, check cycle length & progress, change cycle length, set timer duration, tag sessions, retrieve timer state)
- "Day view" for macOS

### 1.5 Design language

- "Simple and conservative design that minimizes distractions"; minimalist interface, minimal buttons
- **Black background with dots underneath the timer representing each session and its completion** — the signature "session dots"
- System / Dark / Light modes
- Accessibility: Voice Control, Larger Text (up to 200%+), Differentiate Without Color, Sufficient Contrast options, Reduced Motion
- 19 languages

**Implication for Zotero Flow:** adopt dark-first minimal surfaces, one accent, the session-dots signature, tabular-numeral countdown, and Flow's calm microcopy — while replacing Apple-platform surfaces (menu bar, watch, widgets) with Zotero-native surfaces (toolbar chip, reader HUD, window title).

## 2. Zotero platform study

### 2.1 Plugin architecture (Zotero 7 & 8)

- Bootstrapped plugins packaged as XPI: **`manifest.json`** (WebExtension-style, `manifest_version: 2`, with an `applications.zotero` block: `id`, `update_url`, `strict_min_version`, `strict_max_version`) + **`bootstrap.js`** with lifecycle hooks `install / uninstall / startup / shutdown` and window hooks `onMainWindowLoad / onMainWindowUnload`
- Preference panes: `Zotero.PreferencePanes.register({ pluginID, src, scripts, stylesheets })`; inputs bind directly via `preference="extensions.zotero.<id>.<key>"`
- Reader UI events: `Zotero.Reader.registerEventListener(type, handler, pluginID)` — event types include `renderToolbar`, `renderTextSelectionPopup`, `createViewContextMenu`, `createAnnotationContextMenu`, `renderSidebarAnnotationHeader` (useful for injecting reader UI without touching internals)
- Getting the active reader: `Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)` (as used by zotero-plugin-toolkit)
- Reader DOM scrolling is proven feasible: zotero-figure scrolls the reader viewport via `viewport.scrollTo({ behavior: "smooth", top })`
- `localStorage` / `sessionStorage` are **not supported** in Zotero plugins; use prefs and files
- Zotero 8 released (after a ~year-long beta) on the Firefox 140 ESR base (FF 115→140 changes: ESM migration, Bluebird removal, etc.); Zotero now follows a **faster major-release cadence** (9, 10, … planned), and the team is discussing a stable plugin API versioning model

### 2.2 Standard tooling

- [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) — TypeScript + esbuild scaffold (`src/`, `addon/`, `zotero-plugin.config.ts`, `typings/`), used by nearly all modern plugins; supports building for Zotero 7–9
- [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit) — helper APIs (reader access, UI elements, preferences, prompts)
- Update mechanism: self-hosted JSON update manifest served from GitHub Releases / `gh-pages`

### 2.3 Gap analysis — why this plugin is new

- **No auto-scroll exists in Zotero readers.** Community request from 2024: middle-click autoscroll and reader auto-scroll "is not available in Zotero… PDF/EPUB/Snapshot reader" — confirmed by Zotero devs as absent
- **No pomodoro/focus plugin exists.** A code search of the community plugin index `zotero-chinese/zotero-plugins` (712-star awesome-list of all known Zotero plugins) returns **zero** results for "pomodoro"; nothing in the index provides timers, session logging or focus statistics
- Closest existing plugins cover adjacent needs (zotero-style: tags/progress; zotero-figure: reader navigation) — none cover focus/reading-time workflows

## 3. Feature mapping: Flow → Zotero Flow

| Flow feature | Zotero Flow adaptation | Phase |
|---|---|---|
| Pomodoro intervals, cycles, auto-start | Same, in a preference pane | P1 |
| Menu bar countdown | **Toolbar chip** + optional window-title countdown | P1 |
| Main timer UI (ring, session dots) | Timer popover anchored to the chip | P1 |
| End-of-interval sounds, metronome | Same — synthesized at runtime, nothing bundled (the #4 spike outcome; see SOUNDS.md) | P1 |
| — (premium: soundscapes) | **Ambient soundscape library, free** | P1 |
| Commitment mode | Same: skip/stop locked, 3-second-hold emergency exit, session marked broken | P2 |
| — (premium: streaks) | **Streaks, free**, recalculated from the log | P2 |
| Daily goal | Same (minutes or sessions) | P2 |
| Tasks & projects | **Zotero items & collections** with auto-detect from the active reader tab | P2 |
| Session titles | Auto-filled from item title + editable | P2 |
| Session edit / manual add / delete, grouped by date | Same in the session log view | P2 |
| Interruptions (total per session) | Track time outside the Zotero window during focus | P2 |
| Tags with color-coded chart bars | Session tags (suggested from item tags) | P2 |
| Statistics, trend badge, CSV export | Statistics view + CSV (same columns + item/collection) | P4 |
| App & web blocker | **Not portable** — zen mode + interruption logging instead | P5 |
| Floating timer on top | Focus HUD overlay inside the reader (zen mode) | P5 |
| Apple Watch / widgets / Live Activity | **Not portable** — reader HUD + toolbar chip are the always-visible surfaces | — |
| iCloud sync | **Out of scope** — local-first + JSON backup/restore | P4 |
| Apple Calendar / Health sync | Optional `.ics` export (nice-to-have, P5) | P5 |
| Shortcuts / App Intents | Keyboard shortcuts | P1 |
| Quotes & metronome | Both included (quotes optional, P5) | P5 |
| 19 languages | en-US + fa-IR first, Fluent community framework | P5 |
| — | **Auto-scroll (1–200 px/s) for PDF/EPUB/snapshots** — new, no Zotero equivalent | P3 |
| — | **Reading autopilot** — auto-scroll tied to pomodoro phases | P3 |

## 4. Technical risks

1. **Reader internals are not a public API.** The scroll container lives inside the reader iframe (PDF.js `#viewerContainer` and equivalents). Mitigation: isolate behind `ScrollerService`, feature-detect selector candidates per reader type, graceful degradation, watch zotero-dev for Zotero 9 changes.
2. **Audio in a chrome-privileged window.** `new Audio(...)` is unproven in Zotero's main window. Mitigation: P1 spike with fallback chain (HTMLAudioElement + blob URL from `IOUtils.read` → WebAudio `AudioContext` decode → drop to system notification without sound). Nothing in P1 blocks on the spike succeeding — worst case, chimes ship one patch later.
3. **Faster Zotero majors.** Mitigation: wide `strict_min_version`–`strict_max_version` ("7.0"–"11.*", the ceiling bumped with each release after the CI matrix goes green), CI smoke matrix, avoid non-public APIs except behind feature detection.
4. **Multi-window & split readers.** Mitigation: all controllers keyed by window/tab; never assume a single main window.

## 5. Sources

- Flow official site — https://www.flow.app (accessed 2026-12-26)
- Flow on the App Store (full description, IAP pricing) — https://apps.apple.com/us/app/flow-focus-pomodoro-timer/id1423210932
- Flow blog: Apple Watch release — https://www.flow.app/blog/flow-is-now-available-for-apple-watch
- Zapier: The 5 best Pomodoro timer apps — https://zapier.com/blog/best-pomodoro-apps
- Medium: "How I Amplified My Productivity with FLOW" (menu bar / design notes) — https://medium.com/design-bootcamp/how-i-amplified-my-productivity-with-flow-the-minimalistic-mac-app-3188e0ede53a
- Zotero forums: auto-scroll absent in readers — https://forums.zotero.org/discussion/110301/
- Zotero forums: "A faster release cycle for Zotero" (Zotero 8 release) — https://forums.zotero.org/discussion/129153/a-faster-release-cycle-for-zotero
- Zotero forums: plugin compatibility model — https://forums.zotero.org/discussion/133127/
- Zotero 7 for Developers (official) — https://www.zotero.org/support/dev/zotero_7_for_developers
- Zotero 8 Plugin Development Guide (community) — https://gist.github.com/EwoutH/04c8df5a97963b5b46cec9f392ceb103
- zotero-plugin-template — https://github.com/windingwind/zotero-plugin-template
- zotero-plugin-toolkit (reader access pattern) — https://github.com/windingwind/zotero-plugin-toolkit
- zotero-figure (reader viewport scrolling precedent) — https://github.com/MuiseDestiny/zotero-figure
- Community plugin index (gap analysis) — https://github.com/zotero-chinese/zotero-plugins

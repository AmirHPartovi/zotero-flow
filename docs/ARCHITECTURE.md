# Architecture

Technical plan for Zotero Flow. Companion to [FEATURES.md](FEATURES.md) (what) — this document is the *how*: stack, module layout, data model, compatibility strategy, testing and release.

## 1. Stack

- **Language:** TypeScript (strict)
- **Scaffold/build:** [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) — esbuild-based `zotero-plugin` build tool producing the XPI; Hot-reload dev setup against Zotero 7/8
- **Runtime helpers:** [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit) (reader access, UI helpers, preferences)
- **UI:** no framework — plain DOM + SVG (progress ring), CSS custom properties for theming. Keeps the XPI small and startup instant
- **i18n:** Fluent (`.ftl`), Zotero's native plugin localization
- **Tests:** Vitest for pure logic (engine, stats, streaks); Playwright-free manual smoke checklist per release
- **Audio:** bundled CC0 `.ogg`; decoded once, played through WebAudio or HTMLAudioElement (decided by the P1 spike, see §7)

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
│   │   └── session-store.ts  # monthly JSONL append/edit, schema versioning
│   ├── link/
│   │   └── item-link.ts      # item/collection detection & resolution
│   ├── stats/
│   │   ├── aggregate.ts      # pure: sessions -> KPIs, charts, streaks
│   │   └── export.ts         # CSV + JSON backup/restore
│   ├── sound/
│   │   ├── engine.ts         # chimes, metronome, ducking
│   │   └── soundscapes.ts    # mixer, loop points, per-interval mixes
│   ├── scroller/
│   │   ├── controller.ts     # per-reader scroll controller (rAF loop)
│   │   ├── containers.ts     # per-type container detection
│   │   └── autopilot.ts      # timer <-> scroller integration
│   ├── ui/
│   │   ├── chip.ts  popover.ts  pill.ts  hud.ts  stats-view.ts  toast.ts
│   │   └── styles.css        # tokens + components (light/dark/RTL)
│   └── bootstrap.ts          # lifecycle wiring, Zotero.Flow namespace
├── addon/
│   ├── manifest.json         # applications.zotero block
│   ├── prefs.js              # default prefs
│   ├── preferences.xhtml     # pref pane
│   └── content/sounds/*.ogg  # bundled CC0 audio
├── locale/{en-US,fa-IR}/*.ftl
└── zotero-plugin.config.ts
```

## 3. Lifecycle & services

- `bootstrap.ts` implements `install / startup / shutdown / uninstall` + `onMainWindowLoad / onMainWindowUnload` (the bootstrapped plugin contract for Zotero 7+)
- All services live on a singleton `Zotero.Flow`; UI registers itself per main window (multi-window safe: every window gets a chip; the popover binds to its window's document)
- **TimerService** — pure state machine (`idle → focusing ⇄ paused → shortBreak → … → longBreak → idle`), driven by an injectable clock; emits `tick`, `phaseChange`, `complete`. No DOM, no timers leak into shutdown
- **SessionStore** — appends session records to `[profile]/zotero-flow/sessions-YYYY-MM.json`; atomic writes (temp file + rename); `schemaVersion` field with migration pass on startup; corrupted files are quarantined, never deleted
- **SoundEngine / Soundscapes** — see §7 spike; audio graph: master gain → ducking gain → per-sound gains
- **ScrollerService** — map of `tabID → ScrollController`; see [AUTO-SCROLL.md §3](AUTO-SCROLL.md#3-engine-specification)
- **Shortcuts** — main-window key listeners with conflict checking against Zotero's own keys; all shortcuts user-configurable

## 4. Data model

**Preferences** (`extensions.zotero.flow.*`): `focusMinutes=25`, `shortBreakMinutes=5`, `longBreakMinutes=15`, `cycleLength=4`, `autoStartBreaks=true`, `autoStartFocus=false`, `resumeOnRestart=true`, `commitmentMode=false`, `goalMode=minutes`, `goalMinutes=120`, `goalSessions=8`, `dayStartHour=0`, `chimeFocus="bell"`, `chimeBreak="chime"`, `metronome=false`, `scrollDefaultSpeed=45`, `scrollPresets=[20,45,80]`, `autopilot=false`, `titleCountdown=false`, `accent="ember"`, `reducedMotion="system"`.

**Session record** (one JSONL line):

```json
{
  "id": "s_1735113600000_a1b2",
  "schemaVersion": 1,
  "type": "focus",
  "startedAt": "2026-12-26T09:20:00+03:30",
  "endedAt": "2026-12-26T09:45:12+03:30",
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

Titles/names are frozen into the record so the log survives item deletion. Aggregations (streaks, KPIs) are always computed from records — never cached as truth (FR-6).

## 5. Compatibility strategy

- Manifest: `"strict_min_version": "7.0"`, `"strict_max_version": "10.*"` — mirrors how actively maintained plugins (e.g., zotero-better-notes declaring 8.0-beta.21–10.99.99) ride Zotero's new faster major-release cadence
- **Public APIs only**, where one exists: `Zotero.PreferencePanes.register`, `Zotero.Reader.registerEventListener` (for reader toolbar injection), `Zotero.Reader.getByTabID`; everything internal (`_iframe`, DOM selectors) is wrapped in one adapter module with feature detection, so a Zotero 9 breakage is a one-file fix
- No `localStorage`/`sessionStorage` (unsupported in Zotero plugins); ESM-friendly imports only (Zotero 8 removed legacy JSM patterns); standard promises only (Bluebird is gone in Z8)
- CI smoke matrix: latest Zotero 7 + Zotero 8 stable; a pre-release channel for Zotero 9 betas

## 6. Testing, CI & release

- **Unit (Vitest):** timer state machine (phase transitions, persistence serialization), streak/aggregate math, CSV serialization, container-detection logic (jsdom)
- **Smoke checklist:** per-phase manual pass on Win/macOS/Linux (paris: full FR acceptance criteria)
- **CI (GitHub Actions):** `push` → lint + typecheck + test + build XPI (artifact); `tag v*` → attach XPI to GitHub Release + publish `update.json` (with SHA-256) to `gh-pages` for Zotero's update feed
- **Release cadence:** follows the roadmap milestones (v0.1.0-alpha → v1.0.0); semver once v1.0 ships

## 7. Known risks & spikes

| # | Risk / spike | When | Fallback |
|---|---|---|---|
| 1 | **Audio playback in chrome context** — verify `HTMLAudioElement` with a blob URL built from `IOUtils.read` of the bundled `.ogg`; else `AudioContext.decodeAudioData` | P1, day 1 | Chimes delayed to a patch release; notifications still fire (sound-less). Soundscapes (looping, mixing) require WebAudio — if impossible, ship metronome/chimes only and re-scope FR-4 openly |
| 2 | **Reader tab lifecycle detection** — find the cleanest hook for tab open/select/close | P3, day 1 | 250 ms polling fallback (cheap, safe) |
| 3 | **PDF.js container selectors across reader versions** | P3 spike | Ordered candidate list + generic "scrollable ancestor" algorithm; graceful "not available" state |
| 4 | Zotero 9 breaking changes | ongoing | Adapter isolation (§5) + pre-release channel |

## 8. Privacy & performance

- Zero network calls, zero telemetry (CI greps for `fetch(`/`XMLHttpRequest`/`WebSocket` in src)
- Idle CPU ≈ 0 (event-driven; no polling when nothing runs); scroller rAF only while actively scrolling; UI updates throttled to 1 Hz
- Memory: audio buffers decoded lazily; session files streamed per month; target < 50 MB RSS overhead

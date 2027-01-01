<p align="center">
  <img src="addon/content/icons/icon.svg" width="120" alt="Zotero Flow logo" />
</p>

# Zotero Flow

> A [Flow](https://www.flow.app)-inspired focus & reading companion for Zotero — a Pomodoro timer, streaks and statistics, ambient soundscapes, and auto-scroll — inside the reader where your papers already live.

[![License: MIT](https://img.shields.io/badge/License-MIT-FF5A36.svg)](LICENSE)
[![Zotero](https://img.shields.io/badge/Zotero-7%20%E2%80%93%2011-CC4A22)](#compatibility)
[![CI](https://github.com/AmirHPartovi/zotero-flow/actions/workflows/ci.yml/badge.svg)](https://github.com/AmirHPartovi/zotero-flow/actions/workflows/ci.yml)
[![Status](https://img.shields.io/badge/Status-Phase%204%20complete-2FB8A8)](ROADMAP.md)

## Why this plugin exists

1. **Zotero's readers have no auto-scroll.** The built-in PDF / EPUB / snapshot readers cannot scroll by themselves — a years-old community request that remains unimplemented ([Zotero forums](https://forums.zotero.org/discussion/110301/the-automatic-scroll-reading-button-of-the-mouse-is-not-available-in-zetero-can-it-be-improved)).
2. **No focus timer exists in the ecosystem.** A search of the community plugin index ([zotero-chinese/zotero-plugins](https://github.com/zotero-chinese/zotero-plugins)) returns nothing for "pomodoro" or focus timers (checked 2026-12-26).
3. **Context switching kills focus.** Flow (the wonderful Mac/iPhone app by Yugen GmbH) proves how motivating a calm timer can be — but it lives outside your reading environment. This plugin brings that experience *into* Zotero: **tasks are items, projects are collections**, and the timer is one click from the page you're reading.

## Planned features

| # | Feature | Flow equivalent | Phase |
|---|---------|-----------------|-------|
| 1 | Pomodoro engine — focus / short / long breaks, configurable durations & cycle length, auto-start, pause/resume/skip | ✔ | P1 |
| 2 | Toolbar countdown chip + timer popover with progress ring and session dots | Menu-bar timer & main app | P1 |
| 3 | Interval chimes, metronome tick, in-app toasts & system notifications | ✔ | P1 |
| 4 | **Ambient soundscape library with mixer** — ten synthesized loops, free (paid in Flow) | ✔ (premium) | P1 |
| 5 | Commitment mode — sessions can't be abandoned | ✔ | P2 |
| 6 | Daily goal + honest streaks | ✔ (streaks are premium) | P2 |
| 7 | Sessions linked to **Zotero items & collections** with auto-detect | Tasks & projects | P2 |
| 8 | Session log — edit, manual add, delete, interruption tracking | ✔ | P2 |
| 9 | Color-coded tags for sessions | ✔ | P2 |
| 10 | **Auto-scroll for PDF / EPUB / snapshots at adjustable speed (1–200 px/s)** | — *beyond Flow* | P3 |
| 11 | Reading autopilot — scroll while focusing, pause on breaks | — *beyond Flow* | P3 |
| 12 | Statistics dashboard — KPIs, tag-colored charts, trend badge, heatmap | ✔ | P4 |
| 13 | CSV export (tags, totals, interruptions) + JSON backup/restore | ✔ (CSV) | P4 |
| 14 | Zen reading mode + focus HUD | Floating timer | P5 |
| 15 | Dark/light theming, accessibility (reduced motion, high contrast, RTL) | ✔ | P5 |
| 16 | Localization — en-US, fa-IR, community via Fluent | 19 languages | P5 |

Full spec: [docs/FEATURES.md](docs/FEATURES.md)

## Roadmap at a glance

| Phase | Theme | Ships | Est. effort | Tracking |
|-------|-------|-------|-------------|----------|
| P0 | Foundations — scaffold, build, CI | — | ~2 dev-days | issues labeled `phase-0` |
| P1 | Core Pomodoro + sound engine | v0.1.0-alpha | ~8 dev-days | `phase-1` |
| P2 | Focus parity — commitment, goals, tracking | v0.3.0-beta | ~7 dev-days | `phase-2` |
| P3 | Auto-scroll | v0.6.0-beta | ~7 dev-days | `phase-3` |
| P4 | Statistics & export | v0.9.0-rc | ~6 dev-days | `phase-4` |
| P5 | Polish, localization & release | v1.0.0 | ~6 dev-days | `phase-5` |

Details, exit criteria, milestones and risks: [ROADMAP.md](ROADMAP.md)

## Design (wireframes)

![Timer popover](docs/assets/wireframe-timer-popover.svg)

![Reader auto-scroll pill](docs/assets/wireframe-reader-pill.svg)

![Statistics dashboard](docs/assets/wireframe-stats.svg)

Full design system: [docs/UI-UX-DESIGN.md](docs/UI-UX-DESIGN.md)

## Design principles

1. **Calm, dark, minimal** — one accent, big tabular numerals, Flow's signature session dots. Nothing shouts.
2. **Reader-first** — every action reachable without leaving the page. Overlays, not dialogs.
3. **Zotero-native** — items, collections and tags are the data model; no parallel task database.
4. **Free & local** — everything free, including what Flow paywalls. No accounts, no telemetry, your data stays on your machine.

## Documentation

| Doc | Contents |
|-----|----------|
| [ROADMAP.md](ROADMAP.md) | Phased plan, milestones, exit criteria, risks |
| [docs/RESEARCH.md](docs/RESEARCH.md) | Flow feature inventory & Zotero platform study (with sources) |
| [docs/FEATURES.md](docs/FEATURES.md) | Complete feature specification (FR-1 … FR-16) |
| [docs/UI-UX-DESIGN.md](docs/UI-UX-DESIGN.md) | Design system, tokens, component specs, wireframes |
| [docs/AUTO-SCROLL.md](docs/AUTO-SCROLL.md) | Auto-scroll deep specification |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Technical architecture, data model, testing & release |

## Compatibility

Zotero 7 through 11 — Windows, macOS, Linux. Zotero now ships major versions on a [rapid ~6–10-week cycle](https://www.zotero.org/blog/a-faster-release-cycle-for-zotero); this plugin rides it by declaring `strict_min_version: 7.0` up to the latest major verified in CI (currently 11), avoiding unstable APIs where possible (see [compatibility strategy](docs/ARCHITECTURE.md#5-compatibility-strategy)). Every push to `main` and every pull request is smoke-tested against Zotero 7 and the latest stable release.

## Status

**In development — Phases 1–4 complete; the `v0.6.0-beta` and `v0.9.0-rc` releases are next.** Landed: the pure timer engine with restart persistence (#5), the toolbar countdown chip and timer popover (#6), the fully-synthesized sound engine — chimes, metronome and ten ambient soundscape loops (#7/#8) — the interval-end alarm wiring: chimes at interval end, a metronome that mirrors focus, remembered mixes on interval switch, and the actionable in-app toast + system notification (#7), the preference pane with live-applying controls plus global, conflict-checked keyboard shortcuts (#9), and the soundscape mixer UI (#8) — the popover quick-toggle strip and the mixer panel with the sound-card grid, equalizer, 3-sound cap, master volume and save-mix chips. Phase 2 then landed: the session-log data layer is live — every completed interval (and abandoned ones after a minute of engine time) now writes a record to `sessions-YYYY-MM.jsonl`, the popover's task row feeds each note, and the service is exposed as `Zotero.Flow.api.session`; interruption tracking is live too — away time while a focus interval runs fills each record's `interruptionsMinutes`; and the session log is now complete — a log view in the popover (its third page) browses months of sessions grouped by day with per-day focus totals, every record editable inline (times, task, tags, note), deletable and manually addable, with a `schemaVersion` migration guarding older logs (#13); commitment mode is live too (#10) — with the pref on, a running focus interval locks its skip / stop / interval switcher and the skip shortcut (pausing stays free), the only exit is a deliberate 3-second hold that honestly logs the session as broken (visible in the log with the danger border — kept, never deleted), and the lock glyph rides chip + popover while the Behavior pane carries the toggle; and daily goals & streaks are live (#11) — a minutes-or-sessions goal with a configurable day start, the popover footer's streak label + daily-goal bar, the chip tooltip's streak line, and streaks always recalculated from the session log (never a stored counter); and item/collection linking is live (#12) — a focus session is auto-attributed to the item open in the active reader (or the library selection) at start, the popover's task row became an item/collection search picker with the free-text fallback, every record freezes the item title + primary collection so the log survives item deletion, and a linked session's title in the log opens its item — its reader tab, else the library selection; and session tags are live (#14) — the popover's task row carries a color-dot chips line (Reading / Writing / Review / Admin by default, the `tagColors` pref the FR-12 chart and FR-13 CSV will read), suggestions surface the linked item's own Zotero tags plus the log's recently used ones, and the log view renders tag dots on rows and named chips in the detail; the first automated release, `v0.1.0-alpha.2`, is out — XPI + SHA-256 on GitHub Releases — and the Phase 2 milestone release **`v0.3.0-beta`** shipped on 2026-12-29: XPI (67 KB) + SHA-256 + changelog on the release, with the update feed live end-to-end (`update-beta.json` published to `gh-pages` and served via GitHub Pages, so installed copies check for updates). Phase 2 is complete. Phase 3 is underway: the auto-scroll **engine** is live (#15) — `src/scroller/` carries the pure per-reader rAF controller (1–200 px/s, sub-pixel accumulation, the ≤ 100 ms dt clamp, end-of-document detection, a never-fight-the-user rebase rule), §3.2's feature-detected container detection (`#viewerContainer`, then the scrollable ancestor of `.pdfViewer`), and the tab-keyed service behind `Zotero.Flow.api.scroller` with the single adapter over the reader internals; and the floating control **pill** is live too (#16) — the §2.3 surface (round play/pause, the 1–200 slider with wheel fine-tuning, the live px/s readout, Slow/Steady/Brisk presets, direction flip, the paused/end/not-available status line, idle fade, drag-to-lift) floating bottom-center over the reader, speeds remembered per reader type, activated through the reader-toolbar button, the `Ctrl/⌘+Alt+S` keyset shortcut (recordable in the pane) and the live Alt+↑/↓/←/→ keys; and smart pause is live (#17) — any manual input inside the reader (wheel, touch, a drag, the scroll keys, a text selection, an annotation tool, a sidebar drag or resize) pauses scrolling without touching the timer, with a 400 ms grace window after every resume. The whole chain is verified against a live reader by `test/scroller-live.test.ts`, which opens a real PDF in Zotero's reader on every CI run (the adapter reads the pdf.js view the reader nests under `#primary-view`). The snapshot reader is live too (#18, the snapshot half — the view document scrolls through its root scroller, verified by `test/scroller-live-snapshot.test.ts`). **Phase 3 is complete.** The EPUB reader is live (#18, the EPUB half): Zotero's EPUB reader is paginated by default, where nothing scrolls, so the pill names the fix ("Paginated view — View ▸ Scrolled to auto-scroll") and the run starts by itself the moment the reader switches to its Scrolled view — verified on a real EPUB by `test/scroller-live-epub.test.ts`. Reading autopilot is live (#19): with the pref on, a running focus interval scrolls the active reader of every window, breaks, a paused timer and idle pause it, and the next focus resumes it; a manual pause always wins until the timer moves. The toggle sits in the popover's goal footer and in the pane's Auto-scroll section (which now binds the default speed, the three presets and the autopilot pref), and the pill's status line reads "Autopilot · following the timer". What remains in Phase 3 is split view (#46 item 3). **Phase 4 is underway:** the statistics dashboard is live (#20) — a window overlay opened from the popover's header button or Tools ▸ "Zotero Flow Statistics", with the Today / Week / Month / All ranges, three KPI cards (focus time with its trend badge against the previous period, sessions against the range's goal, the current streak), and the tag-colored stacked chart — the day's hours, 7 or 30 day bars, or monthly bars — whose every segment comes from the pure `src/stats/dashboard.ts` so the view reconciles with the session log by construction. The look-back surfaces are live too (#21) — the GitHub-style 12-week heatmap (its day totals are the same daily aggregates the goal and the streaks compute, each cell lit by quarters of the daily goal with a date · time · sessions tooltip) and the per-collection and per-item tables (focus time, sessions, share, spark bars, the top 10 with "Show all", an item row opening its item through the #12 resolution). Export and backup are live too (#22): the dashboard's export row writes the range it shows as CSV (Flow's column set plus the Zotero item and collection columns, UTF-8 with BOM for Excel), and Preferences ▸ Data shows the data folder, opens it, exports the whole log, and backs up or restores everything — settings and session log together — as one schema-versioned JSON file, with merge-or-replace behind a confirmation. **Phase 4 is complete.** Phase 5 is underway: **zen mode & the focus HUD are live (#23)** — Flow's distraction-free timer, reader edition: the `Ctrl/⌘+Alt+Z` shortcut or the popover's "Zen mode" chip dims Zotero's chrome rows in place (nothing reflows, the page never moves; hover brings a row back, a press on it leaves) while the reader keeps its own toolbar and sidebar, and a minimal HUD floats at the top corner of the reading area — a mini ring that is also the start / pause / resume button, the 28 px countdown, the phase in words and the cycle dots; Escape, the shortcut, the HUD's ×, a press on the dimmed chrome or leaving the reader tab always brings everything back. With the reading autopilot and a soundscape it is the plugin's "deep reading" mode. What remains before v1.0 is the rest of Phase 5 ([issues labeled `phase-5`](https://github.com/AmirHPartovi/zotero-flow/issues?q=label%3Aphase-5)). Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Your data

Everything the plugin stores lives in one folder on your machine, `[profile]/zotero-flow/`: the session log as one `sessions-YYYY-MM.jsonl` file per month, the timer checkpoint, and the folders a replace-restore moves previous logs into. No accounts, no sync, no network calls (CI greps for them). Preferences ▸ Zotero Flow ▸ Data shows the path, opens the folder, exports every session as CSV, and writes or restores a JSON backup of the settings and the whole log — the way to move your history to another computer or profile.

## Development

```bash
npm install        # once
npm start          # hot-reload dev loop against your Zotero (see .env.example)
npm run build      # → .scaffold/build/zotero-flow.xpi (+ typecheck)
npm test           # runs the suite inside a live Zotero (headless on CI)
npm run lint:check
```

CI runs lint, typecheck, the build, a zero-network privacy guard and the test suite inside Zotero 7 + the latest stable on every push to `main` and every pull request. Releases are fully automated: `npm run release` bumps the version, tags, and the [release pipeline](.github/workflows/release.yml) publishes the XPI, a SHA-256 checksum and the `update.json` / `update-beta.json` feed to `gh-pages`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full guide and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community standards.

## Acknowledgments

- Inspired by [Flow — Focus & Pomodoro Timer](https://www.flow.app) by Yugen GmbH. This is an independent community plugin — not affiliated with or endorsed by Yugen GmbH.
- Built on [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) and [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit) by windingwind.

## License

[MIT](LICENSE) © 2026 Amir Hossein Partovi

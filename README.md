# Zotero Flow

> A [Flow](https://www.flow.app)-inspired focus & reading companion for Zotero — a Pomodoro timer, streaks and statistics, ambient soundscapes, and auto-scroll — inside the reader where your papers already live.

[![License: MIT](https://img.shields.io/badge/License-MIT-FF5A36.svg)](LICENSE)
[![Zotero](https://img.shields.io/badge/Zotero-7%20%7C%208%20%7C%209%2B-CC4A22)](#compatibility)
[![Status](https://img.shields.io/badge/Status-Planning-FFB84D)](ROADMAP.md)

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
| 4 | **Ambient soundscape library with mixer** — bundled & free (paid in Flow) | ✔ (premium) | P1 |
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

Zotero 7 (stable), Zotero 8 (Firefox-140-based, [released after a year-long beta](https://forums.zotero.org/discussion/129153/a-faster-release-cycle-for-zotero)) and future versions — Windows, macOS, Linux. The plugin will declare a wide `strict_min_version`–`strict_max_version` range and avoid unstable APIs where possible (see [compatibility strategy](docs/ARCHITECTURE.md#5-compatibility-strategy)).

## Status

**Planning.** The roadmap is fully specified and tracked in [issues](https://github.com/AmirHPartovi/zotero-flow/issues). Development starts with Phase 0; contributions are welcome once the scaffold lands.

## Acknowledgments

- Inspired by [Flow — Focus & Pomodoro Timer](https://www.flow.app) by Yugen GmbH. This is an independent community plugin — not affiliated with or endorsed by Yugen GmbH.
- Will be built on [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) and [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit) by windingwind.

## License

[MIT](LICENSE) © 2026 Amir Hossein Partovi

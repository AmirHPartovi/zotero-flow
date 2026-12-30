# Contributing to Zotero Flow

Thanks for your interest in making Zotero Flow better! This document covers the
practical parts: setting up a dev environment, the workflow we follow, and the
rules the codebase is held to.

## Project map

| Path | What lives there |
|------|------------------|
| `docs/` | The plan: features (FR-1…FR-16), UI/UX design system, architecture, roadmap |
| `issues` | One issue per roadmap item, labeled `phase-0` … `phase-5` |
| `src/` | Plugin source (TypeScript), laid out per [docs/ARCHITECTURE.md §2](docs/ARCHITECTURE.md) |
| `addon/` | Static plugin files: manifest, bootstrap, prefs, locale, pane markup |
| `test/` | Test suite — runs **inside a live Zotero** (`npm test`) |
| `.github/workflows/` | CI (lint/build/test/smoke) and the release pipeline |

Start with [ROADMAP.md](ROADMAP.md) for the big picture and pick an issue from
the current phase. Issues are deliberately small; if you want to work on one,
comment on it so we can assign you.

## Development setup

Requirements: Node.js 22+, npm, and a Zotero 7+ installation for hot-reload
development and tests.

```bash
git clone https://github.com/AmirHPartovi/zotero-flow.git
cd zotero-flow
npm ci                # installs exactly package-lock.json; use npm install
                      # only when you change dependencies (then commit the lockfile)

# Hot-reload dev loop against your Zotero (auto-restarts Zotero on change).
# Configure paths in .env (copy .env.example).
npm start

# One-off build → .scaffold/build/zotero-flow.xpi (also typechecks).
npm run build

# Lint & format.
npm run lint:check   # CI runs this
npm run lint:fix
```

## Testing

`npm test` launches a real Zotero with a throwaway profile, installs the
plugin, and runs the Mocha suite from `test/` inside it. On CI it runs
headless; locally it opens a visible window. Locally `npm test` stays in
watch mode and re-runs on change — for a one-shot run that exits with the
suite's result (what CI does), use `npm run test:ci`.

The suite itself is typechecked by `npm run typecheck:tests`. The scaffold
transpiles `test/` without checking it, so the suite carries a ratcheted
baseline of pre-existing type errors in `test/.typecheck-baseline`: the
count may never grow, and when you fix some, lower the baseline in the
same PR so the gain is locked in.

Several suites open real attachments in Zotero's reader (a generated PDF,
a snapshot and a generated EPUB). They skip — as *pending*, not failures —
on a Zotero without the reader APIs; `test/startup.test.ts` asserts those
APIs exist, so a CI leg where the reader never comes up fails loudly
instead of passing vacuously.

- Add or extend tests in `test/*.test.ts` for every unit of pure logic you
  touch (timer math, streak aggregation, CSV serialization…).
- The preference data model has a dedicated suite (`test/prefs-model.test.ts`)
  that fails when `addon/prefs.js` and the test's literal mirror of it drift
  apart — when you add or change a pref, update `addon/prefs.js`, the mirror in
  the test and [docs/ARCHITECTURE.md §4](docs/ARCHITECTURE.md) together.
- Manual QA: each issue lists its acceptance criteria; verify them on Zotero 7
  and the latest stable before requesting review.

## Ground rules

1. **Zotero-native.** Items, collections and tags are the data model. No
   parallel task database, no duplicate storage of what Zotero already knows.
2. **Zero network.** The plugin makes no network calls, ever (FR-16). CI
   enforces this by grepping the plugin's sources for the network APIs —
   review is the second line of defense, and a network call in a PR is a
   hard no.
3. **All UI strings through Fluent.** User-visible text lives in
   `addon/locale/en-US/*.ftl`, never hardcoded. The build prefixes and wires
   everything; `typings/i10n.d.ts` is generated, so rebuild after editing
   `.ftl` files.
4. **Public APIs only** where one exists (`Zotero.PreferencePanes`,
   `Zotero.Reader.registerEventListener`, …). Anything internal must be
   wrapped behind a single adapter module so a future Zotero breakage is a
   one-file fix ([ARCHITECTURE §5](docs/ARCHITECTURE.md)).
5. **Calm UI.** Follow the design tokens and motion rules in
   [docs/UI-UX-DESIGN.md](docs/UI-UX-DESIGN.md); nothing bounces, one accent.
6. **TypeScript strict** — `npm run build` runs `tsc --noEmit` and CI blocks
   on it.

## Pull requests

- One issue per PR, reference it in the description (`Closes #12`).
- Conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`) — the
  changelog of each release is generated from them.
- CI must be green: lint, typecheck, build, the privacy guard and the
  smoke matrix (Zotero 7 + latest stable) all run on every PR.
- Keep PRs scoped; big changes are easier to review as a sequence.

## Releasing

Maintainers: publishing is automated end-to-end (see
[.github/workflows/release.yml](.github/workflows/release.yml)).

```bash
npm run release        # interactive: bump version, commit, tag, push
```

Pushing the `v*` tag triggers CI to build the XPI, create the GitHub Release
with a conventional-commit changelog and a SHA-256 checksum, and publish
`update.json` / `update-beta.json` to the `gh-pages` branch that Zotero's
update feed reads. No manual artifact handling.

## License

By contributing you agree that your contributions are licensed under the
[MIT license](LICENSE) that covers the project.

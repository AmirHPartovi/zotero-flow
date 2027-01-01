# UI/UX design — "Calm Focus" design language

The design goal, in one sentence: **make a researcher want to start a session.** Flow's magic is restraint — a black canvas, one accent, huge calm numerals, dots that quietly fill as you work. We keep that restraint and translate it to Zotero's surfaces.

All specs below are binding for implementation; tokens are CSS custom properties. Wireframes: [timer popover](assets/wireframe-timer-popover.svg) · [reader pill](assets/wireframe-reader-pill.svg) · [statistics](assets/wireframe-stats.svg) · [to-do window](assets/wireframe-todo.svg).

## 1. Foundations

### 1.1 Color

| Token | Dark (default) | Light | Use |
|---|---|---|---|
| `--flow-bg` | `#0F1115` | `#FAFAF8` | popover / panel background |
| `--flow-surface` | `#171A21` | `#FFFFFF` | cards, pill body |
| `--flow-surface-2` | `#1F232C` | `#F2F2EF` | inputs, hover, table rows |
| `--flow-border` | `#262B36` | `#E4E4E0` | hairlines, ring track |
| `--flow-text` | `#F4F6FA` | `#1A1D24` | primary text |
| `--flow-text-2` | `#C7CEDB` | `#4A5160` | secondary text |
| `--flow-text-3` | `#8A93A5` | `#8A93A5` | captions, annotations |
| `--flow-accent` | `#FF5A36` | `#E8481F` | **focus** — ember coral (the one accent) |
| `--flow-break` | `#2FB8A8` | `#1E9488` | short break — teal |
| `--flow-break-long` | `#7C6BFF` | `#6A5AE0` | long break — violet |
| `--flow-danger` | `#FF4747` | `#D93838` | broken sessions, destructive |

Rules: **one accent per state.** During a focus interval the only saturated color on screen is the coral ring; during breaks the UI switches its accent to teal (short) or violet (long). Session-tag colors live only in charts and tag chips.

### 1.2 Typography

- Stack: `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` (Zotero is Firefox-based; system fonts match host OS)
- Countdown: **40 px / 600 / tabular-nums** (`font-variant-numeric: tabular-nums` — digits never shift width)
- Titles 15/600 · body 13/400 · captions 11/500, uppercase, +0.5 px letter-spacing
- HUD countdown: 28 px (compact)

### 1.3 Space, radius, elevation, motion

- 4 px spacing grid; popover padding 20; card padding 16; chip inset 6
- Radii: cards 8 · popover 12 · pills/inputs `999`
- Elevation (dark): `0 8px 24px rgba(0,0,0,.4)` for popover/pill; none for inline elements
- Motion: **160 ms** `cubic-bezier(.2,.8,.2,1)` for hover/press; ring progress animates 300 ms; nothing bounces, nothing slides more than 8 px
- `prefers-reduced-motion` + plugin pref → all durations 0 ms; the ring still communicates progress statically

## 2. Components

### 2.1 Toolbar chip

76 × 28 pill in the main toolbar, right side.

| State | Contents | Accent |
|---|---|---|
| Idle | coral dot + "Flow" | `--flow-accent` |
| Focusing | live `mm:ss` + micro progress arc (fills clockwise) | coral |
| Paused | `mm:ss` + arc, 50 % opacity, "paused" tooltip | coral |
| Short/long break | live `mm:ss` | teal / violet |
| Commitment lock | small lock glyph appended | inherits |

Click → popover. The chip never exceeds 92 px (hours shown as `1:04:33` → truncates to `1:04`). The lock glyph is an indicator only (#71): it follows the *engaged lock* — a focus interval locked at its start keeps the glyph until it ends, even if commitment mode is switched off meanwhile — and the switch itself lives on the popover header (§2.2 item 1).

### 2.2 Timer popover

Anchored to the chip, 340 px wide, ~460 px tall (see wireframe). Anatomy top→bottom:

1. Header: the **commitment toggle** (#71 — a 24 px ghost button beside the title: closed lock while commitment mode is on, open lock while it is off; `aria-pressed` mirrors the `commitmentMode` pref, the label and tooltip name the state in words so it is never conveyed by the icon alone; it takes the accent only while a lock is engaged) + interval label ("FOCUS SESSION") + history (session log) + gear (preferences) + close. One lock on the popover, not two; the Behavior pane's checkbox and this toggle are two views of the same pref
2. **Task row**: 32 px input, auto-filled with the active item title ("A Survey on Flip Distance"), caret opens item picker; free-text allowed. Beneath it, the session's **tag chips** (FR-9): a color dot + name per tag, an add-tag editor whose suggestions surface the linked item's own tags first, then every palette tag, then recently used ones. A suggestion adopts on the **press** itself (the item picker's rule — a press can move focus off the input, and the adoption must never wait for a click that the blur might swallow); `↓`/`↑` walk into the list, `Enter` on a row adopts, and the editor stays open while focus is inside it. The list ends with "Manage tags…" — the door into §2.8
3. **Progress ring**: 120 px, 8 px stroke; track `--flow-border`; arc in the state accent; countdown centered (40 px tabular); label under the time ("focus · 3 of 4"). **Beneath the ring** (#73): today's tally — one centered, calm line with the day's completed focus sessions in the state accent (16 px / 700 tabular), a small uppercase "today" caption and the day's focus time in the dashboard's format (`45m`, `1h 20m`), separated by a quiet middot. The count is the line's only accent-carrying piece — the eye lands on it and nowhere else
4. **Session dots**: cycle-length dots, 8 px, 18 px apart; completed = filled accent; current = pulsing outline; future = border only
5. Controls: skip (18 px) · **pause/play (48 px, filled accent, white glyph)** · stop (18 px, hidden during commitment — replaced by the dimmed "End session early" hold button, which lights up on hover/focus and completes only a 3-second press-and-hold). The lock is engaged **per focus interval** (#71): switching commitment mode off mid-interval shows the open lock on the header but leaves the engaged lock in place until the interval ends — the hold stays the only early exit, exactly as if the pref had stayed on; switching it on during an unlocked focus interval locks that interval at once; on a break or while idle the pref simply applies from the next focus interval
6. Footer: streak ("12-day streak") + daily-goal bar (e.g., 6/8, 4 px bar) + statistics link — the streak label and goal bar landed (#11, refreshed on open and interval ends; the statistics link is P4). Beneath the goal line, the **reading modes** (FR-11 / FR-14): two chips side by side — "Reading autopilot" and "Zen mode" — each `aria-pressed` with its state, so with the soundscape strip right below them the three "deep reading" toggles sit together
7. Soundscape strip: 4 mini-toggle icons (rain, café, fire, noise), then a hairline and a wider step before the **metronome** and **mute-all** toggles (#69) + mixer chevron — the hairline parts the mix from the engine pair, so the icons' different jobs read at a glance. The metronome wears the palette's green while its pref is on, and a soft green tint while it really ticks (a running focus interval); mute-all swaps its glyph to the struck-through speaker and dims every other strip toggle, so silence is legible without sound

Keyboard: `Space` pause/resume · `→` skip (inert while the commitment lock is on — item 5) · `Esc` close. The popover root takes focus on open, so both keys work at once, and they keep working after a click on any control (#51): `→` skips from every focus that is not a text field, while a focused control keeps its own `Space` — the button it sits on activates, once — and text entry is never intercepted. Focus trap inside the popover: `Tab` and `Shift+Tab` wrap at both ends and from the root itself, onto visible controls only.

### 2.3 Reader scroll pill

**Presence (#67):** the edge tab below sits in every open reader, with or without a Flow session — mounted collapsed when a reader opens or is selected, moved to the newly selected reader, removed when the reader closes or a non-reader tab is selected. It is the unobtrusive default: a dot and a chevron-up at the bottom-center edge; one press raises the island, play scrolls. The pane's "Show the auto-scroll tab in every reader" (default on) switches presence off; a reader with nothing to scroll shows no tab.

**The island**: a 40 px pill floating bottom-center of the reader, inside a dock clipped to the reader's on-screen rect. Drag-to-reposition vertically, auto-fades to 60 % after 3 s idle, full opacity on hover. Contents, left → right (see wireframe): play/pause round button (26 px, filled accent) · a − / + stepper around the live "16 px/s" readout (a press steps ±1 px/s, a held press repeats; the step past either end of the 1–200 range is disabled) · the speed slider (1–200 px/s — a 3 px track with the accent fill and a 12 px dot; the wheel adjusts ±1) · the preset chips 4 / 16 / 64 (Slow / Steady / Brisk, the configured `scrollPresets`; the chip matching the speed is lit) · the direction flip · **collapse** (chevron-down) · close.

A status line floats beneath the island: "Paused — Ctrl+Alt+S to resume", "Paused with the focus timer — … to resume" (FR-11's tie), "Reached the end — scroll up to restart", "Autopilot · following the timer" (FR-11 on), or "Auto-scroll not available here".

**The edge (collapsed):** the collapse button sinks the island behind the reader's bottom edge (a 220 ms slide, instant under reduced motion) and leaves a small tab at the bottom-center edge — the island's rim, a dot (filled while scrolling, hollow when paused) and a chevron-up. One press on the tab raises the island; the scroll itself is untouched by either. The choice is remembered (`scrollPillCollapsed`). A reader with nothing to scroll never collapses — its notice must be read. A pane narrower than the island sheds the slider first, then the chips; the stepper always stays.

### 2.4 Soundscape mixer

Popover tab from the soundscape strip. Grid of sound cards (40 px icon tile + name + volume slider), two per row at exactly the popover's width — the columns may shrink past a slider's intrinsic width, so the page never scrolls sideways; playing sounds show a 3-bar equalizer animation (static in reduced motion). Master volume pinned at the bottom; "Save mix for focus/break" chips.

### 2.5 Session log view

The popover's third page, opened by the history glyph in the timer header (§2.2 item 1). Anatomy top→bottom:

1. Header: back chevron + "SESSION LOG" + close
2. Month navigator: ‹ / › ghost arrows around the month label ("December 2026"); › disabled on the current month
3. Day groups, newest first — caption ("TODAY", "YESTERDAY", "DEC 25") with the right-aligned focus summary ("55 min focus · 2 sessions"); breaks are listed but never counted
4. Session rows: type dot (coral focus / teal short / violet long; hollow when the interval ended early) + task note + time range (`14:05–14:30`) + minutes; a broken session carries the danger border (§1.1) — honest, never deleted. Each row is one button — one tab stop, `aria-expanded` naming its detail — with its title as plain text and nothing interactive nested in it (#51); the way into a linked item is the detail's own "Open in library" button, and a broken session's outcome reads as a label beside its glyph, never the glyph alone
5. A row expands inline: meta (interval, planned, "4.2 min interrupted", outcome) + Open in library (a linked session) + Edit / Delete — delete is two-step ("Delete for good?")
6. Edit form: task, tags (comma-separated), start (date + time), duration — Save rewrites the month atomically; an invalid edit keeps the form open; Cancel collapses
7. Footer "＋ Add session" dashed pill → the same form, defaulting to now / 25 min — sessions completed away from Zotero, counted toward the day's totals like any logged focus

Empty month: one calm line — "No sessions logged this month." Keyboard: the §2.2 semantics apply per page — `Space`/`→` drive the timer only on the timer page; the focus trap scopes to the visible page.

### 2.6 Statistics view

Per wireframe: header + range segmented control (Today/Week/Month/All) → KPI row (3 cards) → tag-colored bar chart → heatmap → per-collection table → per-item table → export row (CSV primary, JSON backup secondary). Empty state: a single calm line — "No sessions yet. Your first focus is one click away."

Implementation notes (#20): the dashboard is a window-level overlay (~760 px, `addon/content/stats.css`, composing the §1 tokens), opened from the popover header's chart button and Tools ▸ "Zotero Flow Statistics". The ranges are trailing day-windows on the FR-6 day boundary (Today, the last 7, the last 30, everything); the chart shows the day's hours for Today, day bars for Week / Month and month bars for All, with the trend badge comparing the equally long previous period. A session with several tags splits its minutes evenly between them (untagged sessions take the neutral segment), so every bar adds up to the log's honest total. Every named tag has its color (#68): the chart resolves through the same `colorForTag` as the popover's chips and the log's dots — the palette entry, else the automatic color — so a recolor shows on the next sync and a tag outside the default palette is never gray; a range with no tagged session shows one calm line ("No tagged sessions in this range.") where the legend would be. Below the chart (#21): the 12-week heatmap (GitHub-style, Monday-first, a cell lit by quarters of the daily goal, tooltips with date · focus time · sessions) and the two tables — name + spark bar, focus time, sessions, share — showing the top 10 with "Show all"; a "Not linked" remainder keeps the shares honest, and an item row opens its item. The export row (#22) closes the dialog under a hairline: "Export CSV" (accent pill, exports the range shown, inert under an empty range) and "Back up" (outlined, the whole log + settings as JSON); the result lands as a toast.

### 2.7 Preference pane

Sections: **Timer** (durations, cycle, auto-start) · **Sounds** (chimes, metronome, soundscapes, master) · **Auto-scroll** (default speed, presets, the always-there tab checkbox — #67, autopilot toggle) · **Behavior** (commitment default, daily goal — mode, minutes/sessions, day start — notifications, window-title countdown) · **Session tags** (the hint and one "Manage tags…" button — the door into §2.8's page) · **Data** (folder link, export/import). Standard Zotero pane styling; our tokens only for the accent.

Implementation notes (Session tags): tags are global and have their own page (§2.8), so the pane keeps no second list — the hint says where tags are managed and the button opens the page in this window's popover. Every tag has a color: the one picked on its swatch, or an automatic one assigned the moment a new tag is typed anywhere (the popover's editor, the log's edit form).

Implementation notes (#22, the Data section): a calm hint line, the data folder's path in monospace beside "Open data folder", then "Export all sessions (CSV)…", "Back up…" and "Restore backup…" as standard Zotero buttons. File choices go through the system dialogs; a restore asks one native question — OK merges, ticking "Replace my log and settings instead of merging" replaces, Cancel leaves everything — and every outcome is a notice in the pane's window.

### 2.8 Tag manager page

The popover's fourth page (FR-9), opened by the tag editor's "Manage tags…" row and by the pane's "Manage tags…" button. It is the **one global tag list**: every tag the plugin knows — the palette's and the log's alike — because a tag becomes global the moment the plugin uses it (typed, adopted from a suggestion, or worn by a logged session). Anatomy top→bottom:

1. Header: back chevron + "SESSION TAGS" + close (the §2.5 header)
2. One calm line: every tag, everywhere — recolor, rename or remove it here
3. A row per tag, name-sorted: the native color swatch (recolors at once; a tag the palette did not name joins it with the picked color) · the name · a quiet usage caption ("12 sessions", or "Not used yet" — omitted when no log is read) · Rename · Delete. Rename turns the name into an inline field (Enter commits, Escape cancels); renaming onto another tag's name is refused, a case-only rename is the same tag, and the color travels with the name. Delete and a rename that touches the log ask the two native questions of #65 ("…on its N logged sessions too?"). OK carries the change into the log; Cancel keeps a delete whole — a tag the sessions still wear is global and would be back on the list at once — and limits a rename to the palette entry, the old name staying listed for the sessions that wear it. A delete never deletes a session
4. Footer under a hairline: a "New tag name…" field and an accent "Add tag" pill (Enter adds) — a new tag gets its automatic color

Every write goes through the palette (`tagColors`), so the chips, the log view and an open dashboard follow at once; a rename also reaches the current session's chips. Results land as the popover's calm toast. Empty state: "No tags yet. Add one below, or type one in the timer."

### 2.9 To-Do window

**Presence:** a To-Do glyph (the `check` icon) in the popover header, beside history and statistics, opens a window overlay on the dashboard's shell (§2.6) — the dimmed backdrop, a centered dialog about the dashboard's width (a little wider, so the board breathes), Escape / backdrop close, focus returned to the chip on close. Two pages share one window; the back chevron returns from a deck to the decks page. [Wireframe](assets/wireframe-todo.svg)

**Page 1 — Decks.** A header with the title, the `⋯` menu (*Import decks (CSV)…*, *Export all decks (CSV)…* — inert while there is nothing to export) and close. Below it a grid of **deck tiles**: the name over a quiet "12 cards · 3 columns" line; a tile opens its deck; the tile's own `⋯` offers *Rename…* and *Delete…*. "＋ New deck" is a dashed tile that turns into an inline name field (Enter saves, Escape cancels, the save disabled while the name is blank). Deleting asks once — "Delete deck for good? Its N cards go with it." First run: one calm line — "No decks yet. Your first deck is one click away."

**Page 2 — Deck.** The header carries the back chevron, the deck's name and the deck's `⋯` menu (*Rename deck…*, *Import cards (CSV)…*, *Export deck (CSV)…*, *Archived cards (N)*, *Delete deck…*). Below it the **columns row**, scrolling sideways when the deck outgrows the window, closed by a dashed "＋ Add column" tile. A **column** is a card list on `--flow-surface-2`: its name, a quiet count, its `⋯` menu (*Rename…*, *Move left*, *Move right*, *Delete…* — deleting archives its cards and the confirmation names the count), the stack of compact cards and a "＋ Add card" row. A new deck starts with three columns — To do · Doing · Done.

**The compact card:** its title (one line, ellipsis) and its tag chip — the session chips' dot + name (§2.2); nothing else is printed on the board. The description and the deadline open in the **detail form** — one dialog for add and edit: title (required), tags (the chips editor with the palette's suggestions), the column (changing it moves the card), due date + time (native inputs), description; *Save* is disabled while the title is blank, an impossible date keeps the form open with one calm line, and *Archive* and the two-step *Delete for good?* live here too. Escape closes the form alone.

**The archived list** (the deck's `⋯` menu): each card with the column it came from, *Restore* (to the bottom of that column, or the deck's first) and the two-step delete.

**Drag and drop.** A press moves nothing until it travels 4 px; past that a ghost follows the pointer with the one shadow the board allows, the original dims, and a 2 px accent line marks the slot the drop would take — between cards for a card (the target column lifts to `--flow-surface`), between columns for a column dragged by its header (never by its buttons). Escape cancels and leaves everything where it was; a release outside every column changes nothing. The keyboard equivalents are the form's column picker and *Move left / Move right*.

**The `⋯` menu:** a small `role="menu"` popup under its button — arrow keys walk it, Escape closes it and returns focus, a click outside closes it, Tab leaves for the next control. Nothing about importing or exporting sits on a page itself.

**Deletion is honest.** *Archive* keeps; *Delete* asks — a dialog for a deck or a column, the two-step button for a card. A deleted deck or card is gone; the JSON backup (§2.7) is the safety net.

## 3. Micro-interactions

- Interval end: ring completes → popover (if open) cross-fades the accent color; chime plays; toast slides in (8 px) "Nice work. Take 5." with *Start now* / *+5 min*
- Goal met: the daily-goal bar fills and the streak counter ticks up with a 300 ms count-up
- Broken session (commitment exit): the 3-second hold completes → quiet, no red flash — a subdued "Session ended early · 14 min logged" toast; the hold's danger-tinted pressure sweep is decoration only (frozen under reduced motion — the timer alone decides), and the hold is cancellable by any early release
- Autopilot toggle: pill status line fades in; break start gently glides the page to a stop (200 ms ease-out)
- Zen mode: the chrome rows fade to 20 % over 220 ms and the HUD raises 8 px into place; leaving fades them back over the same 220 ms — reduced motion makes every step instant

## 4. RTL (fa-IR)

Mirrored: popover paddings, task row icon side, stats tables, pill element order, goal bar fill direction, the HUD's corner (top-left in RTL). Not mirrored: numerals, ring rotation (stays clockwise), keyboard arrow semantics.

## 5. Accessibility checklist

- [ ] All interactive elements reachable by `Tab` with a visible 2 px accent focus ring (40 % opacity)
- [ ] ARIA roles on chip (button), popover (dialog), pill (toolbar), the focus HUD (a labelled group whose ring and × carry their own labels) with live-region countdown announcements at 5-min marks (polite)
- [ ] Color contrast ≥ 4.5:1 for text in both themes and in high-contrast variant
- [ ] Meaning never encoded by color alone (tag names always visible next to chart colors; dots have tooltips)
- [ ] Reduced-motion honored; text scale to 200 % without clipping (popover max-height with internal scroll)
- [ ] Full keyboard flow: start session → control → close stats, without touching the mouse

## 6. Zen mode & the focus HUD

**Zen mode** (FR-14 / #23) is Flow's distraction-free timer, reader edition. It is entered from the popover's "Zen mode" chip or the `Ctrl/⌘+Alt+Z` shortcut (recordable in the pane), and it needs a reader — without one the toggle says so in a calm toast. One attribute on the window's document element carries the state; Zotero's chrome rows — the menubar/titlebar, the tab strip with its toolbar, the context pane — dim to 20 % in place (a 220 ms fade, instant under reduced motion). Nothing reflows: the page stays exactly where it was. The dimmed rows keep their pointer events, hover brings a row back to full opacity (the peek), and a press on it leaves zen. The reader keeps its own toolbar and sidebar — zoom, select and annotate mid-zen — and so do the auto-scroll island and the popover.

**The HUD** floats at the top corner of the reading area (16 px in), below the reader's own toolbar and beside its sidebar, never over either: a frosted card (`--flow-bg` at 88 %, a 12 px backdrop blur, radius 16) holding, on one line, the **mini ring** (36 px, 4 px stroke, the state accent — and the one control: start / pause / resume, its glyph and label following the engine), the **28 px countdown** (§1.2's compact size, tabular) and a quiet **×** (zen's own exit); beneath them a centered caption row names the phase in words ("FOCUS", "SHORT BREAK", "READY TO FOCUS" while idle — and "· PAUSED" while paused) beside the cycle dots at 6 px. Paused, the ring and the time recede to half opacity like the chip (§2.1). The card raises 8 px into place (220 ms; none under reduced motion) and never fades with idleness — a timer is steady. While the popover is open it is the timer surface and the HUD waits beneath it. In RTL the corner mirrors to the top-left.

**Leaving** is always one gesture away — never a trap (FR-5's principle): `Esc` (unless the reader or the popover consumed it — closing a find bar is the reader's own Escape), the shortcut, the HUD's ×, a press on the dimmed chrome, or leaving the reader tab; selecting another reader keeps zen and moves the HUD.

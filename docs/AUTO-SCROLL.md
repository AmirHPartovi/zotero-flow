# Auto-scroll specification

Auto-scroll is the plugin's flagship capability **beyond Flow parity**: continuous, speed-adjustable scrolling inside all of Zotero's built-in readers (PDF, EPUB, snapshot). Today Zotero has no auto-scroll at all — a long-standing community request ([Zotero forums](https://forums.zotero.org/discussion/110301/the-automatic-scroll-reading-button-of-the-mouse-is-not-available-in-zetero-can-it-be-improved)).

## 1. Goals

- **Hands-free reading** at a personally calibrated pace (deep reading, note-taking while reading, accessibility for RSI/motor impairments)
- **Never fight the user**: any manual input instantly pauses scrolling; resume is one key
- **Work everywhere**: same UX across the PDF, EPUB and snapshot readers
- **Optional autopilot**: follow the pomodoro cycle (scroll during focus, pause during breaks)

Non-goals for v1: horizontal scrolling (scanned spreads), column-aware jumps, page-flip mode, syncing scroll position across devices.

## 2. UX specification

### 2.1 Activation & control

- **The tab is always there (#67).** Every open reader — PDF, EPUB in Scrolled view, snapshot — shows the auto-scroll **edge tab** at its bottom-center edge, with or without a Flow session: mounted collapsed when the reader opens or is selected (or when the window opens on a reader), moved to the newly selected reader, taken away when the reader closes or a non-reader tab is selected. No run starts and nothing scrolls until play; the idle tab runs no timer (§8). The pane's "Show the auto-scroll tab in every reader" (`scrollPillAutoShow`, default on) decides presence only; with it off, nothing appears until activated. A reader with nothing to scroll (a paginated EPUB, a one-page snapshot) shows no tab; one still loading shows it the moment its document can scroll
- Toggle: keyboard shortcut (default `Ctrl/Cmd+Alt+S`, user-configurable) and a small button injected into the reader toolbar (via the public `renderToolbar` reader event). With the tab present, the shortcut and the button play from it (and toggle after that); the shortcut still opens the island the way the user last left it when the tab is switched off
- The **control island** (see [UI spec §2.3](UI-UX-DESIGN.md#23-reader-scroll-pill)) floats bottom-center: play/pause · a − / + stepper around the live px/s readout (±1 px/s a press, hold to repeat) · slider (1–200 px/s) · presets **4 / 16 / 64** ("Slow / Steady / Brisk") · direction flip (down/up) · collapse (the island sinks behind the reader's bottom edge, leaving an edge tab — one press raises it; remembered) · close
- Keyboard while active: `Ctrl/Cmd+Alt+S` toggle · `Alt+↑/↓` speed ±5 · `Alt+←/→` direction
- Speed persists per reader type (PDF/EPUB/snapshot remember their last speed); slider supports wheel for ±1 fine tuning
- Direction: down (default) or up; the flip button and `Alt+↑` reverse instantly without stopping

### 2.2 Smart pause & resume

Scrolling pauses (never the timer) when the user:

- scrolls manually (wheel, touchpad, touch, keyboard scroll keys)
- selects text or drags a selection
- enters annotation mode (creating a highlight/note)
- drags the sidebar or resizes the reader pane

The pill switches to its paused state with a subtle "Paused — `Ctrl/Cmd+Alt+S` to resume" hint (the configured toggle shortcut, §2.1); a run paused because the focus interval ended reads "Paused with the focus timer — … to resume" (§2.4). Resume: shortcut, pill button, or double-click anywhere on the pill. A 400 ms grace window after every start — fresh or resumed — ignores the initiating event so the scroll doesn't immediately re-pause; on a fresh start it also keeps a reader's own late layout settle (the snapshot view runs one right after open) from pausing the run it just began.

### 2.3 End of document & limits

- At the bottom (or top, when reversed): stop, restore pill to idle, gentle toast "Reached the end — 42 pages in 38 min"
- Optional pref "loop back to top" (default off)
- Speed is defined in **viewport CSS pixels per second**, so visual pace stays constant when the user zooms in/out mid-scroll

### 2.4 Reading autopilot (FR-11)

- **Auto-scroll stands on its own.** With no focus interval running, a run starts and stops on the user's command alone — the timer is never consulted
- **A run ends with the timer (always on).** When a running focus interval stops — it completes into a break, is reset, or is paused — every live run pauses with it, and the pill says "Paused with the focus timer — `Ctrl/Cmd+Alt+S` to resume"; one key restarts it
- **Reading autopilot (the pref, default off).** With it on, a running focus interval also *starts* (or resumes) scrolling the active reader of every window, and each new focus interval resumes it again — the reader visibly "breathes" with the pomodoro cycle
- **The follow also rides the tab events (#72).** Selecting a reader tab — or a tab finishing loading (`Zotero.Notifier`'s `select` / `load`) — re-syncs the autopilot, so the newly active reader starts scrolling during a running focus interval instead of waiting for the next engine event; the tab left behind stays paused (no cross-tab scrolling), and a window that registers after the autopilot's startup sync follows at once
- **A loading document is retried, not written off (#72).** A pill that mounts "not available" because the document has no scroll container yet (pdf.js still rendering, a snapshot settling) retries container detection for a bounded 4 s and completes the command that opened it the moment the container appears; after the budget the pill idles without polling (§8)
- **The toggle never does nothing silently (#72).** Turning autopilot on while the timer is idle, paused or on a break shows the calm toast "Autopilot starts with your next focus session"; a running focus interval with a library tab selected shows "Open a document to auto-scroll"; a document already at its end says "Reached the end — scroll up to restart" on the pill's status line. The toasts obey the Notifications preference's toast switch; the popover's toggle and the pane's checkbox are the same pref (`aria-pressed` never diverges)
- Either way, starting or stopping scrolling never interrupts a running focus session's timing

## 3. Engine specification

### 3.1 Reader acquisition & lifecycle

- Active reader: `Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)` (pattern used by zotero-plugin-toolkit)
- A `ScrollController` instance is created per reader tab (keyed by tab ID); a tab switch pauses the run and moves the auto-scroll tab to the newly selected reader (#67 — the previous reader's pill unmounts; the shortcut or play re-attaches and resumes the paused controller — no cross-tab scrolling, zero timers while the reader is hidden); reader close and window close dispose the controller and its listeners. The idle tab is positioned on mount and re-positioned on the window's `resize` and on tab events — never polled
- The reader nests the actual view in an iframe under `#primary-view` (pdf.js's `viewer.html`, the EPUB, the snapshot): detection runs inside that nested document
- Tab lifecycle detection: the pill manager's 250 ms sync while a pill is mounted (it repositions the pill, pauses + unmounts on tab switch, unmounts on reader close; zero timers while idle) plus the service's sweep of detached containers on every call

### 3.2 Scroll container detection (per reader type)

Feature-detected, ordered selector candidates inside the reader iframe document:

| Reader | Candidates (in order) |
|---|---|
| PDF (PDF.js) | `#viewerContainer`, then the closest scrollable ancestor of `.pdfViewer` |
| EPUB | Flow-dependent (#18, option a). **Paginated** (the reader's default — columns behind `overflow: hidden`): no candidate scrolls, and the pill names the fix — "Paginated view — View ▸ Scrolled to auto-scroll" — then completes the command by itself once the reader switches (the mounted pill's sync re-detects). **Scrolled**: the content document's root scroller (`scrollingElement`) — the same range-is-the-proof fallback as the snapshot row. The flow is read from `Reader.flowMode` (`"paginated"` / `"scrolled"`), falling back to the synchronous `flow-mode-paginated` / `flow-mode-scrolled` class on the content body while the reader's debounced view stats are still settling (`epubFlowModeOf`) |
| Snapshot | `body`/`html` of the snapshot view document; in practice the root scroller (`scrollingElement`) — its computed `overflow-y` reads "visible", so the predicate never names it and the document's scroll range is the proof |

"Scrollable" = computed `overflow-y` in {auto, scroll, overlay} and `scrollHeight > clientHeight`. If no container is found: pill shows "Auto-scroll not available here" and nothing else happens (graceful degradation; logged to debug console).

### 3.3 Scroll loop

- `requestAnimationFrame` **inside the reader iframe window** (its own rAF pauses when the tab is hidden — free performance guard)
- Each frame: `px += speed * dt` accumulates fractional pixels; apply `container.scrollTo({ top: Math.round(px), behavior: "instant" })` once per frame — constant visual speed, no animation fighting (do **not** use `smooth`, it queues against rAF)
- `dt` clamped to ≤ 100 ms (tab throttling safe)
- End detection: `top + clientHeight >= scrollHeight - 2` (or `<= 2` reversed)
- All listeners (wheel, pointerdown, keydown, selectionchange) attached passively with `{ passive: true }` where possible; disposal removes every listener

### 3.4 Edge cases

| Case | Behavior |
|---|---|
| Zoom change mid-scroll | Speed is viewport-px based — nothing to adjust; verify no jump in scroll anchor (test: 100 % → 200 % → 100 %) |
| Split view / two reader panes | Controllers per pane; pill controls the pane under the pointer |
| Multiple main windows | Controllers keyed per window + tab |
| Rapid tab switching | The run pauses and the pill unmounts on switch; no cross-tab scrolling; the shortcut re-attaches on return and resumes the paused controller — and with autopilot on during a running focus interval the newly selected reader follows at once (#72) |
| Reader still loading when the command lands | The pill mounts "not available" and retries the container for 4 s (#72); the run starts by itself when the document is ready |
| Reader opened with no session | The collapsed auto-scroll tab sits at its bottom-center edge (#67); nothing runs until play |
| Reader reload (item reopen) | Controller re-detects container; speed pref persists |
| Annotation creation | Smart-pause triggers on annotation mode; scrolling resumes only manually |
| Performance budget | ≤ 0.1 ms median frame cost; zero CPU when idle/paused; no leaked rAF loops (assert in tests) |

## 4. Test checklist (manual, per release)

The automated half runs on every push: `test/scroller-live.test.ts` opens a real PDF in Zotero's reader inside the CI smoke matrix (Zotero 7 + latest stable) and asserts detection, real scrolling, the end-of-document stop, the toolbar button, the pill's anchor, the wheel pause and the quiet stop on tab close; `test/scroller-live-snapshot.test.ts` does the same on a real snapshot, and `test/scroller-live-epub.test.ts` opens a real EPUB (a minimal package written by the suite): the default paginated flow has nothing to scroll and the pill names the fix; View ▸ Scrolled (through the reader's own `flowMode` setter) makes the viewport the scroller, the pill recovers on its own and the engine scrolls it. `test/scroller-epub.test.ts` pins both flow shapes on scratch documents, the synchronous flow signal and the manager's recovery. The items below need a person at the screen.

- [ ] 40-page PDF at 20/45/80 px/s — smooth, no stutter at zoom 100/150/200 %
- [ ] EPUB novel chapter end-to-end in Scrolled view (a real-world book with fonts and nested CSS; the automated pass uses a generated chapter)
- [ ] Snapshot (HTML) page with long article
- [ ] Manual wheel mid-scroll pauses instantly; `Ctrl/Cmd+Alt+S` resumes
- [ ] Selection + highlight creation while paused; no jump after resume
- [ ] Autopilot across a focus→break→focus boundary within ±1 s
- [ ] Split view: pill controls hovered pane only
- [ ] Close reader/tab/window mid-scroll → no errors, no zombie scrolling
- [ ] `prefers-reduced-motion`: no easing side-effects, instant stop on pause

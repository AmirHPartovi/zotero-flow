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

- Toggle: keyboard shortcut (default `Ctrl/Cmd+Alt+S`, user-configurable) and a small button injected into the reader toolbar (via the public `renderToolbar` reader event)
- The **control pill** (see [UI spec §2.3](UI-UX-DESIGN.md#23-reader-scroll-pill)) floats bottom-center: play/pause · slider (1–200 px/s) · live px/s readout · presets **20 / 45 / 80** ("Slow / Steady / Brisk") · direction flip (down/up) · close
- Keyboard while active: `Ctrl/Cmd+Alt+S` toggle · `Alt+↑/↓` speed ±5 · `Alt+←/→` direction
- Speed persists per reader type (PDF/EPUB/snapshot remember their last speed); slider supports wheel for ±1 fine tuning
- Direction: down (default) or up; the flip button and `Alt+↑` reverse instantly without stopping

### 2.2 Smart pause & resume

Scrolling pauses (never the timer) when the user:

- scrolls manually (wheel, touchpad, touch, keyboard scroll keys)
- selects text or drags a selection
- enters annotation mode (creating a highlight/note)
- drags the sidebar or resizes the reader pane

The pill switches to its paused state with a subtle "Paused — `Alt+S` to resume" hint. Resume: shortcut, pill button, or double-click anywhere on the pill. A 400 ms grace window after resume ignores the initiating event so the scroll doesn't immediately re-pause.

### 2.3 End of document & limits

- At the bottom (or top, when reversed): stop, restore pill to idle, gentle toast "Reached the end — 42 pages in 38 min"
- Optional pref "loop back to top" (default off)
- Speed is defined in **viewport CSS pixels per second**, so visual pace stays constant when the user zooms in/out mid-scroll

### 2.4 Reading autopilot (FR-11)

- With autopilot ON: scrolling runs only during focus intervals, pauses during breaks, resumes with the next focus interval — the reader visibly "breathes" with the pomodoro cycle
- Start/stop of autopilot never interrupts a running focus session's timing

## 3. Engine specification

### 3.1 Reader acquisition & lifecycle

- Active reader: `Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)` (pattern used by zotero-plugin-toolkit)
- A `ScrollController` instance is created per reader tab (keyed by tab ID); tab switches, reader close, and window close all dispose the controller and its listeners
- Tab lifecycle detection: observe tab select/close (Zotero tabs API with a polling fallback at 250 ms — decision to be validated in the P3 spike; must not leak timers). *Status (2026-12-29): not implemented — #15/#16 shipped on the controller's attached-container guard; the mounted pill's 250 ms sync is the only lifecycle surface today*

### 3.2 Scroll container detection (per reader type)

Feature-detected, ordered selector candidates inside the reader iframe document:

| Reader | Candidates (in order) |
|---|---|
| PDF (PDF.js) | `#viewerContainer`, then the closest scrollable ancestor of `.pdfViewer` |
| EPUB | the reader's overflow container, then first scrollable ancestor of the content root |
| Snapshot | `body`/`html` of the snapshot iframe |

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
| Rapid tab switching | Controllers dispose on switch; no cross-tab scrolling; re-attach on return |
| Reader reload (item reopen) | Controller re-detects container; speed pref persists |
| Annotation creation | Smart-pause triggers on annotation mode; scrolling resumes only manually |
| Performance budget | ≤ 0.1 ms median frame cost; zero CPU when idle/paused; no leaked rAF loops (assert in tests) |

## 4. Test checklist (manual, per release)

- [ ] 40-page PDF at 20/45/80 px/s — smooth, no stutter at zoom 100/150/200 %
- [ ] EPUB novel chapter end-to-end
- [ ] Snapshot (HTML) page with long article
- [ ] Manual wheel mid-scroll pauses instantly; `Alt+S` resumes
- [ ] Selection + highlight creation while paused; no jump after resume
- [ ] Autopilot across a focus→break→focus boundary within ±1 s
- [ ] Split view: pill controls hovered pane only
- [ ] Close reader/tab/window mid-scroll → no errors, no zombie scrolling
- [ ] `prefers-reduced-motion`: no easing side-effects, instant stop on pause

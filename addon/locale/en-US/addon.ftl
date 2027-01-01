startup-ready = Zotero Flow is ready.
toolbar-tooltip = Zotero Flow — Pomodoro focus timer
chip-idle-label = Flow
chip-aria-idle = Flow — start a focus session
chip-aria-focus = Focusing — { $time } remaining
chip-aria-break = On a break — { $time } remaining
chip-paused-tooltip = Paused
chip-streak = { $count }-day streak
popover-title-idle = Ready to focus
popover-title-focus = Focus session
popover-title-short-break = Short break
popover-title-long-break = Long break
ring-label = { $phase } · { $done } of { $total }
ring-label-paused = paused — { $phase } · { $done } of { $total }
task-label = Task
task-placeholder = What are you working on?
# Item & collection linking (FR-7 / #12) — the task row's search picker
task-picker-label = Link an item or collection
task-picker-hint = Type to search items & collections
task-picker-searching = Searching…
task-picker-empty = No matches
task-picker-clear = Clear link — free text only
log-open-item = Open in library
# Session tags (FR-9 / #14) — the task row's tag chips
tag-add = Add tag
tag-input-placeholder = Tag name…
tag-remove = Remove tag
tag-suggestions-label = Suggested tags
tag-manage = Manage tags…
switcher-label = Interval
interval-focus = Focus
interval-short-break = Short break
interval-long-break = Long break
control-start = Start focus
control-pause = Pause
control-resume = Resume
control-skip = Skip
control-stop = Stop
control-close = Close
control-preferences = Preferences
dots-label = { $filled } of { $total } focus sessions completed

goal-streak = { $count }-day streak
goal-progress-minutes = { $done } of { $total } min today
goal-progress-sessions = { $done } of { $total } sessions today

# Today's tally beside the ring (FR-6 / #73): the completed focus
# sessions of the day and the day's focus time
today-caption = today
today-count-aria =
    { $count ->
        [one] { $count } focus session completed today
       *[other] { $count } focus sessions completed today
    }

# Interval-end notifications (FR-3) — toast + system notification
toast-title-focus-end = Focus complete
toast-body-focus-end = Nice work. Take a break.
toast-action-take-break = Take a break
toast-title-break-end = Break over
toast-body-break-end = Ready to focus?
toast-action-start-focus = Start focus
toast-close = Dismiss
notification-title-focus-end = Focus session complete
notification-body-focus-end = Nice work — time for a break.
notification-title-break-end = Break finished
notification-body-break-end = Ready for the next focus session?

# Soundscape strip & mixer (FR-4 / #8)
strip-label = Ambience
# The strip's metronome and mute-all toggles (FR-3 / #69)
strip-metronome-on = Metronome on — ticks during focus. Click to turn off.
strip-metronome-off = Metronome off. Click to tick during focus.
strip-mute = Mute all sounds
strip-unmute = Unmute sounds
mixer-title = Soundscape mixer
mixer-back = Back to timer
mixer-master = Master volume
mixer-cap-hint = Up to 3 sounds at once
mixer-save-focus = Save mix for focus
mixer-save-break = Save mix for break
sound-volume-label = { $name } volume
sound-rain = Rain
sound-brown = Brown noise
sound-pink = Pink noise
sound-cafe = Café
sound-fireplace = Fireplace
sound-forest = Forest
sound-waves = Waves
sound-wind = Wind
sound-crickets = Night crickets
sound-keyboard = Keyboard café

# Session log view (FR-8 / #13 item 4)
log-title = Session log
log-month-prev = Previous month
log-month-next = Next month
log-empty = No sessions logged this month
log-day-today = Today
log-day-yesterday = Yesterday
log-day-summary = { $minutes } min focus · { $count ->
    [one] { $count } session
   *[other] { $count } sessions
  }
log-row-aria = { $type } — { $time }, { $minutes } min
log-edit = Edit
log-delete = Delete
log-delete-confirm = Delete for good?
log-save = Save
log-cancel = Cancel
log-add = Add session
log-field-start = Start
log-field-minutes = Duration (minutes)
log-field-tags = Tags
log-tags-placeholder = tags, comma-separated
log-detail-planned = planned { $minutes } min
log-detail-interrupted = { $minutes } min interrupted
log-detail-completed = completed
log-detail-ended-early = ended early
log-detail-broken = ended by the 3-second hold

# The tag manager page (FR-9) — the popover's fourth page and the one
# global tag list: every tag a session wears or the palette names
tags-title = Session tags
tags-hint = Every tag, everywhere — the ones you type in the timer and the ones your sessions already wear. Recolor, rename or remove them here; every surface follows at once.
tags-count = { $count ->
    [one] { $count } session
   *[other] { $count } sessions
  }
tags-unused = Not used yet
tags-empty = No tags yet. Add one below, or type one in the timer.
tags-new-placeholder = New tag name…
tags-add = Add tag
tags-rename = Rename
tags-rename-of = Rename "{ $name }"
tags-delete = Delete
tags-delete-of = Delete "{ $name }"
tags-color-label = Color for { $name }
tags-notice-title = Session tags
tags-exists = A tag named "{ $name }" already exists.
tags-renamed = Tag renamed to "{ $name }".
tags-renamed-sessions = Tag renamed to "{ $name }" — on { $count } logged sessions too.
tags-deleted = Tag "{ $name }" deleted.
tags-deleted-sessions = Tag "{ $name }" deleted — also removed from { $count } logged sessions.
tags-confirm-rename-title = Rename past sessions too?
tags-confirm-rename = Rename "{ $from }" to "{ $to }" on the { $count } logged sessions that carry it? OK renames them too; Cancel renames the tag only — the sessions keep "{ $from }", which stays listed for them.
tags-confirm-remove-title = Remove from past sessions too?
tags-confirm-remove = Remove "{ $name }" from the { $count } logged sessions that carry it? OK removes the tag everywhere; Cancel keeps it.

# Commitment mode (FR-5 / #10) — the lock, the 3-second hold, the honest exit
commitment-lock = Commitment lock on
# The popover header's commitment toggle (#71)
commitment-toggle-on = Commitment mode: on. Click to turn off — a locked session keeps its lock until it ends.
commitment-toggle-off = Commitment mode: off. Click to lock focus sessions.
commitment-hold = End session early
commitment-hold-hint = Hold for 3 seconds — the session logs as broken
commitment-broken-toast-title = Session ended early
commitment-broken-toast-body = { $minutes } min logged — kept, honestly

# Auto-scroll (FR-10 / #15) — the engine's end-of-document note
scroll-end-title = Reached the end
scroll-end-body = Auto-scroll stopped at the end of the document

# Reader scroll pill & auto-scroll controls (FR-10 / #16)
scroll-toolbar-button = Auto-scroll this reader
pill-label = Auto-scroll controls
pill-play = Start auto-scroll
pill-pause = Pause auto-scroll
pill-speed-label = Scroll speed
pill-speed-value = { $speed } px/s
pill-preset-slow = Slow
pill-preset-steady = Steady
pill-preset-brisk = Brisk
pill-preset-title = { $name } · { $speed } px/s
pill-direction-down = Scrolling down — click to flip
pill-direction-up = Scrolling up — click to flip
pill-slower = Slower
pill-faster = Faster
pill-collapse = Hide controls
pill-expand = Show auto-scroll controls
pill-close = Close auto-scroll
pill-paused-hint = Paused — { $key } to resume
# The run paused because the focus interval ended (FR-11) — names why.
pill-paused-timer-hint = Paused with the focus timer — { $key } to resume
pill-paused = Paused
# The run met the document's edge (#72): play restarts from wherever the
# page sits, so the way back is up
pill-ended-hint = Reached the end — scroll up to restart
pill-unavailable-hint = Auto-scroll not available here

# EPUB in the reader's paginated flow (FR-10 / #18): nothing scrolls
# until the reader's View ▸ Scrolled is chosen — the hint names the fix.
pill-paginated-hint = Paginated view — View ▸ Scrolled to auto-scroll

# Reading autopilot (FR-11 / #19)
pill-autopilot-hint = Autopilot · following the timer
autopilot-toggle = Reading autopilot
autopilot-toggle-hint = Scroll during focus, pause during breaks
# The calm toast when the toggle cannot act yet (#72) — never silence
autopilot-hint-title = Reading autopilot
autopilot-hint-not-focusing = Autopilot starts with your next focus session
autopilot-hint-no-reader = Open a document to auto-scroll

# Zen mode & the focus HUD (FR-14 / #23) — the popover's toggle, the calm
# toast when no reader is open, and the HUD's own exit
zen-toggle = Zen mode
zen-toggle-hint = Dim the Zotero chrome — Esc or { $key } leaves
zen-toggle-hint-no-key = Dim the Zotero chrome — Esc leaves
zen-hint-title = Zen mode
zen-hint-no-reader = Open a document to enter zen mode
hud-exit = Exit zen mode
hud-exit-hint = Exit zen mode (Esc)
hud-paused = paused

# Statistics dashboard (FR-12 / #20) — the range control, the KPI cards,
# the tag-colored chart and the empty states
stats-title = Statistics
stats-open = View statistics
stats-menu-label = Zotero Flow Statistics
stats-range-label = Range
stats-range-today = Today
stats-range-week = Week
stats-range-month = Month
stats-range-all = All
stats-focus-today = Focus today
stats-focus-week = Focus this week
stats-focus-month = Focus this month
stats-focus-all = Focus, all time
stats-focus-previous = Previous period: { $duration }
stats-kpi-sessions = Sessions
stats-kpi-streak = Streak
stats-sessions-of-goal = of { $target } goal
stats-minutes-of-goal = of { $target } min goal
stats-active-days =
    { $count ->
        [one] 1 day with focus
       *[other] { $count } days with focus
    }
stats-streak-days =
    { $count ->
        [one] { $count } day
       *[other] { $count } days
    }
stats-streak-best =
    { $count ->
        [one] Best: { $count } day
       *[other] Best: { $count } days
    }
stats-trend-up = ▲ { $percent }%
    .hint = More focus than the previous period
stats-trend-down = ▼ { $percent }%
    .hint = Less focus than the previous period
stats-trend-flat = 0%
    .hint = The same focus as the previous period
stats-chart-hour = Focus by hour today, colored by tag
stats-chart-day = Focus by day, colored by tag
stats-chart-month = Focus by month, colored by tag
stats-legend-label = Tags
stats-untagged = Untagged
stats-legend-no-tags = No tagged sessions in this range.
stats-empty-first-run = No sessions yet. Your first focus is one click away.
stats-empty-range = No focus in this range.
stats-unavailable = The session log is unavailable.
stats-load-failed = Could not read the session log.
# Reading heatmap & breakdown tables (FR-12 / #21)
stats-heatmap-caption = Last { $weeks } weeks
stats-heatmap-legend-less = Less
stats-heatmap-legend-more = More
stats-heatmap-cell = { $date } · { $duration } · { $sessions }
stats-sessions-count =
    { $count ->
        [one] 1 session
       *[other] { $count } sessions
    }
stats-by-collection = Focus by collection
stats-by-item = Focus by item
stats-table-focus = Focus
stats-table-sessions = Sessions
stats-table-share = Share
stats-show-all = Show all ({ $count })
stats-show-top = Show top 10
stats-unlinked = Not linked
stats-open-item = Open in library or reader
stats-items-count =
    { $count ->
        [one] { $count } item
       *[other] { $count } items
    }
# Export & backup (FR-13 / #22) — the dashboard's export row, the file
# dialogs and the result notices
stats-export-csv = Export CSV
stats-backup = Back up
stats-export-title = Export sessions as CSV
stats-export-done-title = Export ready
stats-export-done-body = { $sessions } written to { $file }
stats-backup-title = Back up Zotero Flow
stats-backup-done-title = Backup saved
stats-backup-done-body = { $sessions } and your settings are in { $file }
stats-export-failed-title = Export failed
stats-export-failed-body = Could not write the file: { $reason }
stats-backup-failed-title = Backup failed
stats-backup-failed-body = Could not write the backup: { $reason }
backup-save-title = Back up Zotero Flow
backup-open-title = Restore a Zotero Flow backup
export-filter-csv = CSV files (*.csv)
export-filter-json = JSON files (*.json)
# To-Do decks (FR-17 / #85–#91) — the popover's button, the To-Do window
# (the decks page, the deck board, the card form, the archived list),
# the ⋯ menus' CSV actions and their result notices
todo-open = To-Do decks
    .hint = Open your to-do decks
todo-dialog-label = To-Do decks
todo-title = To-Do decks
todo-menu = More
    .hint = More actions
todo-new-deck = New deck
todo-name-label = Name
todo-name-placeholder = Deck name
todo-column-name-placeholder = Column name
todo-create = Create
todo-save = Save
todo-cancel = Cancel
todo-delete = Delete
todo-card-count =
    { $count ->
        [one] { $count } card
       *[other] { $count } cards
    }
todo-column-count =
    { $count ->
        [one] { $count } column
       *[other] { $count } columns
    }
todo-empty-decks = No decks yet. Your first deck is one click away.
todo-deck-menu-rename = Rename…
todo-deck-menu-delete = Delete…
todo-delete-deck-title = Delete deck for good?
todo-delete-deck-body =
    { $count ->
        [one] Its 1 card goes with it.
       *[other] Its { $count } cards go with it.
    }
todo-back = Back to decks
todo-add-column = Add column
todo-column-menu-rename = Rename…
todo-column-menu-move-left = Move left
todo-column-menu-move-right = Move right
todo-column-menu-delete = Delete…
todo-delete-column-title = Delete this column?
todo-delete-column-body =
    { $count ->
        [one] Its 1 card is archived, not lost.
       *[other] Its { $count } cards are archived, not lost.
    }
todo-empty-columns = No columns yet. Add one to start.
todo-add-card = Add card
todo-menu-rename-deck = Rename deck…
todo-menu-import-cards = Import cards (CSV)…
todo-menu-export-deck = Export deck (CSV)…
todo-menu-archived = Archived cards
todo-menu-delete-deck = Delete deck…
todo-card-new = New card
todo-card-edit = Edit card
todo-card-title-label = Title
todo-card-title-placeholder = What needs doing?
todo-card-description-label = Description
todo-card-description-placeholder = Notes (optional)
todo-card-due-label = Due date
todo-card-due-time-label = Due time
todo-card-column-label = Column
todo-card-invalid = The deadline is not a real date or time.
todo-archive = Archive
todo-archived-title = Archived cards
todo-archived-empty = No archived cards.
todo-archived-column = From { $column }
todo-archived-column-gone = Column removed
todo-restore = Restore
todo-import-title = Import a To-Do CSV
todo-export-deck-title = Export deck as CSV
todo-export-decks-title = Export all decks as CSV
todo-menu-import-decks = Import decks (CSV)…
todo-menu-export-decks = Export all decks (CSV)…
todo-export-done-title = Export ready
todo-export-done-body = { $cards } written to { $file }
todo-export-failed-title = Export failed
todo-export-failed-body = Could not write the file: { $reason }
todo-import-done-title = Import finished
todo-import-cards-done =
    { $cards ->
        [one] 1 card added
       *[other] { $cards } cards added
    }
todo-import-decks-done =
    { $decks ->
        [one] 1 deck imported
       *[other] { $decks } decks imported
    }
todo-import-skipped =
    { $skipped ->
        [one] 1 row skipped
       *[other] { $skipped } rows skipped
    }
todo-import-refused-collection = This file holds decks — import it from the decks page.
todo-import-failed-title = Import failed
todo-import-failed-body = Could not read the file: { $reason }
todo-import-not-csv = That file is not a To-Do CSV.
todo-nothing-to-export = There is nothing to export yet.
todo-default-column-todo = To do
todo-default-column-doing = Doing
todo-default-column-done = Done
todo-inbox-column = Inbox

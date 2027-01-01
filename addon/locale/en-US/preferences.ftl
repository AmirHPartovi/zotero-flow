# Zotero Flow preference pane (FR-1–FR-3, #9). XUL labels (checkbox,
# menuitem) use the Fluent `.label` attribute form, matching Zotero's
# own panes; everything JS sets dynamically is a value message read
# through getString().

prefpane-title = Zotero Flow
prefpane-intro =
    { $version } — a calm focus & reading companion. Timer, sounds and
    shortcuts are live: every change takes effect immediately.

prefpane-section-timer = Timer
prefpane-timer-hint = New durations apply from the next interval.
prefpane-focus-minutes = Focus length
prefpane-short-break-minutes = Short break
prefpane-long-break-minutes = Long break
prefpane-cycle-length = Focus sessions per cycle
prefpane-unit-minutes = minutes
prefpane-unit-sessions = sessions
prefpane-autostart-breaks =
    .label = Start breaks automatically
prefpane-autostart-focus =
    .label = Start the next focus automatically after breaks
prefpane-resume-restart =
    .label = Resume the running interval when Zotero restarts

prefpane-section-sounds = Sounds
prefpane-chime-focus = Chime when focus ends
prefpane-chime-break = Chime when a break ends
prefpane-chime-bell =
    .label = Bell
prefpane-chime-digital =
    .label = Digital
prefpane-chime-woodblock =
    .label = Woodblock
prefpane-chime-chime =
    .label = Chime
prefpane-chime-none =
    .label = None
prefpane-chime-preview = Preview
prefpane-chime-volume = Chime volume
prefpane-metronome =
    .label = Metronome tick while focusing
prefpane-metronome-volume = Metronome volume
prefpane-mute-all =
    .label = Mute all sounds

prefpane-section-behavior = Behavior
prefpane-commitment =
    .label = Commitment mode — lock skip & stop during focus
prefpane-goal-mode = Daily goal
prefpane-goal-mode-minutes =
    .label = Minutes of focus
prefpane-goal-mode-sessions =
    .label = Focus sessions
prefpane-goal-minutes = Goal (minutes of focus)
prefpane-goal-sessions = Goal (focus sessions)
prefpane-day-start = Day starts at (hour, 0–6)
prefpane-title-countdown =
    .label = Show the countdown in the window title
prefpane-toast-notifications =
    .label = In-app notification when an interval ends
prefpane-system-notifications =
    .label = System notification when an interval ends
prefpane-placeholder-behavior-p2 =
    Streaks ride the session log — nothing more to configure.

prefpane-section-shortcuts = Keyboard shortcuts
prefpane-shortcuts-hint =
    Shortcuts work everywhere in Zotero. They must include Ctrl (⌘);
    combinations Zotero already uses are flagged below.
prefpane-shortcut-start-pause = Start / pause / resume
prefpane-shortcut-skip = Skip interval
prefpane-shortcut-popover = Open the timer
prefpane-shortcut-scroll = Toggle auto-scroll
prefpane-shortcut-zen = Toggle zen mode
prefpane-shortcut-record = Record
prefpane-shortcut-recording = Press keys…
prefpane-shortcut-clear = Clear
prefpane-shortcut-disabled = Disabled
prefpane-shortcut-conflict =
    Conflicts with a Zotero shortcut — it may not fire. Try another
    combination.

prefpane-section-autoscroll = Auto-scroll
prefpane-autoscroll-hint =
    Each reader type remembers the speed you last used on it; the
    default applies the first time. Presets are the pill's Slow / Steady
    / Brisk chips.
prefpane-scroll-default-speed = Default scroll speed
prefpane-unit-pxps = px/s
prefpane-scroll-presets = Preset speeds (Slow · Steady · Brisk)
# The auto-scroll tab in every open reader (#67)
prefpane-scroll-autoshow =
    .label = Show the auto-scroll tab in every reader
prefpane-autopilot =
    .label = Reading autopilot — scroll during focus, pause during breaks

# Data (FR-13 / #22): the folder, CSV export, JSON backup and restore
prefpane-section-data = Data
prefpane-data-hint =
    Everything stays on your machine. Backups carry your settings and the
    whole session log in one file — restore them here or on another
    computer.
prefpane-data-folder = Data folder
prefpane-open-folder = Open data folder
prefpane-export-csv = Export all sessions (CSV)…
prefpane-backup = Back up…
prefpane-restore = Restore backup…
restore-title = Restore this backup?
restore-text = { $sessions } from { $date }. Merge adds the sessions this log does not have yet and changes nothing else. Replace moves the current log aside and applies the backup's settings.
restore-replace = Replace my log and settings instead of merging
restore-done-title = Backup restored
restore-done-merge = { $added } added; { $skipped } were already in the log.
restore-done-replace = { $count } restored. Your previous log is kept in { $folder }
export-done-title = Export ready
export-done-body = { $sessions } written to { $file }
backup-done-title = Backup saved
backup-done-body = { $sessions } and your settings are in { $file }
export-failed-title = Export failed
export-failed-body = Could not write the file: { $reason }
backup-failed-title = Backup failed
backup-failed-body = Could not write the backup: { $reason }
restore-failed-title = Restore failed
restore-problem-unreadable = The file could not be read.
restore-problem-invalid-json = The file is not valid JSON.
restore-problem-not-a-backup = The file is not a Zotero Flow backup.
restore-problem-unsupported-version = The backup was written by a newer Zotero Flow.
restore-problem-invalid-shape = The backup file is damaged.

# Session tags (FR-9 / #65) — the tag manager
prefpane-section-tags = Session tags
prefpane-tags-hint =
    Every tag has a color — the one you pick here, or an automatic one the
    moment a new tag is typed. Tags color the chips in the timer, the dots in
    the session log and the statistics chart.
prefpane-tag-add = Add tag
prefpane-tag-new-placeholder = New tag name…
prefpane-tag-rename = Rename
prefpane-tag-delete = Delete
prefpane-tag-color-label = Color for { $name }
prefpane-tag-notice-title = Session tags
prefpane-tag-exists = A tag named "{ $name }" already exists.
prefpane-tag-renamed = Tag renamed to "{ $name }".
prefpane-tag-renamed-sessions = Tag renamed to "{ $name }" — on { $count } logged sessions too.
prefpane-tag-deleted = Tag "{ $name }" deleted. Logged sessions keep the name, now with an automatic color.
prefpane-tag-deleted-sessions = Tag "{ $name }" deleted — also removed from { $count } logged sessions.
prefpane-tag-confirm-rename-title = Rename past sessions too?
prefpane-tag-confirm-rename = Rename "{ $from }" to "{ $to }" on the { $count } logged sessions that carry it? OK renames them too; Cancel renames the tag only.
prefpane-tag-confirm-remove-title = Remove from past sessions too?
prefpane-tag-confirm-remove = Remove "{ $name }" from the { $count } logged sessions that carry it? OK removes it everywhere; Cancel deletes the tag only and leaves the sessions unchanged.

prefpane-help = { $name } build { $time } — all data stays local.

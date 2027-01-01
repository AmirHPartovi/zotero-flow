import { getString, initLocale } from "./utils/locale";
import { registerPreferencePane } from "./ui/preferences";
import { createNotifier } from "./ui/notifications";
import { onPrefsPaneLoad } from "./ui/prefs-pane";
import {
  destroyShortcuts,
  initShortcutPrefObservers,
  registerShortcuts,
  unregisterShortcuts,
} from "./ui/shortcuts";
import {
  closePopoverForWindow,
  registerTimerUI,
  unregisterAllTimerUI,
  unregisterTimerUI,
} from "./ui/toolbar";
import {
  createTimer,
  restoreTimer,
  watchTimerPrefs,
} from "./store/timer-service";
import { sessionService } from "./store/session-service";
import { migrateSessions } from "./store/session-store";
import {
  registerFocusWatch,
  unregisterAllFocusWatch,
  unregisterFocusWatch,
} from "./store/focus-watch";
import { createSoundService } from "./sound/sound-service";
import { scrollerService } from "./scroller/scroller-service";
import {
  registerScrollUI,
  unregisterAllScrollUI,
  unregisterScrollUI,
} from "./scroller/pill-manager";
import {
  registerReaderToolbarButton,
  unregisterReaderToolbarButton,
} from "./scroller/reader-toolbar";
import {
  registerStatsPanel,
  statsPanelHost,
  unregisterAllStatsPanels,
  unregisterStatsPanel,
} from "./ui/stats-panel";
import { autopilotHint, createAutopilot } from "./scroller/autopilot";
import { autopilotHost } from "./scroller/pill-manager";
import { deckStore, migrateDecks } from "./todo/deck-store";
import {
  registerTodoPanel,
  todoPanelHost,
  unregisterAllTodoPanels,
  unregisterTodoPanel,
} from "./ui/todo-panel";
import { showFlowToast } from "./ui/toast";
import {
  registerZenUI,
  unregisterAllZenUI,
  unregisterZenUI,
  zenHost,
} from "./ui/zen";
import { getPref } from "./store/prefs";
import { config } from "../package.json";

/** Disposer for the timer-pref observer (see onStartup). */
let disposeTimerPrefs: (() => void) | null = null;
/** Disposer for the autopilot pref observer (FR-11 / #19). */
let disposeAutopilotPref: (() => void) | null = null;

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  initLocale();

  // Preference pane (#3 skeleton, #9 controls). Registered once; Zotero
  // loads content/preferences.xhtml when the pane is opened and the
  // markup's onload lands in onPrefsEvent below.
  registerPreferencePane();

  // #13 item 5: bring every monthly session log up to the current
  // schema before any read or write touches it — a near-trivial pass
  // while v1 is the only version (canonical files stay untouched on
  // disk); the hook is what makes a future schema bump a one-PR affair.
  const migration = await migrateSessions();
  if (migration.rewrittenFiles > 0) {
    ztoolkit.log(
      `Session log migration: ${migration.rewrittenFiles} file(s) rewritten, ${migration.migratedRecords} record(s) adopted`,
    );
  }

  // The To-Do decks (FR-17 / #86): the same startup pass over the deck
  // folder, then the store every To-Do window reads and writes — one
  // folder behind one write tail, exposed as Zotero.Flow.api.decks.
  const deckMigration = await migrateDecks();
  if (deckMigration.rewrittenFiles > 0) {
    ztoolkit.log(
      `Deck migration: ${deckMigration.rewrittenFiles} file(s) rewritten`,
    );
  }
  addon.api.decks = deckStore;

  // Pomodoro engine (FR-1 / #5): pure state machine + file persistence.
  // Restores the interval saved before the last quit (or kill), resuming
  // per the resumeOnRestart preference.
  const timer = createTimer();
  addon.api.timer = timer;

  // FR-1 session logging (#13 item 1): every interval the engine
  // leaves becomes a record in [profile]/zotero-flow/sessions-*.jsonl
  // — completed ones always, abandoned after at least a minute of
  // engine time. Attached *before* restoreTimer: the "restored"
  // phaseChange is what stamps the resumed interval's wall-clock
  // start. Exposed as Zotero.Flow.api.session; the popover's task row
  // feeds each record's note through the singleton.
  addon.api.session = sessionService.attach(timer);
  await restoreTimer(timer);

  // #9 live apply: preference-pane edits reconfigure the engine the
  // moment they happen (new durations apply from the next interval).
  disposeTimerPrefs = watchTimerPrefs(timer);

  // FR-3 alarm wiring: the shared engine drives the chimes, the
  // metronome and the remembered soundscape mixes; the notifier fires
  // the interval-end toast + system notification.
  addon.api.sound = createSoundService(timer);
  addon.api.notifier = createNotifier(timer);

  // The auto-scroll engine (FR-10 / #15): one controller per reader
  // tab, resolved on demand — the pill and shortcuts (#16) drive it.
  addon.api.scroller = scrollerService;

  // The reader-toolbar activation button (FR-10 / #16): the public
  // renderToolbar hook, registered once globally (per-reader mounts
  // happen inside the handler).
  registerReaderToolbarButton();

  // Reading autopilot (FR-11 / #19): the active reader follows the
  // engine while the pref is on. The pref observer re-syncs the moment
  // it flips (the popover toggle or the pane), so turning autopilot on
  // mid-focus starts scrolling now; turning it off leaves the current
  // run alone — autopilot never interrupts a session or a scroll.
  addon.api.autopilot = createAutopilot({
    timer,
    host: autopilotHost(),
  });
  disposeAutopilotPref = watchAutopilotPref();
  addon.api.autopilot.sync();

  // Keyboard shortcuts (#9): the pref observer rebuilds every window's
  // keyset the moment a shortcut pref changes; onMainWindowLoad (called
  // for already-open windows below, and by Zotero for new ones) adds
  // the keysets themselves.
  initShortcutPrefObservers();

  // The statistics dashboard (FR-12 / #20): its window host, exposed
  // for the console and the live suite; the windows register below.
  addon.api.stats = statsPanelHost;

  // Zen mode (FR-14 / #23): the dimmed chrome and the focus HUD, per
  // window; the windows register below.
  addon.api.zen = zenHost;
  // The To-Do window (FR-17 / #87): its per-window host, exposed for
  // the console and the live suite; the windows register below.
  addon.api.todo = todoPanelHost;

  // Register UI in every already-open main window (multi-window safe).
  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  ztoolkit.log(getString("startup-ready"));

  // Mark initialized as true to confirm plugin loading status
  // outside of the plugin (e.g. scaffold testing process)
  addon.data.initialized = true;
}

function onMainWindowLoad(win: _ZoteroTypes.MainWindow): void {
  // FR-2 surfaces: countdown chip + popover + window-title countdown.
  registerTimerUI(win);
  // #9 global shortcuts (start/pause, skip, popover, scroll toggle).
  registerShortcuts(win);
  // FR-8 / #13 item 3: this window's focus signals feed the session
  // log's interruption accounting.
  registerFocusWatch(win);
  // FR-10 / #16: the reader scroll pill + its Alt+arrow keys.
  registerScrollUI(win);
  // FR-14 / #23: zen mode + the focus HUD. Entering zen closes this
  // window's popover — the HUD is the timer surface in zen (the chip's
  // own toggle closes it itself).
  registerZenUI(win, { onEntered: () => closePopoverForWindow(win) });
  // FR-12 / #20: the statistics dashboard overlay + its Tools-menu item.
  registerStatsPanel(win);
  // FR-17 / #87: the To-Do window overlay (the popover's To-Do button).
  registerTodoPanel(win);
}

function onMainWindowUnload(win: Window): void {
  unregisterShortcuts(win);
  unregisterTimerUI(win);
  unregisterFocusWatch(win);
  unregisterScrollUI(win);
  unregisterZenUI(win);
  unregisterStatsPanel(win);
  unregisterTodoPanel(win);
}

/**
 * Events from the preference pane markup (the template's callback
 * pattern): `load` fires when Zotero has inserted the pane into its
 * Preferences window — the moment the controls can be bound.
 */
function onPrefsEvent(type: string, ev: { window: Window }): void {
  if (type === "load") {
    onPrefsPaneLoad(ev.window);
  }
}

/**
 * Re-sync the autopilot the moment its pref changes (FR-11 / #19) — and
 * when the follow could not act, say why (#72): the toggle (popover or
 * pane) never does nothing silently. Only this path speaks; engine
 * events, tab events and the startup sync follow quietly.
 */
function watchAutopilotPref(): () => void {
  const symbol = Zotero.Prefs.registerObserver(
    `${config.prefsPrefix}.autopilot`,
    () => {
      // The user's toast switch (FR-3) governs this toast too.
      if (!getPref("toastNotifications")) {
        return;
      }
      const hint = autopilotHint(addon.api.autopilot?.sync() ?? "disabled");
      if (!hint) {
        return;
      }
      for (const win of Zotero.getMainWindows()) {
        showFlowToast({ win, title: hint.title, body: hint.body });
      }
    },
    true,
  );
  return () => {
    Zotero.Prefs.unregisterObserver(symbol);
  };
}

function onShutdown(): void {
  // Checkpoint & stop the engine's timers. On APP_SHUTDOWN Zotero skips
  // plugin shutdown entirely (addon/bootstrap.js) — the engine's per-tick
  // checkpoints are what make quit/kill safe, this is for disable/update.
  destroyShortcuts();
  disposeTimerPrefs?.();
  disposeTimerPrefs = null;
  unregisterAllTimerUI();
  unregisterAllFocusWatch();
  unregisterAllScrollUI();
  unregisterReaderToolbarButton();
  unregisterAllStatsPanels();
  addon.api.stats = undefined;
  unregisterAllZenUI();
  addon.api.zen = undefined;
  unregisterAllTodoPanels();
  addon.api.todo = undefined;
  addon.api.decks?.dispose();
  addon.api.decks = undefined;
  disposeAutopilotPref?.();
  disposeAutopilotPref = null;
  addon.api.autopilot?.dispose();
  addon.api.autopilot = undefined;
  addon.api.notifier?.dispose();
  addon.api.sound?.dispose();
  addon.api.scroller?.disposeAll();
  addon.api.scroller = undefined;
  addon.api.session?.dispose();
  addon.api.session = undefined;
  addon.api.timer?.dispose();
  addon.api.timer = undefined;
  ztoolkit.unregisterAll();
  addon.data.alive = false;
  // Remove addon object
  // @ts-expect-error - Plugin instance is not typed
  delete Zotero[addon.data.config.addonInstance];
}

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onPrefsEvent,
};

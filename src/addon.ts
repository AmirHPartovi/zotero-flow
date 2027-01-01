import { config } from "../package.json";
import hooks from "./hooks";
import type { PomodoroTimer } from "./core/timer";
import type { SoundService } from "./sound/sound-service";
import type { SessionService } from "./store/session-service";
import type { ScrollerService } from "./scroller/scroller-service";
import type { Autopilot } from "./scroller/autopilot";
import type { Notifier } from "./ui/notifications";
import type { StatsPanelHost } from "./ui/stats-panel";
import type { ZenHost } from "./ui/zen";
import type { TodoPanelHost } from "./ui/todo-panel";
import type { DeckStore } from "./todo/deck-store";
import { createZToolkit } from "./utils/ztoolkit";

class Addon {
  public data: {
    alive: boolean;
    config: typeof config;
    // Env type, see zotero-plugin.config.ts
    env: "development" | "production";
    initialized?: boolean;
    ztoolkit: ZToolkit;
    locale?: {
      current: any;
    };
  };
  // Lifecycle hooks
  public hooks: typeof hooks;
  // Public APIs exposed on Zotero.Flow (created during onStartup)
  public api: {
    /** The pomodoro engine (FR-1 / #5). */
    timer?: PomodoroTimer;
    /** Chimes, metronome & mixes wired to the engine (FR-3/FR-4 / #7). */
    sound?: SoundService;
    /** Interval-end toast + system notifications (FR-3 / #7). */
    notifier?: Notifier;
    /** Session logging wired to the engine (FR-1 / #13). */
    session?: SessionService;
    /** The auto-scroll engine — one controller per reader tab (FR-10 / #15). */
    scroller?: ScrollerService;
    /** Reading autopilot — the active reader follows the timer (FR-11 / #19). */
    autopilot?: Autopilot;
    /** The statistics dashboard's window host (FR-12 / #20). */
    stats?: StatsPanelHost;
    /** Zen mode — the dimmed chrome and the focus HUD (FR-14 / #23). */
    zen?: ZenHost;
    /** The To-Do decks' store — the folder behind one write tail (FR-17 / #86). */
    decks?: DeckStore;
    /** The To-Do window's per-window host (FR-17 / #87). */
    todo?: TodoPanelHost;
  };

  constructor() {
    this.data = {
      alive: true,
      config,
      env: __env__,
      initialized: false,
      ztoolkit: createZToolkit(),
    };
    this.hooks = hooks;
    this.api = {};
  }
}

export default Addon;

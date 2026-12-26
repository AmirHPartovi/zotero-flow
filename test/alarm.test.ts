import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import {
  getPref,
  setPref,
  setVolumeMapPref,
  type VolumeMap,
} from "../src/store/prefs";
import {
  createSoundService,
  type AlarmEngine,
} from "../src/sound/sound-service";
import { createNotifier } from "../src/ui/notifications";
import { closeFlowToast, showFlowToast } from "../src/ui/toast";
import type { ChimeKind } from "../src/sound/synthesis";

/**
 * FR-3 alarm acceptance (#7): the wiring that connects the engine's
 * events to the outside world — chimes at interval end, the metronome
 * mirroring focus state, remembered mixes on interval switch, and the
 * interval-end notifications (toast + system) whose actions start the
 * correct next interval.
 *
 * Engines are isolated instances driven by a ManualClock; the sound
 * engine is a recorder, so no assertion depends on audio hardware. The
 * production services on Zotero.Flow stay untouched.
 */
const MIN = 60_000;

function createEngine(
  clock: ManualClock,
  raw: Partial<typeof DEFAULT_TIMER_CONFIG> = {},
): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, ...raw },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

/** Advance whole minutes of virtual time. */
function run(clock: ManualClock, minutes: number): void {
  clock.advance(minutes * MIN);
}

/** The engine surface as a recorder — no AudioContext involved. */
class RecorderEngine implements AlarmEngine {
  readonly chimes: ChimeKind[] = [];
  readonly mixes: VolumeMap[] = [];
  refreshCount = 0;
  metronomeRunning = false;
  disposed = false;
  readonly mixer = {
    applyMix: (volumes: VolumeMap): void => {
      this.mixes.push(volumes);
    },
  };

  playChime(kind: ChimeKind): void {
    this.chimes.push(kind);
  }
  startMetronome(): void {
    this.metronomeRunning = true;
  }
  stopMetronome(): void {
    this.metronomeRunning = false;
  }
  isMetronomeRunning(): boolean {
    return this.metronomeRunning;
  }
  refreshFromPrefs(): void {
    this.refreshCount += 1;
  }
  dispose(): void {
    this.disposed = true;
    this.metronomeRunning = false;
  }
}

describe("interval alarm (FR-3 / #7)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
  });

  // Every test below may flip prefs; restore the documented defaults so
  // the prefs-model suite (and later suites) see a clean model.
  const PREF_KEYS = [
    "chimeFocus",
    "chimeBreak",
    "chimeVolume",
    "metronome",
    "toastNotifications",
    "systemNotifications",
  ] as const;
  const saved: Record<string, unknown> = {};

  beforeEach(function () {
    for (const key of PREF_KEYS) {
      saved[key] = getPref(key);
    }
  });

  afterEach(function () {
    for (const key of PREF_KEYS) {
      setPref(key, saved[key] as never);
    }
    setVolumeMapPref("mixFocus", {});
    setVolumeMapPref("mixBreak", {});
    // The service now mirrors an applied remembered mix into the live
    // record (sound-service keeps it in lockstep for the mixer UI).
    setVolumeMapPref("soundVolumes", {});
    // Toast leftovers from failed assertions must not leak into the
    // document (or later UI suites).
    for (const mainWindow of Zotero.getMainWindows()) {
      closeFlowToast(mainWindow);
      mainWindow.document
        .querySelectorAll(".flow-toast")
        .forEach((element) => element.remove());
    }
  });

  describe("sound service — chimes at interval end", function () {
    it("plays the configured chime the moment an interval completes", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const recorder = new RecorderEngine();
      const service = createSoundService(timer, recorder);
      try {
        timer.start();
        run(clock, 25); // focus completes → short break
        assert.deepEqual(recorder.chimes, ["bell"], "chimeFocus default");
        run(clock, 5); // short break completes → focus (paused)
        assert.deepEqual(
          recorder.chimes,
          ["bell", "chime"],
          "breaks use their own chime id",
        );
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("respects 'none' and falls back to 'none' for out-of-model values", function () {
      // 'none' passes through untouched (the engine no-ops on it).
      {
        const clock = new ManualClock();
        const timer = createEngine(clock);
        const recorder = new RecorderEngine();
        const service = createSoundService(timer, recorder);
        try {
          setPref("chimeFocus", "none");
          timer.start();
          run(clock, 25);
          assert.deepEqual(recorder.chimes, ["none"]);
        } finally {
          service.dispose();
          timer.dispose();
        }
      }
      // An out-of-model value degrades to silent instead of throwing.
      {
        const clock = new ManualClock();
        const timer = createEngine(clock);
        const recorder = new RecorderEngine();
        const service = createSoundService(timer, recorder);
        try {
          setPref("chimeFocus", "bell"); // undo the scenario above
          setPref("chimeBreak", "not-a-chime" as never);
          timer.start();
          run(clock, 25); // focus ends (bell) → break auto-starts
          run(clock, 5); // break ends → corrupt chimeBreak falls back
          assert.deepEqual(recorder.chimes, ["bell", "none"]);
        } finally {
          service.dispose();
          timer.dispose();
        }
      }
    });

    it("subscribes only to completions — skips and resets stay silent", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const recorder = new RecorderEngine();
      const service = createSoundService(timer, recorder);
      try {
        timer.start();
        run(clock, 10);
        timer.skip(); // mid-focus skip — the user is at the controls
        assert.isEmpty(recorder.chimes);
        timer.reset();
        assert.isEmpty(recorder.chimes);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  describe("sound service — metronome mirrors focus state", function () {
    it("ticks while focus runs, pauses with it, stops off focus", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const recorder = new RecorderEngine();
      const service = createSoundService(timer, recorder);
      try {
        setPref("metronome", true);
        timer.start();
        assert.isTrue(recorder.metronomeRunning, "running focus");
        timer.pause();
        assert.isFalse(recorder.metronomeRunning, "paused focus");
        timer.resume();
        assert.isTrue(recorder.metronomeRunning, "resumed focus");
        run(clock, 25); // → short break
        assert.isFalse(recorder.metronomeRunning, "on a break");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("never starts when the pref is off, and stops on a live flip", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const recorder = new RecorderEngine();
      const service = createSoundService(timer, recorder);
      try {
        setPref("metronome", false);
        timer.start();
        assert.isFalse(recorder.metronomeRunning);

        setPref("metronome", true); // observer → sync
        assert.isTrue(recorder.metronomeRunning, "live enable");

        setPref("metronome", false); // observer → sync
        assert.isFalse(recorder.metronomeRunning, "live disable");
      } finally {
        service.dispose();
        timer.dispose();
      }
    });
  });

  describe("sound service — remembered mixes & live prefs", function () {
    it("applies the remembered mix on interval switch; empty keeps manual", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const recorder = new RecorderEngine();
      const service = createSoundService(timer, recorder);
      try {
        setVolumeMapPref("mixFocus", { rain: 40, cafe: 25 });
        setVolumeMapPref("mixBreak", { wind: 60 });
        timer.start();
        assert.deepEqual(recorder.mixes, [{ rain: 40, cafe: 25 }]);
        run(clock, 25); // → short break applies the break mix
        assert.deepEqual(recorder.mixes, [
          { rain: 40, cafe: 25 },
          { wind: 60 },
        ]);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("re-reads volumes the moment a sound pref changes", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const recorder = new RecorderEngine();
      const service = createSoundService(timer, recorder);
      try {
        const before = recorder.refreshCount;
        setPref("chimeVolume", 80);
        assert.isAbove(recorder.refreshCount, before);
      } finally {
        service.dispose();
        timer.dispose();
      }
    });

    it("dispose unsubscribes — the engine no longer reacts", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const recorder = new RecorderEngine();
      const service = createSoundService(timer, recorder);
      service.dispose();
      assert.isTrue(recorder.disposed);
      timer.start();
      run(clock, 25);
      assert.isEmpty(recorder.chimes, "no chime after dispose");
      setPref("chimeVolume", 90);
      assert.equal(recorder.refreshCount, 0, "pref observers are unregistered");
      timer.dispose();
    });
  });

  /** The one toast that is not on its way out (replaced ones linger 180 ms). */
  function liveToast(document_: Document): HTMLElement | null {
    const toasts = [...document_.querySelectorAll(".flow-toast")].filter(
      (element) => !element.hasAttribute("data-flow-closing"),
    );
    return (toasts[toasts.length - 1] as HTMLElement) ?? null;
  }

  describe("notifications — the interval-end toast", function () {
    function notifierWith(
      timer: PomodoroTimer,
      systemAlerts: Array<{
        title: string;
        body: string;
        activate: () => void;
      }> = [],
    ) {
      return createNotifier(timer, {
        windows: () => [win],
        systemAlert: (title, body, onActivate) => {
          systemAlerts.push({ title, body, activate: onActivate });
        },
      });
    }

    it("toasts when focus completes, with the break action", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const notifier = notifierWith(timer);
      try {
        timer.start();
        run(clock, 25); // focus completes → short break auto-starts
        const toast = liveToast(doc);
        assert.isOk(toast, "toast is in the document");
        assert.equal(toast.getAttribute("role"), "status");
        assert.equal(toast.getAttribute("aria-live"), "polite");
        assert.equal(
          toast.querySelector(".flow-toast-title")?.textContent,
          "Focus complete",
        );
        assert.equal(
          toast.querySelector(".flow-toast-body")?.textContent,
          "Nice work. Take a break.",
        );
        const action = toast.querySelector(
          ".flow-toast-action",
        ) as HTMLButtonElement;
        assert.equal(action.textContent, "Take a break");
        assert.equal(
          toast.querySelector(".flow-toast-close")?.getAttribute("aria-label"),
          "Dismiss",
        );
        // The break already auto-started — the action must not restart it.
        const before = timer.getSnapshot();
        action.click();
        const after = timer.getSnapshot();
        assert.equal(after.phase, "shortBreak");
        assert.equal(after.status, "running");
        assert.equal(after.remainingMs, before.remainingMs);
      } finally {
        notifier.dispose();
        timer.dispose();
      }
    });

    it("the break-end action starts focus when auto-start is off", function () {
      const clock = new ManualClock();
      // autoStartFocus defaults to off — the acceptance case.
      const timer = createEngine(clock);
      const notifier = notifierWith(timer);
      try {
        timer.start();
        run(clock, 25); // → short break (auto-started)
        run(clock, 5); // break completes → focus enters paused
        assert.equal(timer.getSnapshot().status, "paused");
        const action = liveToast(doc)?.querySelector(
          ".flow-toast-action",
        ) as HTMLButtonElement;
        assert.equal(action.textContent, "Start focus");
        action.click();
        const snapshot = timer.getSnapshot();
        assert.equal(snapshot.phase, "focus");
        assert.equal(
          snapshot.status,
          "running",
          "the action started the next interval",
        );
      } finally {
        notifier.dispose();
        timer.dispose();
      }
    });

    it("both notification prefs off → nothing shows, nothing fires", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const systemAlerts: Array<{ title: string; body: string }> = [];
      const notifier = notifierWith(timer, systemAlerts);
      try {
        setPref("toastNotifications", false);
        setPref("systemNotifications", false);
        timer.start();
        run(clock, 25);
        assert.isEmpty(doc.querySelectorAll(".flow-toast"));
        assert.isEmpty(systemAlerts);
      } finally {
        notifier.dispose();
        timer.dispose();
      }
    });

    it("the system notification fires and its activation starts focus", function () {
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const systemAlerts: Array<{
        title: string;
        body: string;
        activate: () => void;
      }> = [];
      const notifier = notifierWith(timer, systemAlerts);
      try {
        setPref("toastNotifications", false);
        setPref("systemNotifications", true);
        timer.start();
        run(clock, 25); // → short break
        run(clock, 5); // break over → focus paused
        // Both completions notified: focus-end and break-end.
        assert.lengthOf(systemAlerts, 2);
        assert.equal(systemAlerts[0]!.title, "Focus session complete");
        assert.equal(systemAlerts[1]!.title, "Break finished");
        assert.equal(
          systemAlerts[1]!.body,
          "Ready for the next focus session?",
        );
        systemAlerts[1]!.activate();
        const snapshot = timer.getSnapshot();
        assert.equal(snapshot.phase, "focus");
        assert.equal(snapshot.status, "running");
      } finally {
        notifier.dispose();
        timer.dispose();
      }
    });

    it("the toast auto-dismisses and is replaced by a newer one", async function () {
      const first = showFlowToast({
        win,
        title: "First",
        body: "replaced",
        autoDismissMs: 5000,
      });
      assert.isOk(doc.querySelector(".flow-toast"));
      const second = showFlowToast({
        win,
        title: "Second",
        body: "newer",
        autoDismissMs: 60,
      });
      // One live toast per window — the first is already closing.
      assert.isTrue(first.element.hasAttribute("data-flow-closing"));
      const live = [...document_.querySelectorAll(".flow-toast")].filter(
        (element) => !element.hasAttribute("data-flow-closing"),
      );
      assert.lengthOf(live, 1);
      assert.include(live[0]!.textContent, "Second");

      await new Promise((resolve) => setTimeout(resolve, 60 + 180 + 120));
      assert.isFalse(doc.documentElement!.contains(second.element));
      assert.isEmpty(doc.querySelectorAll(".flow-toast"));
    });
  });

  describe("startup wiring", function () {
    it("exposes the sound service and the notifier on Zotero.Flow", function () {
      const flow = (
        Zotero as unknown as {
          Flow?: {
            api?: {
              sound?: { engine?: unknown };
              notifier?: { dispose?: unknown };
            };
          };
        }
      ).Flow;
      assert.isDefined(flow?.api?.sound, "api.sound");
      assert.isDefined(flow?.api?.notifier, "api.notifier");
      assert.isDefined(flow?.api?.sound?.engine, "the shared engine");
    });
  });
});

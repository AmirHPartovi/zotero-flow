import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import {
  getMixPref,
  getPercentPref,
  getPref,
  getVolumeMapPref,
  setPref,
  setVolumeMapPref,
  type VolumeMap,
} from "../src/store/prefs";
import { createSoundService } from "../src/sound/sound-service";
import {
  MAX_CONCURRENT_SOUNDCAPES,
  SOUNDSCAPES,
} from "../src/sound/soundscapes";
import type { ChimeKind } from "../src/sound/synthesis";
import { getString } from "../src/utils/locale";
import { createTimerPopover } from "../src/ui/popover";
import {
  DEFAULT_SOUNSCAPE_VOLUME,
  QUICK_TOGGLE_IDS,
  type MixerHost,
} from "../src/ui/mixer";

/**
 * FR-4 acceptance suite (#8's second half): the soundscape quick-toggle
 * strip in the timer popover (§2.2) and the mixer view (§2.4) — the
 * sound-card grid with volume sliders and the 3-bar equalizer, the
 * 3-sound cap, the master volume and the "save mix for focus/break"
 * chips.
 *
 * The engine is a recorder (implements MixerHost — no AudioContext, no
 * audio hardware); the popover is driven against the real main window
 * with isolated ManualClock engines. Every production pref mutation is
 * restored.
 */

const MIN = 60_000;
const XHTML_NS = "http://www.w3.org/1999/xhtml";

function createEngine(
  clock: ManualClock,
  raw: Partial<typeof DEFAULT_TIMER_CONFIG> = {},
): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG, ...raw },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

/** The SoundscapeMixer surface as a recorder. */
class RecorderMixer {
  readonly plays: Array<{ id: string; volume: number }> = [];
  readonly stops: string[] = [];
  readonly volumeCalls: Array<{ id: string; volume: number }> = [];
  readonly active: string[] = [];

  play(id: string, volumePercent: number): boolean {
    if (!SOUNDSCAPES.some((def) => def.id === id)) {
      return false;
    }
    if (this.active.includes(id)) {
      this.setVolume(id, volumePercent);
      return true;
    }
    if (this.active.length >= MAX_CONCURRENT_SOUNDCAPES) {
      return false;
    }
    this.active.push(id);
    this.plays.push({ id, volume: volumePercent });
    return true;
  }

  stop(id: string): void {
    const at = this.active.indexOf(id);
    if (at >= 0) {
      this.active.splice(at, 1);
    }
    this.stops.push(id);
  }

  setVolume(id: string, volumePercent: number): void {
    this.volumeCalls.push({ id, volume: volumePercent });
  }

  getActiveIds(): string[] {
    return [...this.active];
  }

  getPlayingCount(): number {
    return this.active.length;
  }

  /** The sound-service surface (remembered mixes on interval switch). */
  applyMix(volumes: VolumeMap): void {
    for (const id of [...this.active]) {
      if (!(id in volumes)) {
        this.stop(id);
      }
    }
    for (const [id, volume] of Object.entries(volumes)) {
      this.play(id, volume);
    }
  }
}

/**
 * The engine surface both the soundscape UI (MixerHost) and the sound
 * service (AlarmEngine) need — one recorder drives both wirings at
 * once in the integration group.
 */
class RecorderHost implements MixerHost {
  refreshCount = 0;
  metronomeRunning = false;
  readonly mixer: RecorderMixer = new RecorderMixer();

  playChime(_kind: ChimeKind): void {}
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
  dispose(): void {}
}

function createXULElement(doc: Document, name: string): Element {
  const factory = (
    doc as Document & {
      createXULElement?: (tag: string) => Element;
    }
  ).createXULElement;
  assert.isFunction(factory, "createXULElement unavailable");
  return factory!.call(doc, name);
}

function keydown(
  win: Window,
  target: Element,
  key: string,
  extra: Record<string, unknown> = {},
): KeyboardEvent {
  const event = new win.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
  target.dispatchEvent(event);
  return event;
}

describe("soundscape mixer UI (FR-4 / #8)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
  });

  // Every test below may flip prefs; restore whatever was there so the
  // later suites see a clean model.
  const PREF_KEYS = ["masterVolume", "muteAll"] as const;
  const savedPrefs: Record<string, unknown> = {};
  let savedSoundVolumes: string;
  let savedMixFocus: string;
  let savedMixBreak: string;

  beforeEach(function () {
    for (const key of PREF_KEYS) {
      savedPrefs[key] = getPref(key);
    }
    savedSoundVolumes = getPref("soundVolumes");
    savedMixFocus = getPref("mixFocus");
    savedMixBreak = getPref("mixBreak");
    setVolumeMapPref("soundVolumes", {});
    setVolumeMapPref("mixFocus", {});
    setVolumeMapPref("mixBreak", {});
    setPref("muteAll", false);
  });

  afterEach(function () {
    for (const key of PREF_KEYS) {
      setPref(key, savedPrefs[key] as never);
    }
    setPref("soundVolumes", savedSoundVolumes as never);
    setPref("mixFocus", savedMixFocus as never);
    setPref("mixBreak", savedMixBreak as never);
  });

  /** An open popover backed by a recorder engine (cleaned via done). */
  function openPopover(
    host: RecorderHost,
    timer: PomodoroTimer,
  ): { panel: HTMLElement; done: () => void } {
    const anchor = createXULElement(doc, "vbox");
    doc.documentElement!.appendChild(anchor);
    const popover = createTimerPopover({ win, timer, engine: host });
    popover.open(anchor);
    const panel = doc.querySelector(".flow-popover") as HTMLElement;
    assert.isOk(panel, "popover panel");
    return {
      panel,
      done: () => {
        popover.destroy();
        anchor.remove();
      },
    };
  }

  function stripButton(panel: HTMLElement, id: string): HTMLButtonElement {
    return panel.querySelector(
      `.flow-strip-toggle[data-flow-sound="${id}"]`,
    ) as HTMLButtonElement;
  }

  function card(
    panel: HTMLElement,
    id: string,
  ): {
    card: HTMLElement;
    tile: HTMLButtonElement;
    slider: HTMLInputElement;
  } {
    const root = panel.querySelector(
      `.flow-mixer-card[data-flow-sound="${id}"]`,
    ) as HTMLElement;
    assert.isOk(root, `card for ${id}`);
    return {
      card: root,
      tile: root.querySelector(".flow-mixer-tile") as HTMLButtonElement,
      slider: root.querySelector(".flow-mixer-volume") as HTMLInputElement,
    };
  }

  /** The mixer chevron click (the popover's view switch). */
  function openMixerPage(panel: HTMLElement): void {
    (panel.querySelector(".flow-strip-mixer") as HTMLElement).click();
    assert.equal(panel.getAttribute("data-flow-view"), "mixer");
  }

  function inputEvent(target: HTMLInputElement): void {
    target.dispatchEvent(new win.Event("input", { bubbles: true }));
  }

  describe("the quick-toggle strip (§2.2)", function () {
    it("renders the four documented toggles, the metronome and mute, plus the mixer chevron", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        const toggles = [
          ...panel.querySelectorAll(".flow-strip-toggle[data-flow-sound]"),
        ] as HTMLButtonElement[];
        assert.lengthOf(toggles, 4, "four mini toggles");
        assert.deepEqual(
          toggles.map((button) => button.getAttribute("data-flow-sound")),
          [...QUICK_TOGGLE_IDS],
        );
        for (const button of toggles) {
          assert.equal(button.getAttribute("aria-pressed"), "false");
          assert.isOk(button.querySelector("svg"), "each toggle has an icon");
        }
        // #69: the metronome and mute-all toggles ride the same strip.
        assert.isOk(
          panel.querySelector(
            '.flow-strip-toggle[data-flow-strip="metronome"]',
          ),
          "the metronome toggle",
        );
        assert.isOk(
          panel.querySelector('.flow-strip-toggle[data-flow-strip="mute"]'),
          "the mute toggle",
        );
        const chevron = panel.querySelector(".flow-strip-mixer");
        assert.isOk(chevron, "the mixer chevron");
        assert.equal(chevron!.getAttribute("data-flow-action"), "mixer");
        // The hairline between the mix and the engine pair: it parts
        // the four sound toggles from the metronome and mute, so the
        // icons' different jobs read at a glance.
        const sep = panel.querySelector(".flow-strip-sep");
        assert.isOk(sep, "the strip's divider");
        assert.equal(
          sep!.previousElementSibling,
          toggles[toggles.length - 1],
          "the divider follows the last sound toggle",
        );
        assert.equal(
          sep!.nextElementSibling?.getAttribute("data-flow-strip"),
          "metronome",
          "the engine pair follows the divider",
        );
      } finally {
        done();
        timer.dispose();
      }
    });

    describe("the metronome and mute-all toggles (#69)", function () {
      const savedMetronome = { value: false as boolean };

      beforeEach(function () {
        savedMetronome.value = Boolean(getPref("metronome"));
        setPref("metronome", false);
      });

      afterEach(function () {
        setPref("metronome", savedMetronome.value);
      });

      function toggle(panel: HTMLElement, name: string): HTMLButtonElement {
        return panel.querySelector(
          `.flow-strip-toggle[data-flow-strip="${name}"]`,
        ) as HTMLButtonElement;
      }

      it("the metronome flips the pref, the pane's truth, and lights only while focus runs", function () {
        const host = new RecorderHost();
        const clock = new ManualClock();
        const timer = createEngine(clock);
        const { panel, done } = openPopover(host, timer);
        try {
          const metronome = toggle(panel, "metronome");
          assert.equal(metronome.getAttribute("aria-pressed"), "false");
          assert.equal(
            metronome.getAttribute("aria-label"),
            getString("strip-metronome-off"),
          );
          assert.isOk(metronome.querySelector(".flow-icon-metronome"));

          metronome.click();
          assert.isTrue(getPref("metronome"), "the pref is on");
          assert.equal(metronome.getAttribute("aria-pressed"), "true");
          assert.equal(
            metronome.getAttribute("aria-label"),
            getString("strip-metronome-on"),
          );
          // Idle: on, but nothing ticks yet — no accent.
          assert.equal(metronome.getAttribute("data-flow-sounding"), "false");

          // A running focus interval: the popover's state pass lights it.
          timer.start();
          clock.advance(1000);
          assert.equal(
            metronome.getAttribute("data-flow-sounding"),
            "true",
            "lit while a focus interval runs",
          );
          // Paused: silent again, the pref unchanged.
          timer.pause();
          clock.advance(1000);
          assert.equal(metronome.getAttribute("data-flow-sounding"), "false");
          assert.equal(metronome.getAttribute("aria-pressed"), "true");
          // Turning it off mid-session flips only the pref.
          metronome.click();
          assert.isFalse(getPref("metronome"));
          assert.equal(metronome.getAttribute("aria-pressed"), "false");
          assert.equal(
            metronome.getAttribute("aria-label"),
            getString("strip-metronome-off"),
          );
        } finally {
          done();
          timer.dispose();
        }
      });

      it("the wired sound service starts and stops the tick from the strip mid-focus (integration)", function () {
        const host = new RecorderHost();
        const clock = new ManualClock();
        const timer = createEngine(clock);
        const service = createSoundService(timer, host);
        const { panel, done } = openPopover(host, timer);
        try {
          const metronome = toggle(panel, "metronome");
          timer.start();
          clock.advance(1000);
          assert.isFalse(host.metronomeRunning, "off by default");

          metronome.click();
          assert.isTrue(host.metronomeRunning, "the tick starts at once");
          assert.equal(metronome.getAttribute("data-flow-sounding"), "true");

          metronome.click();
          assert.isFalse(host.metronomeRunning, "and stops at once");
          assert.equal(metronome.getAttribute("data-flow-sounding"), "false");

          // On again, then the focus completes: the tick follows the engine.
          metronome.click();
          assert.isTrue(host.metronomeRunning);
          clock.advance(25 * MIN); // focus completes → short break
          assert.isFalse(host.metronomeRunning, "no ticking on a break");
          assert.equal(
            metronome.getAttribute("aria-pressed"),
            "true",
            "the pref stays on",
          );
          assert.equal(metronome.getAttribute("data-flow-sounding"), "false");
        } finally {
          done();
          service.dispose();
          timer.dispose();
        }
      });

      it("mute-all silences through the engine, dims the strip and swaps its glyph; unmuting restores", function () {
        const host = new RecorderHost();
        const timer = createEngine(new ManualClock());
        const { panel, done } = openPopover(host, timer);
        try {
          const mute = toggle(panel, "mute");
          const strip = panel.querySelector(".flow-strip") as HTMLElement;
          assert.equal(mute.getAttribute("aria-pressed"), "false");
          assert.equal(
            mute.getAttribute("aria-label"),
            getString("strip-mute"),
          );
          const before = host.refreshCount;
          mute.click();
          assert.isTrue(getPref("muteAll"));
          assert.isAbove(
            host.refreshCount,
            before,
            "the engine re-read its prefs",
          );
          assert.equal(mute.getAttribute("aria-pressed"), "true");
          assert.equal(
            mute.getAttribute("aria-label"),
            getString("strip-unmute"),
          );
          assert.equal(strip.getAttribute("data-flow-muted"), "true");
          assert.isOk(mute.querySelector(".flow-icon-volumeMuted"));
          // No other pref moved.
          assert.equal(getPref("masterVolume"), 70);
          assert.deepEqual(getVolumeMapPref("soundVolumes"), {});

          mute.click();
          assert.isFalse(getPref("muteAll"));
          assert.equal(strip.getAttribute("data-flow-muted"), "false");
          assert.isOk(mute.querySelector(".flow-icon-volume"));
        } finally {
          done();
          timer.dispose();
        }
      });
    });

    it("toggling plays at the default volume, persists and lights up", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        stripButton(panel, "rain").click();
        assert.deepEqual(host.mixer.plays, [
          { id: "rain", volume: DEFAULT_SOUNSCAPE_VOLUME },
        ]);
        assert.deepEqual(getVolumeMapPref("soundVolumes"), {
          rain: DEFAULT_SOUNSCAPE_VOLUME,
        });
        assert.equal(
          stripButton(panel, "rain").getAttribute("aria-pressed"),
          "true",
        );

        stripButton(panel, "rain").click();
        assert.deepEqual(host.mixer.stops, ["rain"]);
        assert.deepEqual(getVolumeMapPref("soundVolumes"), {});
        assert.equal(
          stripButton(panel, "rain").getAttribute("aria-pressed"),
          "false",
        );
      } finally {
        done();
        timer.dispose();
      }
    });

    it("an unknown sound id is refused without side effects", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        // Forge a strip button with an out-of-library id — the click
        // handler must ignore it (no play, no pref write).
        const rogue = doc.createElementNS(XHTML_NS, "button");
        rogue.setAttribute("class", "flow-strip-toggle");
        rogue.setAttribute("data-flow-sound", "orchestra");
        panel.querySelector(".flow-strip")!.appendChild(rogue);
        rogue.click();
        assert.isEmpty(host.mixer.plays);
        assert.deepEqual(getVolumeMapPref("soundVolumes"), {});
      } finally {
        done();
        timer.dispose();
      }
    });

    it("the strip follows engine changes it did not cause", function () {
      const host = new RecorderHost();
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const { panel, done } = openPopover(host, timer);
      try {
        // A remembered mix applied on interval switch happens outside
        // the UI — the strip must catch up on the next engine event.
        host.mixer.play("rain", 40);
        assert.equal(
          stripButton(panel, "rain").getAttribute("aria-pressed"),
          "false",
          "not yet — no engine event since the change",
        );
        timer.start(); // phaseChange → applyState → sync
        assert.equal(
          stripButton(panel, "rain").getAttribute("aria-pressed"),
          "true",
        );
      } finally {
        done();
        timer.dispose();
      }
    });
  });

  describe("the mixer view (§2.4)", function () {
    it("the chevron switches pages; back returns; only one page lives", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        openMixerPage(panel);
        assert.lengthOf(panel.querySelectorAll(".flow-view"), 1);
        assert.isOk(
          panel.querySelector(".flow-view-mixer .flow-mixer-grid"),
          "the mixer page is attached",
        );
        assert.isNotOk(
          panel.querySelector(".flow-task-input"),
          "the timer page is detached",
        );

        (
          panel.querySelector('[data-flow-action="back"]') as HTMLElement
        ).click();
        assert.equal(panel.getAttribute("data-flow-view"), "timer");
        assert.lengthOf(panel.querySelectorAll(".flow-view"), 1);
        assert.isOk(panel.querySelector(".flow-task-input"));
        assert.isNotOk(panel.querySelector(".flow-mixer-grid"));
      } finally {
        done();
        timer.dispose();
      }
    });

    it("the grid carries exactly the ten library sounds", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        openMixerPage(panel);
        const ids = [...panel.querySelectorAll(".flow-mixer-card")].map(
          (element) => element.getAttribute("data-flow-sound"),
        );
        assert.deepEqual(
          ids,
          SOUNDSCAPES.map((def) => def.id),
        );
        for (const element of panel.querySelectorAll(".flow-mixer-card")) {
          assert.isOk(element.querySelector(".flow-mixer-tile"));
          assert.isOk(element.querySelector(".flow-mixer-volume"));
          assert.lengthOf(
            element.querySelectorAll(".flow-eq > span"),
            3,
            "3-bar equalizer",
          );
        }
      } finally {
        done();
        timer.dispose();
      }
    });

    it("a tile toggles its sound; the slider wakes with the live volume", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        openMixerPage(panel);
        const parts = card(panel, "waves");
        assert.isTrue(parts.slider.disabled, "slider off while sound is off");
        parts.tile.click();
        assert.deepEqual(host.mixer.plays, [
          { id: "waves", volume: DEFAULT_SOUNSCAPE_VOLUME },
        ]);
        assert.equal(
          parts.card.getAttribute("data-flow-playing"),
          "true",
          "the equalizer's hook",
        );
        assert.isFalse(parts.slider.disabled);
        assert.equal(parts.slider.value, String(DEFAULT_SOUNSCAPE_VOLUME));

        parts.tile.click();
        assert.deepEqual(host.mixer.stops, ["waves"]);
        assert.equal(parts.card.getAttribute("data-flow-playing"), "false");
        assert.isTrue(parts.slider.disabled);
      } finally {
        done();
        timer.dispose();
      }
    });

    it("slider drags apply live and persist; dragging to 0 turns it off", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        openMixerPage(panel);
        const parts = card(panel, "forest");
        parts.tile.click();
        parts.slider.value = "30";
        inputEvent(parts.slider);
        assert.deepEqual(host.mixer.volumeCalls, [
          { id: "forest", volume: 30 },
        ]);
        assert.deepEqual(getVolumeMapPref("soundVolumes"), { forest: 30 });
        assert.equal(parts.slider.value, "30", "the slider keeps position");

        parts.slider.value = "0";
        inputEvent(parts.slider);
        assert.deepEqual(host.mixer.stops, ["forest"]);
        assert.deepEqual(getVolumeMapPref("soundVolumes"), {});
        assert.isTrue(parts.slider.disabled, "volume 0 = off (pref model)");
      } finally {
        done();
        timer.dispose();
      }
    });

    it("Esc closes the popover from the mixer page; Tab is trapped inside", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        openMixerPage(panel);
        const esc = keydown(win, panel, "Escape");
        assert.isTrue(esc.defaultPrevented);
        assert.isNull(doc.querySelector(".flow-popover"));
      } finally {
        done();
        timer.dispose();
      }

      // The trap, on a fresh popover parked on the mixer page.
      const host2 = new RecorderHost();
      const timer2 = createEngine(new ManualClock());
      const second = openPopover(host2, timer2);
      try {
        openMixerPage(second.panel);
        const focusables = [
          ...second.panel.querySelectorAll<HTMLElement>(
            "button:not([disabled]), input, [tabindex]:not([tabindex='-1'])",
          ),
        ];
        assert.isAbove(focusables.length, 4, "mixer page has focusables");
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        last.focus();
        const tab = keydown(win, last, "Tab");
        assert.isTrue(tab.defaultPrevented, "the trap cancels the wrap");
        assert.equal(doc.activeElement, first, "focus wrapped inside the page");
      } finally {
        second.done();
        timer2.dispose();
      }
    });
  });

  describe("the 3-sound cap (FR-4)", function () {
    it("three playing sounds disable the rest and show the hint", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        for (const id of ["rain", "cafe", "brown"]) {
          stripButton(panel, id).click();
        }
        assert.equal(host.mixer.getPlayingCount(), MAX_CONCURRENT_SOUNDCAPES);

        openMixerPage(panel);
        const hint = panel.querySelector(".flow-mixer-cap-hint") as HTMLElement;
        assert.equal(hint.getAttribute("data-flow-visible"), "true");
        const offCard = card(panel, "waves");
        assert.isTrue(offCard.tile.disabled, "off-card tiles lock at the cap");
        assert.isTrue(offCard.slider.disabled);

        // Stopping one frees a slot immediately.
        card(panel, "rain").tile.click();
        assert.isFalse(offCard.tile.disabled, "a freed slot re-enables");
        assert.equal(hint.getAttribute("data-flow-visible"), "false");
      } finally {
        done();
        timer.dispose();
      }
    });
  });

  describe("master volume (§2.4)", function () {
    it("writes the pref, applies it live and shows the readout", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        openMixerPage(panel);
        const before = host.refreshCount;
        const range = panel.querySelector(
          ".flow-mixer-master-range",
        ) as HTMLInputElement;
        range.value = "85";
        inputEvent(range);
        assert.equal(getPercentPref("masterVolume", 70), 85);
        assert.isAbove(host.refreshCount, before, "live apply");
        assert.equal(
          (panel.querySelector(".flow-mixer-master-value") as HTMLElement)
            .textContent,
          "85%",
        );
      } finally {
        done();
        timer.dispose();
      }
    });

    it("mute-all is reflected (disabled slider, dimmed row)", function () {
      const host = new RecorderHost();
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const { panel, done } = openPopover(host, timer);
      try {
        openMixerPage(panel);
        setPref("muteAll", true);
        // The next engine event re-syncs the open popover.
        timer.start();
        const row = panel.querySelector(".flow-mixer-master") as HTMLElement;
        const range = panel.querySelector(
          ".flow-mixer-master-range",
        ) as HTMLInputElement;
        assert.equal(row.getAttribute("data-flow-muted"), "true");
        assert.isTrue(range.disabled);
      } finally {
        done();
        timer.dispose();
      }
    });
  });

  describe("save-mix chips (§2.4)", function () {
    it("saves the live mix per interval type; empty clears to manual", function () {
      const host = new RecorderHost();
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(host, timer);
      try {
        stripButton(panel, "rain").click();
        openMixerPage(panel);
        const rain = card(panel, "rain");
        const focusChip = panel.querySelector(
          '.flow-mixer-chip[data-flow-mix="focus"]',
        ) as HTMLButtonElement;
        const breakChip = panel.querySelector(
          '.flow-mixer-chip[data-flow-mix="break"]',
        ) as HTMLButtonElement;
        assert.equal(focusChip.getAttribute("data-flow-saved"), "false");

        focusChip.click();
        assert.deepEqual(getMixPref("focus"), { rain: 50 });
        assert.equal(
          focusChip.getAttribute("data-flow-saved"),
          "true",
          "lit while remembered == live",
        );
        assert.equal(breakChip.getAttribute("data-flow-saved"), "false");

        // Changing the live mix unlights the chip.
        rain.slider.value = "70";
        inputEvent(rain.slider);
        assert.equal(focusChip.getAttribute("data-flow-saved"), "false");

        // Saving an empty live mix clears the remembered one.
        rain.tile.click(); // off — the live mix is empty
        focusChip.click();
        assert.deepEqual(getMixPref("focus"), {}, "back to keep-manual");
        assert.equal(focusChip.getAttribute("data-flow-saved"), "true");

        breakChip.click();
        assert.deepEqual(getMixPref("break"), {});
      } finally {
        done();
        timer.dispose();
      }
    });
  });

  describe("interval switch applies the remembered mix (integration)", function () {
    it("the wired service + popover show the applied mix everywhere", function () {
      const host = new RecorderHost();
      const clock = new ManualClock();
      const timer = createEngine(clock);
      const service = createSoundService(timer, host);
      const { panel, done } = openPopover(host, timer);
      try {
        setVolumeMapPref("mixBreak", { rain: 40 });
        timer.start(); // focus — mixFocus empty → keep manual
        assert.isEmpty(host.mixer.plays, "empty remembered mix keeps manual");

        clock.advance(25 * MIN); // focus completes → short break
        assert.deepEqual(
          host.mixer.plays,
          [{ id: "rain", volume: 40 }],
          "the break mix applied",
        );
        assert.deepEqual(
          getVolumeMapPref("soundVolumes"),
          { rain: 40 },
          "the live-mix record stays in lockstep",
        );
        // The popover (open, subscribed to the engine) shows it too.
        assert.equal(
          stripButton(panel, "rain").getAttribute("aria-pressed"),
          "true",
          "the strip lit up",
        );
        openMixerPage(panel);
        assert.equal(
          card(panel, "rain").slider.value,
          "40",
          "the slider shows the applied volume",
        );
        assert.equal(
          (
            panel.querySelector(
              '.flow-mixer-chip[data-flow-mix="break"]',
            ) as HTMLElement
          ).getAttribute("data-flow-saved"),
          "true",
          "the break chip recognizes its own mix",
        );
      } finally {
        done();
        service.dispose();
        timer.dispose();
      }
    });
  });
});

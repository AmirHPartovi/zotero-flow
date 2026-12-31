import type { FluentMessageId } from "../../typings/i10n";
import { SOUNDSCAPES } from "../sound/soundscapes";
import {
  getMixPref,
  getPercentPref,
  getPref,
  getVolumeMapPref,
  setMixPref,
  setPref,
  setVolumeMapPref,
  type MixKind,
  type VolumeMap,
} from "../store/prefs";
import { getString } from "../utils/locale";
import { htmlEl, icon, type IconName } from "./dom";

/**
 * The soundscape UI (FR-4 / issue #8's second half, UI-UX-DESIGN.md
 * §2.2 item 7 + §2.4): the popover's quick-toggle strip and the mixer
 * view — a grid of sound cards (40 px icon tile + name + volume
 * slider), a 3-bar equalizer on playing sounds, the master volume
 * pinned at the bottom and the "save mix for focus/break" chips.
 *
 * All audio flows through the injected `MixerHost` — the production
 * `SoundEngine` satisfies it structurally, and the acceptance suite
 * drives the exact same wiring through a recorder (no AudioContext).
 *
 * The `soundVolumes` pref is the single record of the live mix: every
 * state change here (toggle, slider) and in sound-service.ts (an
 * interval switch applying a remembered mix) writes it back, so the
 * strip and the sliders always reflect what is actually audible.
 */

/** FR-4: at most 3 simultaneous sounds (mirrors the mixer engine). */
const MAX_SOUNDS = 3;

/** Volume a sound starts at when enabled without a remembered value. */
export const DEFAULT_SOUNSCAPE_VOLUME = 50;

/** The strip's four quick toggles (§2.2 item 7). */
export const QUICK_TOGGLE_IDS: readonly string[] = [
  "rain",
  "cafe",
  "fireplace",
  "brown",
];

/** Fluent label key per library id. */
const SOUND_LABEL_KEY: Record<string, FluentMessageId> = {
  rain: "sound-rain",
  brown: "sound-brown",
  pink: "sound-pink",
  cafe: "sound-cafe",
  fireplace: "sound-fireplace",
  forest: "sound-forest",
  waves: "sound-waves",
  wind: "sound-wind",
  crickets: "sound-crickets",
  keyboard: "sound-keyboard",
};

/** Icon per library id (src/ui/dom.ts carries the glyphs). */
const SOUND_ICON: Record<string, IconName> = {
  rain: "rain",
  brown: "brown",
  pink: "pink",
  cafe: "cafe",
  fireplace: "fireplace",
  forest: "forest",
  waves: "waves",
  wind: "wind",
  crickets: "crickets",
  keyboard: "keyboard",
};

/**
 * The mixer surface the strip and the panel drive — the
 * `SoundscapeMixer` shape (src/sound/soundscapes.ts).
 */
export interface MixerSurface {
  play(id: string, volumePercent: number): boolean;
  stop(id: string): void;
  setVolume(id: string, volumePercent: number): void;
  getActiveIds(): string[];
  getPlayingCount(): number;
}

/**
 * The engine surface the soundscape UI needs. `SoundEngine` satisfies
 * it structurally; tests substitute a recorder.
 */
export interface MixerHost {
  readonly mixer: MixerSurface | null;
  refreshFromPrefs(): void;
}

export interface SoundscapeUI {
  /** The timer-view quick-toggle strip (§2.2 item 7). */
  readonly strip: HTMLElement;
  /** The mixer view (§2.4) — the popover's second page. */
  readonly view: HTMLElement;
  /** Toggle one sound on/off (strip buttons and card tiles). */
  toggleSound: (id: string) => void;
  /** Reflect the engine's live state (call on open & engine events). */
  sync: () => void;
}

/** Clamp a user-facing volume to 1–100 (0 means "off", handled by stop). */
function clampVolume(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_SOUNSCAPE_VOLUME;
  }
  return Math.min(100, Math.max(1, Math.round(value)));
}

/** Deep equality for volume maps (the chips' "saved" state). */
function mixEquals(a: VolumeMap, b: VolumeMap): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  return aKeys.every((key) => a[key] === b[key]);
}

/**
 * Build the soundscape strip and the mixer view. Pure DOM + prefs +
 * the injected engine — no Zotero APIs — so the same code runs in
 * production and in the acceptance suite.
 *
 * `metronomeSounding` says whether the metronome is ticking right now
 * (the popover passes the pref *and* a running focus interval — the
 * sound service's own rule); without it the pref alone decides.
 */
export function createSoundscapeUI(options: {
  doc: Document;
  engine: MixerHost | null;
  metronomeSounding?: () => boolean;
}): SoundscapeUI {
  const { doc, engine, metronomeSounding } = options;
  const mixer = engine?.mixer ?? null;

  function labelFor(id: string): string {
    const key = SOUND_LABEL_KEY[id];
    return key ? getString(key) : id;
  }

  // ------------------------------------------------------------------
  // Strip (§2.2 item 7): 4 mini toggles, the metronome and mute-all
  // (#69), then the mixer chevron
  // ------------------------------------------------------------------

  const stripButtons = new Map<string, HTMLButtonElement>();
  const strip = htmlEl(doc, "div", {
    class: "flow-strip",
    role: "group",
    "aria-label": getString("strip-label"),
  });
  if (!mixer) {
    // No AudioContext in this Zotero (spike #4 fallback): the strip is
    // the only soundscape surface here, so it hides entirely.
    strip.setAttribute("data-flow-audio", "off");
  }
  for (const id of QUICK_TOGGLE_IDS) {
    const label = labelFor(id);
    const button = htmlEl(doc, "button", {
      class: "flow-strip-toggle",
      type: "button",
      "aria-pressed": "false",
      "aria-label": label,
      title: label,
      "data-flow-sound": id,
    });
    button.append(icon(doc, SOUND_ICON[id] ?? "volume", 16));
    stripButtons.set(id, button);
    strip.append(button);
  }
  // The strip's two halves (#69): the four sound toggles, then a
  // hairline before the engine pair — the toggles are a mix, the pair
  // (the metronome and mute-all) is the engine's clock and its
  // silence, and the divider lets the eye read the split before the
  // tooltips do.
  strip.append(
    htmlEl(doc, "span", { class: "flow-strip-sep", "aria-hidden": "true" }),
  );
  // The metronome and mute-all toggles (#69): two prefs that used to
  // live only in the pane, now one click away mid-session. Both write
  // prefs alone — the single truth the sound service and the engine
  // already observe — and work whether the timer is idle, running or
  // paused.
  const metronomeButton = htmlEl(doc, "button", {
    class: "flow-strip-toggle flow-strip-metronome",
    type: "button",
    "aria-pressed": "false",
    "data-flow-strip": "metronome",
  });
  metronomeButton.append(icon(doc, "metronome", 16));
  const muteButton = htmlEl(doc, "button", {
    class: "flow-strip-toggle flow-strip-mute",
    type: "button",
    "aria-pressed": "false",
    "data-flow-strip": "mute",
  });
  muteButton.append(icon(doc, "volume", 16));
  strip.append(metronomeButton, muteButton);
  const mixerChevron = htmlEl(doc, "button", {
    class: "flow-strip-mixer",
    type: "button",
    "aria-label": getString("mixer-title"),
    title: getString("mixer-title"),
    // View switching is the popover's domain — it delegates this
    // action in its own click handler.
    "data-flow-action": "mixer",
  });
  mixerChevron.append(icon(doc, "chevronRight", 16));
  strip.append(mixerChevron);

  strip.addEventListener("click", (event) => {
    const hit = (event.target as Element).closest("[data-flow-strip]");
    const toggle = hit?.getAttribute("data-flow-strip");
    if (toggle === "metronome") {
      setPref("metronome", !getPref("metronome"));
      sync();
      return;
    }
    if (toggle === "mute") {
      setPref("muteAll", !getPref("muteAll"));
      // Live apply — in production the engine's own pref observer also
      // fires; the direct call keeps injected engines honest too.
      engine?.refreshFromPrefs();
      sync();
      return;
    }
    const id = (event.target as Element)
      .closest("[data-flow-sound]")
      ?.getAttribute("data-flow-sound");
    if (id) {
      toggleSound(id);
    }
  });

  // ------------------------------------------------------------------
  // Mixer view (§2.4): header, sound-card grid, master, chips
  // ------------------------------------------------------------------

  const view = htmlEl(doc, "div", { class: "flow-view flow-view-mixer" });

  const backButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost",
    type: "button",
    title: getString("mixer-back"),
    "aria-label": getString("mixer-back"),
    "data-flow-action": "back",
  });
  backButton.append(icon(doc, "chevronLeft", 16));
  const closeButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost",
    type: "button",
    title: getString("control-close"),
    "aria-label": getString("control-close"),
    "data-flow-action": "close",
  });
  closeButton.append(icon(doc, "close", 16));
  view.append(
    htmlEl(
      doc,
      "div",
      { class: "flow-popover-header" },
      backButton,
      htmlEl(
        doc,
        "div",
        { class: "flow-popover-title" },
        getString("mixer-title"),
      ),
      closeButton,
    ),
  );

  interface CardParts {
    card: HTMLElement;
    tile: HTMLButtonElement;
    slider: HTMLInputElement;
  }
  const cards = new Map<string, CardParts>();
  const grid = htmlEl(doc, "div", { class: "flow-mixer-grid" });
  for (const def of SOUNDSCAPES) {
    const label = labelFor(def.id);
    const tile = htmlEl(doc, "button", {
      class: "flow-mixer-tile",
      type: "button",
      "aria-pressed": "false",
      "aria-label": label,
      title: label,
      "data-flow-sound": def.id,
    });
    tile.append(icon(doc, SOUND_ICON[def.id] ?? "volume", 22));
    const eq = htmlEl(
      doc,
      "span",
      { class: "flow-eq", "aria-hidden": "true" },
      htmlEl(doc, "span"),
      htmlEl(doc, "span"),
      htmlEl(doc, "span"),
    );
    const meta = htmlEl(
      doc,
      "div",
      { class: "flow-mixer-meta" },
      htmlEl(doc, "div", { class: "flow-mixer-name" }, label),
      eq,
    );
    const slider = htmlEl(doc, "input", {
      class: "flow-mixer-volume",
      type: "range",
      min: "0",
      max: "100",
      step: "1",
      value: String(DEFAULT_SOUNSCAPE_VOLUME),
      "aria-label": getString("sound-volume-label", {
        args: { name: label },
      }),
      "data-flow-sound": def.id,
    }) as HTMLInputElement;
    const card = htmlEl(
      doc,
      "div",
      {
        class: "flow-mixer-card",
        "data-flow-playing": "false",
        "data-flow-sound": def.id,
      },
      tile,
      meta,
      slider,
    );
    cards.set(def.id, { card, tile, slider });
    grid.append(card);
  }
  view.append(grid);

  const capHint = htmlEl(
    doc,
    "div",
    { class: "flow-mixer-cap-hint", "data-flow-visible": "false" },
    getString("mixer-cap-hint"),
  );
  view.append(capHint);

  // "Save mix for focus/break" chips (§2.4) — a chip is lit while the
  // remembered mix equals the live one; saving an empty live mix
  // clears the remembered one (back to "keep manual").
  const chips = new Map<MixKind, HTMLButtonElement>();
  const chipRow = htmlEl(doc, "div", { class: "flow-mixer-chips" });
  for (const kind of ["focus", "break"] as MixKind[]) {
    const chip = htmlEl(doc, "button", {
      class: "flow-mixer-chip",
      type: "button",
      "data-flow-mix": kind,
      "data-flow-saved": "false",
    });
    chip.textContent = getString(
      kind === "focus" ? "mixer-save-focus" : "mixer-save-break",
    );
    chips.set(kind, chip);
    chipRow.append(chip);
  }
  view.append(chipRow);

  // Master volume, pinned at the bottom (§2.4).
  const masterRange = htmlEl(doc, "input", {
    class: "flow-mixer-master-range",
    type: "range",
    min: "0",
    max: "100",
    step: "1",
    value: String(getPercentPref("masterVolume", 70)),
    "aria-label": getString("mixer-master"),
  }) as HTMLInputElement;
  const masterValue = htmlEl(doc, "span", {
    class: "flow-mixer-master-value",
  });
  const masterRow = htmlEl(
    doc,
    "div",
    { class: "flow-mixer-master" },
    icon(doc, "volume", 16),
    htmlEl(
      doc,
      "span",
      { class: "flow-mixer-master-label" },
      getString("mixer-master"),
    ),
    masterRange,
    masterValue,
  );
  view.append(masterRow);

  // ------------------------------------------------------------------
  // Events (self-contained; view switches ride the popover's
  // data-flow-action delegation)
  // ------------------------------------------------------------------

  view.addEventListener("click", (event) => {
    // Only the tile toggles — slider clicks must never toggle.
    const tile = (event.target as Element).closest(".flow-mixer-tile");
    const id = tile?.getAttribute("data-flow-sound");
    if (tile && id) {
      toggleSound(id);
    }
  });

  view.addEventListener("input", (event) => {
    const target = event.target as Element;
    if (target.classList.contains("flow-mixer-volume")) {
      const id = target.getAttribute("data-flow-sound");
      if (id) {
        setLiveVolume(id, (target as HTMLInputElement).value);
      }
      return;
    }
    if (target.classList.contains("flow-mixer-master-range")) {
      setMasterVolume((target as HTMLInputElement).value);
    }
  });

  chipRow.addEventListener("click", (event) => {
    const kind = (event.target as Element)
      .closest("[data-flow-mix]")
      ?.getAttribute("data-flow-mix");
    if (kind === "focus" || kind === "break") {
      setMixPref(kind, getVolumeMapPref("soundVolumes"));
      sync();
    }
  });

  // ------------------------------------------------------------------
  // Actions
  // ------------------------------------------------------------------

  function toggleSound(id: string): void {
    if (!mixer || !SOUND_LABEL_KEY[id]) {
      return;
    }
    const volumes = getVolumeMapPref("soundVolumes");
    if (mixer.getActiveIds().includes(id)) {
      mixer.stop(id);
      delete volumes[id];
      setVolumeMapPref("soundVolumes", volumes);
    } else {
      const volume = clampVolume(volumes[id] ?? DEFAULT_SOUNSCAPE_VOLUME);
      if (!mixer.play(id, volume)) {
        // The 3-sound cap refused it — the hint shows, nothing else
        // changes (FR-4).
        sync();
        return;
      }
      volumes[id] = volume;
      setVolumeMapPref("soundVolumes", volumes);
    }
    sync();
  }

  function setLiveVolume(id: string, rawValue: string): void {
    if (!mixer) {
      return;
    }
    const value = Math.round(Number(rawValue));
    if (!Number.isFinite(value)) {
      return;
    }
    const volumes = getVolumeMapPref("soundVolumes");
    if (value <= 0) {
      // A sound is "on" when its volume is > 0 (the pref model) —
      // dragging to the floor turns it off.
      mixer.stop(id);
      delete volumes[id];
    } else {
      mixer.setVolume(id, value);
      volumes[id] = Math.min(100, value);
    }
    setVolumeMapPref("soundVolumes", volumes);
    sync();
  }

  function setMasterVolume(rawValue: string): void {
    const value = Math.round(Number(rawValue));
    if (!Number.isFinite(value)) {
      return;
    }
    setPref("masterVolume", Math.min(100, Math.max(0, value)));
    // Live apply — in production the engine's own pref observer also
    // fires; the direct call keeps injected engines honest too.
    engine?.refreshFromPrefs();
    const master = getPercentPref("masterVolume", 70);
    masterValue.textContent = `${master}%`;
  }

  // ------------------------------------------------------------------
  // Sync — one pass over every surface (cheap; rides the 1 Hz tick)
  // ------------------------------------------------------------------

  function sync(): void {
    const active = mixer ? mixer.getActiveIds() : [];
    const atCap = mixer ? mixer.getPlayingCount() >= MAX_SOUNDS : false;

    for (const [id, button] of stripButtons) {
      button.setAttribute("aria-pressed", String(active.includes(id)));
    }

    const volumes = getVolumeMapPref("soundVolumes");
    for (const [id, parts] of cards) {
      const on = active.includes(id);
      parts.card.setAttribute("data-flow-playing", String(on));
      parts.tile.setAttribute("aria-pressed", String(on));
      const blocked = !on && atCap;
      parts.tile.disabled = blocked;
      parts.slider.disabled = !on || blocked;
      parts.slider.value = String(
        on
          ? clampVolume(volumes[id] ?? DEFAULT_SOUNSCAPE_VOLUME)
          : DEFAULT_SOUNSCAPE_VOLUME,
      );
    }

    capHint.setAttribute("data-flow-visible", String(atCap));

    const muted = Boolean(getPref("muteAll"));
    masterRow.setAttribute("data-flow-muted", String(muted));
    masterRange.disabled = muted;

    // The metronome and mute toggles (#69). The metronome's pressed
    // state is the pref — what the click flips — while it lights up
    // (data-flow-sounding) only while ticks really sound: the pref and
    // a running focus interval, the sound service's own rule.
    const metronomePref = Boolean(getPref("metronome"));
    const sounding = metronomePref && (metronomeSounding?.() ?? true);
    metronomeButton.setAttribute("aria-pressed", String(metronomePref));
    metronomeButton.setAttribute("data-flow-sounding", String(sounding));
    const metronomeLabel = getString(
      metronomePref ? "strip-metronome-on" : "strip-metronome-off",
    );
    metronomeButton.setAttribute("aria-label", metronomeLabel);
    metronomeButton.title = metronomeLabel;
    muteButton.setAttribute("aria-pressed", String(muted));
    const muteLabel = getString(muted ? "strip-unmute" : "strip-mute");
    muteButton.setAttribute("aria-label", muteLabel);
    muteButton.title = muteLabel;
    muteButton.replaceChildren(icon(doc, muted ? "volumeMuted" : "volume", 16));
    strip.setAttribute("data-flow-muted", String(muted));
    const master = getPercentPref("masterVolume", 70);
    if (doc.activeElement !== masterRange) {
      masterRange.value = String(master);
    }
    masterValue.textContent = `${master}%`;

    const live = getVolumeMapPref("soundVolumes");
    for (const [kind, chip] of chips) {
      chip.setAttribute(
        "data-flow-saved",
        String(mixEquals(getMixPref(kind), live)),
      );
    }
  }

  return {
    strip,
    view,
    toggleSound,
    sync: () => {
      sync();
    },
  };
}

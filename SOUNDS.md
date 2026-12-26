# Sounds

Every sound in Zotero Flow is **synthesized at runtime** — there are no
bundled audio files, nothing to license, and nothing to download. This
document records what each sound is made of (the "attribution" a bundled
library would need, replaced by technique notes) and the issue #4 spike
outcome that made the approach possible.

## Why synthesis (issue #4 spike outcome)

The Phase 1 spike set out to verify audio playback inside Zotero's
chrome-privileged plugin context, with a fallback chain
(`HTMLAudioElement` → `AudioContext.decodeAudioData` → sound-less
notifications). The verified result:

- **WebAudio `AudioContext` works** in the plugin sandbox (resolved via
  the toolkit's global lookup, which falls back to the main window's
  constructor). The path is proven by `test/sound-engine.test.ts`, which
  runs inside a live Zotero on every CI smoke run.
- Since playback is sample-accurate WebAudio anyway, generating the
  samples in code removed the last dependency on binary assets:
  - **zero licensing surface** — no CC0 sourcing, no attribution file
    to keep in sync, no per-file size budget;
  - **perfectly seamless loops by construction** (equal-power crossfade
    at the loop point, `makeLoopable` in `src/sound/synthesis.ts`);
  - a smaller XPI and lazy memory use (a soundscape buffer exists only
    while that sound plays, ~4 MB per active channel at 48 kHz).

If a future Zotero drops AudioContext support, the engine degrades to a
silent no-op (`SoundEngine.isAvailable() === false`) and notifications
still fire — the documented fallback in
[ARCHITECTURE §7](docs/ARCHITECTURE.md#7-known-risks--spikes).

## Interval chimes (FR-3)

| Chime | Technique | Character |
|---|---|---|
| `bell` | Additive strike: D5 fundamental + octave + two inharmonic partials (2.76×, 5.4×), exponential decays, 3.2 s | calm tubular bell |
| `chime` | Three-note ascending arpeggio (E5 → G5 → B5), soft sine pairs, 0.18 s stagger | gentle wind chime |
| `digital` | Two band-limited square blips (A5, E6), 90 ms each with 10 ms edges | soft, modern |
| `woodblock` | Damped 820 Hz knock + 410 Hz thump + 20 ms band-passed noise breath | dry, wooden |
| `none` | — | silence |

End-of-focus and end-of-break chimes are configured separately
(`chimeFocus`, `chimeBreak`); each plays through the chime gain
(`chimeVolume`) under the master volume.

## Metronome (FR-3)

A 1 Hz lookahead scheduler (`setInterval` window scheduling ticks
against `AudioContext.currentTime`, so ticks never drift). The tick is
a 2 kHz damped click with a band-passed noise transient, kept
deliberately dry and quiet.

## Soundscapes (FR-4) — free in v1

All loops are seeded (`mulberry32`, seed derived from the sound id), so
a given sound always sounds identical. Base layers are noise generators
(white / brown / pink) shaped by one-pole filters and envelopes.

| Sound | Layers |
|---|---|
| `rain` | white noise band 320 Hz–5.5 kHz with slow swells + brown-noise rumble at 220 Hz |
| `brown` | brown noise low-passed at 1 kHz |
| `pink` | pink noise low-passed at 6 kHz |
| `cafe` | two pink-noise murmur beds (240 Hz–1.4 kHz, ≤700 Hz) + sparse resonant cup clinks |
| `fireplace` | brown-noise bed ≤ 480 Hz with swell + random short noise crackles |
| `forest` | pink-noise wind ≤ 700 kHz with gust envelope + occasional multi-note descending bird chirps |
| `waves` | brown-noise swell body ≤ 850 Hz + foam hiss gated by the swell envelope |
| `wind` | steady pink bed ≤ 500 Hz + gusting band 400 Hz–1.8 kHz |
| `crickets` | two chirping individuals (4.3 kHz & 3.7 kHz pulse trains) over a dark bed |
| `keyboard` | typing bursts (band-passed clicks + key "thock" partials) over a faint room tone |

The mixer plays up to **3 sounds simultaneously** with per-sound volume
(square-law perceptual curve), a 300 ms crossfade on start/stop, and
**auto-duck of −12 dB** on the whole soundscape bus while a chime rings.

## Prefs

See [ARCHITECTURE §4](docs/ARCHITECTURE.md#4-data-model): `chimeFocus`,
`chimeBreak`, `chimeVolume`, `metronome`, `metronomeVolume`, `muteAll`,
`masterVolume`, `soundVolumes`, `mixFocus`, `mixBreak`,
`duckingEnabled`.

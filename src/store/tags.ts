import { getPref, setPref } from "./prefs";
import type { SessionRecord } from "./session-store";

/**
 * Session tags with color coding (FR-9 / #14): a small vocabulary of
 * color-dot tags (Reading / Writing / Review / Admin by default) that
 * organizes the log and later drives the statistics chart's color
 * coding (FR-12) and a CSV column (FR-13).
 *
 * The tag → color mapping is a pref (`tagColors`, a JSON object) — the
 * contract every downstream consumer reads. The pure helpers here
 * (`parseTagColors`, `resolveTagColor`, `collectTagSuggestions`) carry
 * the logic and are unit-tested directly; the pref read degrades to
 * the default palette on any corruption, exactly like every other
 * pref path (ARCHITECTURE §4).
 */

/**
 * The default palette — one accent hue per activity, never the only
 * carrier of meaning (names always ride along, §5 accessibility):
 * Reading ember, Writing violet, Review teal, Admin amber.
 */
export const DEFAULT_TAG_COLORS: Record<string, string> = {
  Reading: "#FF5A36",
  Writing: "#7C6BFF",
  Review: "#2FB8A8",
  Admin: "#F5A623",
};

/** The JSON literal seeded in `addon/prefs.js` (the model's mirror). */
export const DEFAULT_TAG_COLORS_JSON = JSON.stringify(DEFAULT_TAG_COLORS);

/**
 * Parse a `tagColors` pref value (JSON object of tag → hex). Anything
 * unreadable — missing keys, wrong types, invalid hex values — degrades
 * to the default palette, the same never-poison-the-model rule every
 * pref reader follows.
 */
export function parseTagColors(raw: unknown): Record<string, string> {
  const text = typeof raw === "string" ? raw : "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...DEFAULT_TAG_COLORS };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ...DEFAULT_TAG_COLORS };
  }
  const colors: Record<string, string> = {};
  for (const [tag, value] of Object.entries(
    parsed as Record<string, unknown>,
  )) {
    if (
      tag.trim() !== "" &&
      typeof value === "string" &&
      /^#[0-9a-fA-F]{6}$/.test(value)
    ) {
      colors[tag.trim()] = value;
    }
  }
  return colors;
}

/**
 * The tag → color mapping (the FR-12/FR-13 contract): the pref is the
 * source of truth, seeded with the default palette; a corrupt or
 * hand-mangled value falls back to the defaults, never to an error.
 */
export function readTagColors(): Record<string, string> {
  return parseTagColors(getPref("tagColors"));
}

/**
 * A tag's color — case-insensitive exact match against the mapping;
 * `null` for unknown tags (they render the neutral dot: color never
 * carries meaning alone, the name always rides along).
 */
export function resolveTagColor(
  tag: string,
  colors: Record<string, string>,
): string | null {
  const direct = colors[tag];
  if (direct !== undefined) {
    return direct;
  }
  const needle = tag.toLocaleLowerCase();
  for (const [name, color] of Object.entries(colors)) {
    if (name.toLocaleLowerCase() === needle) {
      return color;
    }
  }
  return null;
}

/** Trim, de-duplicate (case-preserving, first occurrence wins). */
export function normalizeTags(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of raw) {
    const name = tag.trim();
    if (name === "") {
      continue;
    }
    const key = name.toLocaleLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(name);
    }
  }
  return tags;
}

/**
 * Recently used session tags, derived from the log (never a stored
 * counter — the same honesty rule as the streaks): most recent first,
 * ties by frequency, capped at `limit`, never including `exclude`.
 */
export function collectTagSuggestions(
  records: readonly SessionRecord[],
  limit: number,
  exclude: readonly string[] = [],
): string[] {
  const excluded = new Set(
    exclude.map((tag) => tag.trim().toLocaleLowerCase()),
  );
  /** key → { lastAt, count, spelling } */
  const stats = new Map<
    string,
    { lastAt: number; count: number; spelling: string }
  >();
  for (const record of records) {
    const started = Date.parse(record.startedAt);
    for (const tag of record.tags) {
      const name = tag.trim();
      if (name === "") {
        continue;
      }
      const key = name.toLocaleLowerCase();
      if (excluded.has(key)) {
        continue;
      }
      const entry = stats.get(key);
      if (entry) {
        entry.count += 1;
        if (Number.isFinite(started) && started > entry.lastAt) {
          entry.lastAt = started;
        }
      } else {
        stats.set(key, {
          lastAt: Number.isFinite(started) ? started : 0,
          count: 1,
          spelling: name, // the first spelling seen wins
        });
      }
    }
  }
  return [...stats.entries()]
    .sort((a, b) => b[1].lastAt - a[1].lastAt || b[1].count - a[1].count)
    .slice(0, Math.max(0, limit))
    .map(([, entry]) => entry.spelling);
}

// ---------------------------------------------------------------------
// Automatic colors & the palette's writer (FR-9 / #65, #68)
// ---------------------------------------------------------------------

/** Write the palette back to the `tagColors` pref (the manager's pen). */
export function writeTagColors(colors: Record<string, string>): void {
  setPref("tagColors", JSON.stringify(colors));
}

/** A `#rrggbb` color's hue in degrees (NaN when unparseable). */
function hueOf(hex: string): number {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
    return Number.NaN;
  }
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) {
    return 0;
  }
  const hue =
    max === r
      ? ((g - b) / delta) % 6
      : max === g
        ? (b - r) / delta + 2
        : (r - g) / delta + 4;
  return (((hue * 60) % 360) + 360) % 360;
}

/** The shorter arc between two hues, in degrees (0–180). */
function hueDistance(a: number, b: number): number {
  const raw = Math.abs(a - b) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const sector = ((((hue % 360) + 360) % 360) / 60) % 6;
  const x = chroma * (1 - Math.abs((sector % 2) - 1));
  const [r, g, b] =
    sector < 1
      ? [chroma, x, 0]
      : sector < 2
        ? [x, chroma, 0]
        : sector < 3
          ? [0, chroma, x]
          : sector < 4
            ? [0, x, chroma]
            : sector < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const m = lightness - chroma / 2;
  const channel = (value: number): string =>
    Math.round((value + m) * 255)
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/**
 * A tag's automatic color (#65): a stable hue hashed from the name
 * (the same tag always gets the same color, on every surface), steered
 * away from the hues the palette already uses so two tags never look
 * alike, at a fixed saturation and lightness that stay legible on the
 * dark and the light theme. The palette decides first; this is what a
 * tag gets when it has no entry yet.
 */
export function pickAutoColor(
  tag: string,
  colors: Record<string, string>,
): string {
  let hash = 0x811c9dc5;
  for (const char of tag.trim().toLocaleLowerCase()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const used = Object.values(colors)
    .map(hueOf)
    .filter((hue) => Number.isFinite(hue));
  let hue = hash % 360;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (!used.some((other) => hueDistance(other, hue) < 24)) {
      break;
    }
    hue = (hue + 37) % 360; // a coprime step: the walk never cycles early
  }
  return hslToHex(hue, 0.62, 0.58);
}

/**
 * The color a tag is shown in, everywhere (#65 / #68): its palette
 * entry when it has one, its automatic color otherwise. Untagged is
 * the caller's business — every named tag has a color.
 */
export function colorForTag(
  tag: string,
  colors: Record<string, string>,
): string {
  return resolveTagColor(tag, colors) ?? pickAutoColor(tag, colors);
}

/**
 * Give every tag a palette entry (#65): a tag the palette does not
 * name is written in with its automatic color, so it shows up in the
 * tag manager and keeps that color across restarts. Returns whether
 * the pref changed; nothing is written when every tag is already known.
 */
export function ensureTagColors(tags: readonly string[]): boolean {
  const colors = readTagColors();
  let changed = false;
  for (const raw of tags) {
    const tag = raw.trim();
    if (tag === "" || resolveTagColor(tag, colors) !== null) {
      continue;
    }
    colors[tag] = pickAutoColor(tag, colors);
    changed = true;
  }
  if (changed) {
    writeTagColors(colors);
  }
  return changed;
}

// ---------------------------------------------------------------------
// The global tag list (FR-9 / the tag manager page)
// ---------------------------------------------------------------------

/**
 * How many logged sessions carry each tag: any spelling is one tag
 * (keyed lower-case), the first spelling seen names it. Derived from
 * the records exactly like the suggestions — never a stored counter.
 */
export type TagUsage = Map<string, { spelling: string; count: number }>;

/** A tag as the manager lists it: its name, the sessions wearing it, its color. */
export interface TagEntry {
  name: string;
  /** Logged sessions carrying the tag, any spelling (0 when unused). */
  count: number;
  color: string;
}

/** Count the log's tags — one record, one count per tag. */
export function countTagUsage(records: readonly SessionRecord[]): TagUsage {
  const usage: TagUsage = new Map();
  for (const record of records) {
    for (const tag of normalizeTags(record.tags)) {
      const key = tag.toLocaleLowerCase();
      const entry = usage.get(key);
      if (entry) {
        entry.count += 1;
      } else {
        usage.set(key, { spelling: tag, count: 1 });
      }
    }
  }
  return usage;
}

/**
 * The global tag list: every palette tag with its logged count, plus
 * every tag the log carries that the palette does not name yet (a
 * legacy or restored session's tag), colored the way every surface
 * colors it. Name-sorted; the palette's spelling wins for a known tag,
 * so the list and the chart can never disagree about what a tag is.
 */
export function listTagEntries(
  colors: Record<string, string>,
  usage: ReadonlyMap<string, { spelling: string; count: number }>,
): TagEntry[] {
  const entries: TagEntry[] = [];
  const known = new Set<string>();
  for (const [name, color] of Object.entries(colors)) {
    const key = name.trim().toLocaleLowerCase();
    known.add(key);
    entries.push({ name, color, count: usage.get(key)?.count ?? 0 });
  }
  for (const [key, { spelling, count }] of usage) {
    if (!known.has(key)) {
      entries.push({
        name: spelling,
        color: colorForTag(spelling, colors),
        count,
      });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

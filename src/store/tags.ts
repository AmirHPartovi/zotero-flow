import { getPref } from "./prefs";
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

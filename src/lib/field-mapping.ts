/**
 * Field mapping — per-field rules that govern how autofill writes metadata.
 *
 * For each fillable field the DJ chooses:
 *   - a fill mode: only fill blanks, always overwrite, or never touch it
 *   - which sources are allowed + in what priority order (first source that
 *     returns a value wins)
 *
 * Right now Spotify is the only wired source, so the source list is mostly
 * future-proofing — but the *mode* is the immediately useful knob ("don't
 * clobber genres I've hand-curated, but do fill the empty ones").
 *
 * Persisted inside settings.json under `fieldMapping` (see settings.ts).
 */

export type AutofillSource = "spotify" | "discogs" | "musicbrainz";

export type FillMode = "empty-only" | "overwrite" | "skip";

/** Fields autofill can populate. Kept narrow on purpose — these are the
 *  ones external sources reliably return. */
export type FillableField = "year" | "genre" | "album";

export type FieldRule = {
  mode: FillMode;
  /** Allowed sources in priority order. Empty = field effectively skipped. */
  sources: AutofillSource[];
};

export type FieldMapping = Record<FillableField, FieldRule>;

export const FILLABLE_FIELDS: FillableField[] = ["year", "genre", "album"];

export const ALL_SOURCES: AutofillSource[] = [
  "spotify",
  "discogs",
  "musicbrainz",
];

/** Sources we actually have wired up today. */
export const ENABLED_SOURCES: AutofillSource[] = [
  "spotify",
  "discogs",
  "musicbrainz",
];

export function sourceLabel(s: AutofillSource): string {
  return { spotify: "Spotify", discogs: "Discogs", musicbrainz: "MusicBrainz" }[
    s
  ];
}

export function defaultFieldMapping(): FieldMapping {
  // Spotify first (fast, reliable years), Discogs second (best DJ genres).
  // MusicBrainz is wired up but off by default — enable it in Settings.
  const sources: AutofillSource[] = ["spotify", "discogs"];
  return {
    // Year is safe to fill broadly — there's one right answer.
    year: { mode: "empty-only", sources: [...sources] },
    // Genre is opinionated; default to not clobbering the DJ's own taxonomy.
    genre: { mode: "empty-only", sources: [...sources] },
    // Album rarely needs touching; off by default.
    album: { mode: "skip", sources: [...sources] },
  };
}

export function fieldLabel(f: FillableField): string {
  return { year: "Year", genre: "Genre", album: "Album" }[f];
}

export function modeLabel(m: FillMode): string {
  return {
    "empty-only": "Fill blanks only",
    overwrite: "Always overwrite",
    skip: "Never",
  }[m];
}

export function modeHint(m: FillMode): string {
  return {
    "empty-only": "Only writes when the field is currently empty.",
    overwrite: "Replaces the existing value with the looked-up one.",
    skip: "Autofill ignores this field entirely.",
  }[m];
}

/**
 * Decide whether autofill should write `proposed` into `current` for a field,
 * given the rule. Returns the value to write, or null to leave it alone.
 *
 * `current` is the track's existing value (null/empty = blank). `proposed`
 * is what the source returned (null = source had nothing).
 */
export function resolveFill(
  rule: FieldRule,
  current: string | null,
  proposed: string | null,
): string | null {
  if (rule.mode === "skip") return null;
  if (proposed == null || proposed === "") return null;
  const isBlank = current == null || String(current).trim() === "";
  if (rule.mode === "empty-only" && !isBlank) return null;
  // overwrite, or empty-only with a blank current value.
  // Don't bother writing if it already matches.
  if (!isBlank && String(current).trim() === proposed.trim()) return null;
  return proposed;
}

/** True when the field+rule allows the given source to contribute. */
export function sourceAllowed(rule: FieldRule, source: AutofillSource): boolean {
  return rule.mode !== "skip" && rule.sources.includes(source);
}

/** Migrate / fill in any missing keys so older settings files stay valid. */
export function normalizeFieldMapping(
  partial: Partial<FieldMapping> | undefined,
): FieldMapping {
  const base = defaultFieldMapping();
  if (!partial) return base;
  for (const f of FILLABLE_FIELDS) {
    const r = partial[f];
    if (r && typeof r === "object") {
      base[f] = {
        mode: (["empty-only", "overwrite", "skip"] as FillMode[]).includes(
          r.mode,
        )
          ? r.mode
          : base[f].mode,
        sources: Array.isArray(r.sources)
          ? r.sources.filter((s): s is AutofillSource =>
              ALL_SOURCES.includes(s),
            )
          : base[f].sources,
      };
    }
  }
  return base;
}

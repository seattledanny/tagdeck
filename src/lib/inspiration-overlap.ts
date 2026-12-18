/**
 * Library-overlap estimator for the Inspiration board.
 *
 * For each inspiration playlist we already have the full tracklist baked
 * into the JSON (see `scripts/refresh_inspiration.mjs`). At runtime we
 * normalize artist+title on both sides and count exact hits. That's
 * meaningfully cheaper than running the real `match.ts` scorer for
 * every playlist × every library row, and it's accurate enough for the
 * card-level "143/199 yours" badge.
 *
 * Trade-off: an exact-string match misses real fuzzy hits (remixes,
 * featured-artist permutations, "Beyoncé" vs "Beyonce"). The matcher
 * inside Scrape catches those during actual matching — the badge is a
 * cheap, conservative estimate the user can trust as a lower bound.
 */
import type { Track } from "./db";

export type PlaylistTrackLite = {
  artist: string;
  title: string;
  duration_ms?: number | null;
};

/** Same normalize on both library + playlist sides: lowercase, strip
 *  diacritics, strip the noise inside trailing parens/brackets, collapse
 *  whitespace. Intentionally a one-shot regex chain — no string allocs
 *  per row beyond what `replace` does internally. */
function normalize(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // diacritics
    .replace(/\s*[\(\[][^)\]]*[\)\]]/g, "") // (feat. X), [remix], ...
    .replace(/[''‘’`]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/[^a-z0-9'&\s-]/g, "") // strip the rest of punctuation
    .replace(/\s+/g, " ")
    .trim();
}

/** Build a lookup key from artist + title. Comma-joined artist strings
 *  (Spotify returns "A, B, C") get reduced to the FIRST artist only —
 *  that's how most library files tag their primary artist. */
function key(artist: string, title: string): string {
  const primaryArtist = (artist || "").split(",")[0] ?? "";
  return `${normalize(primaryArtist)}|${normalize(title)}`;
}

export type LibraryIndex = Set<string>;

/** Build an index once per library load. The Inspiration view memoizes
 *  this so flipping the tag filter doesn't rebuild it. */
export function buildLibraryIndex(library: Track[]): LibraryIndex {
  const ix = new Set<string>();
  for (const t of library) {
    if (!t.artist || !t.title) continue;
    ix.add(key(t.artist, t.title));
  }
  return ix;
}

export type OverlapResult = {
  matched: number;
  total: number;
  /** Per-track flags in input order — drives the green/red dots in the
   *  peek modal. */
  matches: boolean[];
};

export function computeOverlap(
  tracks: PlaylistTrackLite[],
  index: LibraryIndex,
): OverlapResult {
  const matches: boolean[] = new Array(tracks.length);
  let matched = 0;
  for (let i = 0; i < tracks.length; i++) {
    const hit = index.has(key(tracks[i].artist, tracks[i].title));
    matches[i] = hit;
    if (hit) matched++;
  }
  return { matched, total: tracks.length, matches };
}

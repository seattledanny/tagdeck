/**
 * Mock match-result data for the Match view visual port.
 *
 * Each Spotify track from the Scrape view becomes a MatchGroup —
 * the original playlist track plus zero-to-many library candidates.
 * Status pill (§20.6 in MASTER-SPEC) is derived from the candidate set:
 *
 *   1 candidate, no edit variant         → EXACT MATCH (lime)
 *   2+ candidates incl. edit + original  → EDIT + ORIGINAL (amber)
 *   0 candidates                         → MISSING (coral)
 *
 * Real matching wires through the matcher port (lib/match.ts → not
 * built yet) which mirrors CrateScrape v1's score_candidate logic.
 */
import { MOCK_PLAYLIST, type ScrapedTrack } from "../scrape/mock-playlist";

export type MatchCandidate = {
  path: string; // synthetic
  artist: string;
  title: string;
  album?: string;
  bpm: number | null;
  key: string;
  energy: number | null;
  duration_ms: number;
  crate_count: number;
  is_edit: boolean;
  is_remix: boolean;
  is_clean: boolean;
  /** Match score 0-100. Highest first in the group. */
  score: number;
  /** "this is the picked match" (filled checkbox). User can pick
   * multiple, e.g. EDIT + ORIGINAL both kept. */
  picked: boolean;
};

export type MatchStatus = "exact" | "edit_original" | "missing" | "single";

export type MatchGroup = {
  spotify: ScrapedTrack;
  status: MatchStatus;
  candidates: MatchCandidate[];
};

// Synthetic candidate generator — deterministic by track index so the
// donut percentages stay stable across reloads.
function gen(i: number, sp: ScrapedTrack): MatchGroup {
  // ~13% missing, ~25% multi-candidate (edit + original), rest single.
  const r = (i * 31 + 7) % 100;
  if (r < 13) {
    return { spotify: sp, status: "missing", candidates: [] };
  }
  const baseBpm = 90 + ((i * 17) % 60);
  const keys = ["1A", "5A", "8A", "9A", "11A", "12B", "4B", "7B", "3A", "6A"];
  const k1 = keys[i % keys.length];

  if (r < 38) {
    // Multi: both an edit and an original
    return {
      spotify: sp,
      status: "edit_original",
      candidates: [
        {
          path: `/mock/lib/${sp.artist}/${sp.title} (Phase Edit).mp3`,
          artist: sp.artist,
          title: `${sp.title} (Phase Edit)`,
          album: "Www.Barbangerz.Co...",
          bpm: baseBpm + 2,
          key: k1,
          energy: 4 + ((i * 3) % 6),
          duration_ms: sp.duration_ms - 30000,
          crate_count: (i * 5) % 12,
          is_edit: true,
          is_remix: false,
          is_clean: false,
          score: 92,
          picked: true,
        },
        {
          path: `/mock/lib/${sp.artist}/${sp.title}.mp3`,
          artist: sp.artist,
          title: sp.title,
          album: undefined,
          bpm: baseBpm,
          key: k1,
          energy: 5 + ((i * 3) % 5),
          duration_ms: sp.duration_ms,
          crate_count: (i * 2) % 6,
          is_edit: false,
          is_remix: false,
          is_clean: false,
          score: 89,
          picked: false,
        },
      ],
    };
  }

  // Single exact-ish match
  const hasEdit = r >= 60 && r < 75;
  const hasRemix = r >= 75 && r < 85;
  return {
    spotify: sp,
    status: hasEdit || hasRemix ? "single" : "exact",
    candidates: [
      {
        path: `/mock/lib/${sp.artist}/${sp.title}${hasRemix ? " (Remix)" : hasEdit ? " (Edit)" : ""}.mp3`,
        artist: sp.artist,
        title: `${sp.title}${hasRemix ? " (Remix)" : hasEdit ? " (Edit)" : ""}`,
        album: undefined,
        bpm: baseBpm,
        key: k1,
        energy: 5 + ((i * 3) % 5),
        duration_ms: sp.duration_ms,
        crate_count: (i * 3) % 8,
        is_edit: hasEdit,
        is_remix: hasRemix,
        is_clean: false,
        score: hasEdit || hasRemix ? 85 : 98,
        picked: true,
      },
    ],
  };
}

export const MOCK_MATCH_GROUPS: MatchGroup[] = MOCK_PLAYLIST.tracks.map(
  (sp, i) => gen(i, sp),
);

export type MatchSummary = {
  total: number;
  matched: number;
  withEdits: number;
  missing: number;
  matchedPct: number;
};

export function computeSummary(groups: MatchGroup[]): MatchSummary {
  const total = groups.length;
  const missing = groups.filter((g) => g.status === "missing").length;
  const withEdits = groups.filter((g) => g.status === "edit_original").length;
  const matched = total - missing;
  const matchedPct = total === 0 ? 0 : Math.round((matched / total) * 100);
  return { total, matched, withEdits, missing, matchedPct };
}

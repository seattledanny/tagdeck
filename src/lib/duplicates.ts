/**
 * P1 · Duplicate detection — pure in-memory scan over the loaded
 * `Track[]`. No SQL, no IPC. Three modes:
 *
 *   - `exact_filename`  — same basename (case-insensitive), different paths.
 *   - `title_artist`    — same (norm_artist, norm_title) tuple.
 *   - `duration_bpm`    — same duration-to-the-second AND same BPM-rounded.
 *
 * Normalization for `title_artist` mirrors the F2 scanner / F4 history
 * importer convention so that "this is a dupe" never disagrees between
 * subsystems: NFKD diacritic strip + lowercase + alphanumeric-only +
 * collapse whitespace. Intentionally *less* aggressive than
 * `lib/normalize.ts#normalizeText` (which is for fuzzy scoring, not
 * stable equality keys). See `src-tauri/src/history_import.rs`'s
 * `normalize_for_match` for the canonical Rust copy.
 *
 * Detection NEVER deletes anything. The keeper is *suggested* via
 * rank-0 ordering; the UI decides. That framing is load-bearing for
 * the whole feature — see DuplicatesView.tsx for the user-facing
 * "you decide" language.
 */
import type { Track } from "./db";

export type DupeMode = "exact_filename" | "title_artist" | "duration_bpm";

export type DuplicateGroup = {
  /** Stable hash of the comparison key — suitable as a React key. */
  key: string;
  mode: DupeMode;
  /** Tracks in keeper-suggested order (rank 0 = suggested keeper). */
  tracks: Track[];
  /** Per-track parallel arrays of the fields we contrast in the UI. */
  diff: {
    bitrates: number[];
    file_sizes: number[];
    durations: number[];
    bpms: (number | null)[];
  };
};

/**
 * Stable equality-key normalizer. Coordinated with
 * `normalize_for_match` in `src-tauri/src/history_import.rs`:
 *   1. Lowercase
 *   2. NFKD-decompose, drop combining marks (diacritics)
 *   3. Keep [a-z0-9 ], everything else → space
 *   4. Collapse whitespace runs + trim
 *
 * Exposed for tests + reuse by anyone who needs the same equality key.
 */
export function normForComparison(s: string | null | undefined): string {
  if (!s) return "";
  // 1 + 2: lowercase + NFKD + drop combining marks.
  const decomposed = s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
  // 3: anything not [a-z0-9 ] → space.
  const ascii = decomposed.replace(/[^a-z0-9 ]+/g, " ");
  // 4: collapse + trim.
  return ascii.trim().split(/\s+/).filter(Boolean).join(" ");
}

/**
 * Rank a group of tracks keeper-first. Higher-quality copy wins:
 *   1. Higher bitrate
 *   2. Higher file_size (tiebreak)
 *   3. Earlier `first_seen_at` (tiebreak; not all tracks have it)
 *   4. Path lexical order (stable final fallback)
 *
 * Returns a NEW array — does not mutate the input.
 */
export function rankGroup(tracks: Track[]): Track[] {
  const out = [...tracks];
  out.sort((a, b) => {
    const ab = a.bitrate ?? 0;
    const bb = b.bitrate ?? 0;
    if (ab !== bb) return bb - ab;

    const afs = a.file_size ?? 0;
    const bfs = b.file_size ?? 0;
    if (afs !== bfs) return bfs - afs;

    // first_seen_at is not on the Track type yet (it lives on the SQL
    // row but isn't exposed by loadAllTracks). Read it defensively in
    // case a future change surfaces it without us touching this file.
    const afsa = readFirstSeen(a);
    const bfsa = readFirstSeen(b);
    if (afsa != null && bfsa != null && afsa !== bfsa) return afsa - bfsa;
    if (afsa != null && bfsa == null) return -1;
    if (afsa == null && bfsa != null) return 1;

    // Stable final fallback so renders are deterministic across runs.
    if (a.path < b.path) return -1;
    if (a.path > b.path) return 1;
    return 0;
  });
  return out;
}

function readFirstSeen(t: Track): number | null {
  // Soft accessor — `first_seen_at` is not on the Track type today but
  // exists on the SQL row. If a later patch surfaces it, ranking
  // automatically picks it up.
  const v = (t as unknown as { first_seen_at?: number | string | null })
    .first_seen_at;
  if (v == null) return null;
  if (typeof v === "number") return v;
  const parsed = Date.parse(String(v));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Extract the lowercased basename of a path. Handles both `/` and `\`
 * separators so library paths from Windows-mounted drives still
 * collide correctly with their Mac-mounted counterparts.
 */
function basenameLower(p: string): string {
  if (!p) return "";
  const lastSlash = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? p.slice(lastSlash + 1) : p;
  return base.toLowerCase();
}

/**
 * Build the comparison key for a track under a given mode. Returns
 * `null` when the track lacks the data required to participate (e.g.
 * no BPM under duration_bpm mode) — those tracks are excluded from
 * grouping entirely rather than colliding into a junk "missing" bucket.
 */
function keyFor(t: Track, mode: DupeMode): string | null {
  switch (mode) {
    case "exact_filename": {
      const b = basenameLower(t.filename || t.path);
      return b ? `f:${b}` : null;
    }
    case "title_artist": {
      const a = normForComparison(t.artist);
      const ti = normForComparison(t.title);
      if (!a || !ti) return null;
      return `ta:${a}${ti}`;
    }
    case "duration_bpm": {
      if (t.duration == null || t.duration <= 0) return null;
      if (t.bpm == null || t.bpm <= 0) return null;
      const dur = Math.round(t.duration);
      const bpm = Math.round(t.bpm);
      return `db:${dur}${bpm}`;
    }
  }
}

/**
 * Scan the library, group by the chosen mode, and return only groups
 * with ≥ 2 tracks (a single-track group isn't a duplicate). Groups are
 * sorted largest-first so the most egregious clusters surface at the
 * top of the view.
 *
 * Performance: single O(N) pass to bucket + O(K log K) sort of keeper
 * rankings per group. On a 30K-track library this completes well under
 * 100ms in practice (the dominant cost is the regex inside
 * `normForComparison` for the title_artist mode).
 */
export function findDuplicates(
  library: Track[],
  mode: DupeMode,
): DuplicateGroup[] {
  if (!library || library.length === 0) return [];

  const buckets = new Map<string, Track[]>();
  for (const t of library) {
    const k = keyFor(t, mode);
    if (k == null) continue;
    const arr = buckets.get(k);
    if (arr) arr.push(t);
    else buckets.set(k, [t]);
  }

  const groups: DuplicateGroup[] = [];
  for (const [k, tracks] of buckets) {
    if (tracks.length < 2) continue;
    const ranked = rankGroup(tracks);
    groups.push({
      key: k,
      mode,
      tracks: ranked,
      diff: {
        bitrates: ranked.map((t) => t.bitrate ?? 0),
        file_sizes: ranked.map((t) => t.file_size ?? 0),
        durations: ranked.map((t) => t.duration ?? 0),
        bpms: ranked.map((t) => t.bpm),
      },
    });
  }

  // Largest groups first — they're the most actionable / alarming.
  // Tiebreak by key for deterministic ordering across runs.
  groups.sort((a, b) => {
    if (b.tracks.length !== a.tracks.length) {
      return b.tracks.length - a.tracks.length;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return groups;
}

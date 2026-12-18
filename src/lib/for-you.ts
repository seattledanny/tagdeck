/**
 * "For you" ranking — re-orders the curated Inspiration playlists by how
 * well they match Danny's recent play history, via Last.fm similar-track
 * lookups.
 *
 * Pipeline:
 *   1. Pull the top-N most-played artist+title combos from the local
 *      `plays` table (Serato history).
 *   2. For each, ask Last.fm for similar tracks. Accumulate them into a
 *      single weighted set: each (artist, title) gets a score = sum of
 *      Last.fm `match` (~0..1) across all seeds that reached it.
 *   3. For each inspiration playlist, sum the scores of any of its
 *      tracks that appear in the similarity set. Sort playlists by total
 *      score; return the top K.
 *
 * The result is cached in localStorage for 24h keyed by a hash of the
 * seed set — so the row loads instantly on subsequent visits and only
 * refreshes when the user has played new gigs or the day rolls over.
 *
 * Returns an empty result when:
 *   - the Last.fm key is missing,
 *   - the plays table is empty (no Serato history yet),
 *   - all API calls failed silently (no signal).
 * Callers should hide the row in those cases.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";
import {
  getInspirationPlaylists,
  type InspirationPlaylist,
} from "./inspiration-board";
import { getSimilarTracks, hasLastfmKey } from "./lastfm";

const CACHE_KEY = "groovix-tagdeck:for-you-v1";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SEED_COUNT = 10;
const RESULT_COUNT = 3;

// ─── Plays table access ────────────────────────────────────────────────────

let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
let _dbUuid: string | null = null;

async function getDb() {
  const driveId = await getActiveDriveId();
  if (_db && _dbUuid === driveId) return _db;
  if (_db && _dbUuid !== driveId) {
    try {
      await _db.close();
    } catch {
      /* ignore */
    }
    _db = null;
  }
  const dbPath = await getActiveLibraryDbPath();
  _db = await Database.load(`sqlite:${dbPath}`);
  _dbUuid = driveId;
  return _db;
}

export type SeedTrack = { artist: string; title: string; play_count: number };

/** Top-N most-played tracks from the local plays history. Recency-biased:
 *  we restrict to the last 365 days so a one-off cover band gig from
 *  three years ago doesn't dominate. Returns `[]` if the plays table is
 *  empty or missing. */
async function getTopPlayedTracks(limit: number): Promise<SeedTrack[]> {
  if (isInBrowser()) return [];
  try {
    const db = await getDb();
    const rows = (await db.select(
      `SELECT artist, title, COUNT(*) AS cnt
         FROM plays
        WHERE artist IS NOT NULL AND title IS NOT NULL
          AND artist != '' AND title != ''
          AND gig_date >= date('now', '-365 days')
        GROUP BY norm_artist, norm_title
        ORDER BY cnt DESC
        LIMIT ?`,
      [limit],
    )) as Array<{ artist: string; title: string; cnt: number }>;
    return rows.map((r) => ({
      artist: r.artist,
      title: r.title,
      play_count: r.cnt,
    }));
  } catch {
    return [];
  }
}

// ─── Similarity normalization ─────────────────────────────────────────────
// Same shape as inspiration-overlap but kept separate so callers can
// import each side independently.

function normalize(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s*[\(\[][^)\]]*[\)\]]/g, "")
    .replace(/[''‘’`]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/[^a-z0-9'&\s-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function key(artist: string, title: string): string {
  const primary = (artist || "").split(",")[0] ?? "";
  return `${normalize(primary)}|${normalize(title)}`;
}

// ─── Ranking ──────────────────────────────────────────────────────────────

export type RankedPlaylist = {
  playlist: InspirationPlaylist;
  /** Aggregate Last.fm-similarity score. Higher = stronger fit for
   *  Danny's recent play history. */
  score: number;
  /** How many tracks of the playlist landed in the similarity pool —
   *  not the same as the library-overlap count; this is "predicted
   *  to vibe", not "already owned". */
  matched_track_count: number;
};

/** Run the full pipeline. Idempotent: callers can call this on every
 *  Inspiration-view mount; the cache layer guarantees we hit Last.fm at
 *  most once per 24h. */
export async function computeForYouRanking(): Promise<RankedPlaylist[]> {
  if (!hasLastfmKey()) return [];

  const seeds = await getTopPlayedTracks(SEED_COUNT);
  if (seeds.length === 0) return [];

  // Cache lookup. The seed fingerprint is a short hash of the top-N
  // artist|title list — if seeds shift (new gig, new top track), we
  // recompute even within the 24h window.
  const fingerprint = seeds.map((s) => key(s.artist, s.title)).join("");
  const cached = readCache(fingerprint);
  if (cached) return hydrateFromCache(cached);

  // Fan out — Last.fm's throttle (inside `getSimilarTracks`) sequences
  // these end-to-end, so Promise.all is just for ergonomics here, not
  // actual concurrency.
  const similarLists = await Promise.all(
    seeds.map((s) => getSimilarTracks(s.artist, s.title, 30)),
  );

  // Accumulate weighted scores. Each (artist, title) in the union of all
  // similar lists gets a score = sum of its `match` values. Tracks that
  // appear under multiple seeds rise to the top — that's exactly the
  // "common neighbors" signal we want.
  const poolScores = new Map<string, number>();
  for (const list of similarLists) {
    for (const t of list) {
      const k = key(t.artist, t.title);
      poolScores.set(k, (poolScores.get(k) ?? 0) + t.match);
    }
  }
  if (poolScores.size === 0) return [];

  // Score each curated playlist by summing pool scores of its tracks.
  const ranked: RankedPlaylist[] = [];
  for (const pl of getInspirationPlaylists()) {
    const tracks = pl.tracks ?? [];
    if (tracks.length === 0) continue;
    let score = 0;
    let matched = 0;
    for (const t of tracks) {
      const s = poolScores.get(key(t.artist, t.title));
      if (s != null) {
        score += s;
        matched++;
      }
    }
    if (score > 0) ranked.push({ playlist: pl, score, matched_track_count: matched });
  }

  ranked.sort((a, b) => b.score - a.score);
  const top = ranked.slice(0, RESULT_COUNT);

  // Cache by playlist id only — full InspirationPlaylist hydration
  // happens on read so cache stays tiny and doesn't go stale if the
  // generated.json refreshes.
  writeCache(fingerprint, top);
  return top;
}

// ─── Cache ────────────────────────────────────────────────────────────────

type CacheEntry = {
  fingerprint: string;
  computedAt: number;
  results: Array<{
    playlist_id: string;
    score: number;
    matched_track_count: number;
  }>;
};

function readCache(fingerprint: string): CacheEntry | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const e = JSON.parse(raw) as CacheEntry;
    if (e.fingerprint !== fingerprint) return null;
    if (Date.now() - e.computedAt > CACHE_TTL_MS) return null;
    return e;
  } catch {
    return null;
  }
}

/** Drop the persisted 24h fingerprint cache — used by the in-app
 *  Refresh button so the next `computeForYouRanking()` call ignores
 *  any cached result and re-fans-out to Last.fm. */
export function clearForYouCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    /* localStorage unavailable — nothing to clear */
  }
}

function writeCache(fingerprint: string, results: RankedPlaylist[]): void {
  try {
    const e: CacheEntry = {
      fingerprint,
      computedAt: Date.now(),
      results: results.map((r) => ({
        playlist_id: r.playlist.id,
        score: r.score,
        matched_track_count: r.matched_track_count,
      })),
    };
    localStorage.setItem(CACHE_KEY, JSON.stringify(e));
  } catch {
    /* localStorage full / private mode — skip */
  }
}

function hydrateFromCache(entry: CacheEntry): RankedPlaylist[] {
  const byId = new Map(getInspirationPlaylists().map((p) => [p.id, p]));
  const out: RankedPlaylist[] = [];
  for (const r of entry.results) {
    const pl = byId.get(r.playlist_id);
    if (pl) {
      out.push({
        playlist: pl,
        score: r.score,
        matched_track_count: r.matched_track_count,
      });
    }
  }
  return out;
}

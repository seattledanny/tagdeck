/**
 * Pool-backed runtime refresh for the Inspiration board's Curated +
 * Trending surfaces.
 *
 * Instead of picking ONE playlist per seed and showing the same set
 * forever, we pick the **top {@link CANDIDATES_PER_SEED} candidates** per
 * seed and store them all. The current visible card per seed is then
 * sampled from that pool via a "rotation" counter so:
 *   1. Each app launch shows a different mix (rotation bumps on mount)
 *   2. The Refresh button is FREE — it just bumps the rotation and the
 *      UI swaps to different candidates without any network calls
 *   3. A separate "deep refresh" rebuilds the pool from scratch (takes
 *      10-15s as before) for when the pool itself goes stale
 *
 * The pool is persisted in localStorage with a 14-day TTL (Spotify
 * follower rankings shift slowly; weekly is plenty). Bundled JSON is
 * the fallback when no pool exists.
 *
 * Storage shape (versioned):
 *   {
 *     "computedAt": 1717000000000,
 *     "pool": [
 *       { "seedId": "wedding-first-dances", "candidates": [pl, pl, pl, pl, pl] },
 *       ...
 *     ]
 *   }
 */
import {
  extractPlaylistId,
  fetchPlaylistTracksLite,
  searchPlaylists,
  type SpotifyCreds,
  type SpotifyPlaylistSearchResult,
} from "./spotify";
import type { InspirationPlaylist } from "./inspiration-board";
import { loadSettings } from "./settings";
import {
  CURATED_SEEDS,
  TRENDING_SEEDS,
  type InspirationSeed,
} from "./inspiration-seeds";

// Bump the suffix when the schema changes — old caches are silently
// ignored rather than parsed into garbage.
const CURATED_POOL_KEY = "groovix-tagdeck:inspo-pool-curated-v2";
const TRENDING_POOL_KEY = "groovix-tagdeck:inspo-pool-trending-v2";
const ROTATION_KEY = "groovix-tagdeck:inspo-rotation";

const POOL_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const CANDIDATES_PER_SEED = 5;

// ─── Pool types + persistence ──────────────────────────────────────────────

type PoolEntry = {
  seedId: string;
  candidates: InspirationPlaylist[];
};

type Pool = {
  computedAt: number;
  pool: PoolEntry[];
};

function readPool(key: string): Pool | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const e = JSON.parse(raw) as Pool;
    if (!Array.isArray(e.pool)) return null;
    return e;
  } catch {
    return null;
  }
}

function writePool(key: string, pool: PoolEntry[]): void {
  try {
    const e: Pool = { computedAt: Date.now(), pool };
    localStorage.setItem(key, JSON.stringify(e));
  } catch {
    /* localStorage full / private mode */
  }
}

function isPoolFresh(p: Pool | null): p is Pool {
  return !!p && Date.now() - p.computedAt < POOL_TTL_MS;
}

// ─── Rotation ──────────────────────────────────────────────────────────────
// One integer in localStorage. Bumps on:
//   - app launch (well, first read after a stale gap)
//   - Refresh button click (instant rotation)
// Picking-by-rotation: candidate[(rotation + seedIndex) % candidates.length],
// so different seeds also move OUT OF PHASE — refresh feels like a real
// shuffle, not just "everything advanced by one."

let _rotation: number | null = null;

function readRotation(): number {
  if (_rotation != null) return _rotation;
  try {
    const v = parseInt(localStorage.getItem(ROTATION_KEY) || "0", 10);
    _rotation = Number.isFinite(v) ? v : 0;
  } catch {
    _rotation = 0;
  }
  return _rotation;
}

function writeRotation(v: number): void {
  _rotation = v;
  try {
    localStorage.setItem(ROTATION_KEY, String(v));
  } catch {
    /* ignore */
  }
}

/** Bump the rotation counter — the next read of a pool-backed surface
 *  will show a different candidate per seed. Public so the Refresh
 *  button can call it. */
export function bumpInspirationRotation(): void {
  writeRotation(readRotation() + 1);
}

/** Apply rotation to a stored pool — returns one playlist per seed,
 *  picked using the current rotation offset. */
export function pickFromPool(pool: PoolEntry[]): InspirationPlaylist[] {
  const r = readRotation();
  const out: InspirationPlaylist[] = [];
  for (let i = 0; i < pool.length; i++) {
    const entry = pool[i];
    if (entry.candidates.length === 0) continue;
    // (r + i) so different seeds advance out-of-phase. Each seed has
    // its own offset around its own candidate list.
    const idx = ((r + i) % entry.candidates.length + entry.candidates.length) %
      entry.candidates.length;
    out.push(entry.candidates[idx]);
  }
  return out;
}

// ─── Public read API ───────────────────────────────────────────────────────
// `getInspirationPlaylists` (in inspiration-board.ts) and
// `getTrendingPlaylists` (in trending.ts) call these. Each returns
// either a rotation-picked playlist set from a fresh pool OR null to
// signal "fall back to bundled JSON".

export function readRotatedCurated(): InspirationPlaylist[] | null {
  const p = readPool(CURATED_POOL_KEY);
  if (!isPoolFresh(p)) return null;
  const picked = pickFromPool(p.pool);
  return picked.length > 0 ? picked : null;
}

export function readRotatedTrending(): InspirationPlaylist[] | null {
  const p = readPool(TRENDING_POOL_KEY);
  if (!isPoolFresh(p)) return null;
  const picked = pickFromPool(p.pool);
  return picked.length > 0 ? picked : null;
}

// ─── Deep refresh — rebuild pools from Spotify ────────────────────────────

/** Build the candidate pool for one seed. Mirrors
 *  `pickBestForSeed` in `scripts/refresh_inspiration.mjs` but returns
 *  the top {@link CANDIDATES_PER_SEED} instead of one. */
async function buildPoolForSeed(
  seed: InspirationSeed,
  creds: SpotifyCreds,
): Promise<InspirationPlaylist[]> {
  const results = await searchPlaylists(seed.query, creds, 30);
  const eligible: SpotifyPlaylistSearchResult[] = results.filter((r) => {
    const tracks = r.estimated_tracks ?? 0;
    return tracks >= (seed.minTracks ?? 30);
  });
  if (eligible.length === 0) return [];
  // Sort by follower count so rotation always hits ranked candidates.
  eligible.sort((a, b) => b.followers - a.followers);
  const top = eligible.slice(0, CANDIDATES_PER_SEED);

  const candidates: InspirationPlaylist[] = [];
  for (const r of top) {
    let tracks: InspirationPlaylist["tracks"] = undefined;
    try {
      tracks = await fetchPlaylistTracksLite(r.id, creds);
    } catch {
      /* tracks stay undefined — card still renders */
    }
    candidates.push({
      // Suffix the seed id with the rank so the card key stays unique
      // across the candidates (different ranks for the same seed
      // would otherwise collide as React keys).
      id: `${seed.id}#${candidates.length}`,
      name: r.name,
      description: seed.description,
      spotify_url: r.spotify_url,
      curator: seed.curator_override ?? r.owner,
      tags: seed.tags,
      estimated_tracks: r.estimated_tracks,
      cover_image_url: r.cover_image_url,
      tracks,
    });
  }
  return candidates;
}

/** Cross-seed dedup-by-Spotify-id within a surface. Sequential so the
 *  dedup-by-id stays deterministic. */
async function buildPoolForSurface(
  seeds: readonly InspirationSeed[],
  creds: SpotifyCreds,
): Promise<PoolEntry[]> {
  const out: PoolEntry[] = [];
  const seenSpotifyIds = new Set<string>();
  for (const seed of seeds) {
    try {
      const candidates = await buildPoolForSeed(seed, creds);
      // Dedup against already-picked playlists across the surface (a
      // candidate previously taken by an earlier seed gets dropped
      // here so we don't show the same Spotify playlist twice).
      const deduped = candidates.filter((c) => {
        const sId = extractPlaylistId(c.spotify_url);
        if (sId && seenSpotifyIds.has(sId)) return false;
        if (sId) seenSpotifyIds.add(sId);
        return true;
      });
      out.push({ seedId: seed.id, candidates: deduped });
    } catch {
      out.push({ seedId: seed.id, candidates: [] });
    }
  }
  return out;
}

export type RefreshSummary = {
  curatedSeeds: number;
  curatedCandidates: number;
  trendingSeeds: number;
  trendingCandidates: number;
  skipped: boolean;
};

/** Rebuild the curated + trending pools from Spotify search. Takes
 *  10-15s; the caller should show a spinner. */
export async function refreshAllInspirationRuntime(): Promise<RefreshSummary> {
  const settings = await loadSettings();
  if (!settings.spotify?.clientId || !settings.spotify?.clientSecret) {
    return {
      curatedSeeds: 0,
      curatedCandidates: 0,
      trendingSeeds: 0,
      trendingCandidates: 0,
      skipped: true,
    };
  }
  const [curated, trending] = await Promise.all([
    buildPoolForSurface(CURATED_SEEDS, settings.spotify),
    buildPoolForSurface(TRENDING_SEEDS, settings.spotify),
  ]);
  writePool(CURATED_POOL_KEY, curated);
  writePool(TRENDING_POOL_KEY, trending);
  // After a fresh pool, bump rotation so the user immediately sees
  // different cards than what was there a moment ago.
  bumpInspirationRotation();
  return {
    curatedSeeds: curated.length,
    curatedCandidates: curated.reduce((s, e) => s + e.candidates.length, 0),
    trendingSeeds: trending.length,
    trendingCandidates: trending.reduce((s, e) => s + e.candidates.length, 0),
    skipped: false,
  };
}

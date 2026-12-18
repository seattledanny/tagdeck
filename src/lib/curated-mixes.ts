/**
 * Curated DJ-mix queries for the Mixcloud row on the Inspiration board.
 *
 * Mirrors the seed pattern of the Spotify-driven Curated + Trending
 * rows: a small list of editorial seed queries, each one ends up as a
 * single card. For each seed we search Mixcloud, pick the best
 * favorited mix that has at least some tracklist data, and fetch its
 * tracks so the overlap badge works.
 *
 * The cards are cached in localStorage for 24h so the row loads
 * instantly on subsequent visits. The Refresh button on the Inspiration
 * view wipes that cache.
 */
import type { InspirationPlaylist } from "./inspiration-board";
import {
  fetchMixcloudTracklist,
  mixcloudToInspirationPlaylist,
  searchMixcloudMixes,
  type MixcloudMix,
} from "./mixcloud";

const CACHE_KEY = "groovix-tagdeck:mixcloud-mixes-v1";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

type Seed = {
  query: string;
  tags: string[];
  /** Mixes with fewer than this many seconds get filtered out — keeps
   *  the row from surfacing 5-minute promo clips. */
  minLengthSec?: number;
};

/** Editorial seed list. Event-DJ-focused — wedding, mitzvah, corporate,
 *  open-format work. We deliberately avoid pure-genre EDM queries since
 *  the Trending Spotify row already covers that. */
const SEEDS: readonly Seed[] = [
  {
    query: "wedding reception mix",
    tags: ["wedding", "high-energy", "open-format"],
    minLengthSec: 30 * 60,
  },
  {
    query: "wedding cocktail hour mix",
    tags: ["wedding", "cocktail", "chill"],
    minLengthSec: 30 * 60,
  },
  {
    query: "open format dj mix",
    tags: ["open-format", "high-energy"],
    minLengthSec: 30 * 60,
  },
  {
    query: "bar mitzvah dj mix",
    tags: ["mitzvah", "high-energy"],
    minLengthSec: 30 * 60,
  },
  {
    query: "corporate event dj mix",
    tags: ["corporate", "chill"],
    minLengthSec: 30 * 60,
  },
  {
    query: "throwback dj mix",
    tags: ["throwback", "high-energy"],
    minLengthSec: 30 * 60,
  },
  {
    query: "school dance dj mix",
    tags: ["school", "high-energy", "pop"],
    minLengthSec: 30 * 60,
  },
];

const PER_QUERY_FETCH = 10;
const RESULT_CAP = 8;

type CacheEntry = {
  computedAt: number;
  playlists: InspirationPlaylist[];
};

function readCache(): InspirationPlaylist[] | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const e = JSON.parse(raw) as CacheEntry;
    if (Date.now() - e.computedAt > CACHE_TTL_MS) return null;
    return e.playlists;
  } catch {
    return null;
  }
}

function writeCache(playlists: InspirationPlaylist[]): void {
  try {
    const e: CacheEntry = { computedAt: Date.now(), playlists };
    localStorage.setItem(CACHE_KEY, JSON.stringify(e));
  } catch {
    /* localStorage full — skip */
  }
}

export function clearCuratedMixesCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    /* ignore */
  }
}

/** Filter + rank a search result list: drop too-short, already-picked,
 *  and zero-favorite mixes; sort the survivors by favorite count. */
function rankCandidates(
  hits: MixcloudMix[],
  seed: Seed,
  excludedKeys: Set<string>,
): MixcloudMix[] {
  const minLen = seed.minLengthSec ?? 0;
  const eligible = hits.filter(
    (m) =>
      m.audio_length_sec >= minLen &&
      !excludedKeys.has(m.key) &&
      m.favorite_count > 0,
  );
  eligible.sort((a, b) => b.favorite_count - a.favorite_count);
  return eligible;
}

const MAX_TRACKLIST_PROBES_PER_SEED = 4;

/** Public entry point: returns the curated Mixcloud row, hitting the
 *  cache when possible. **Mixes without a tracklist are dropped** —
 *  they're not useful for crate building, so we walk down the ranked
 *  candidate list and probe up to {@link MAX_TRACKLIST_PROBES_PER_SEED}
 *  mixes per seed until we find one that's actually tagged. */
export async function fetchCuratedMixes(): Promise<InspirationPlaylist[]> {
  const cached = readCache();
  if (cached) return cached;

  const out: InspirationPlaylist[] = [];
  const seenKeys = new Set<string>();
  for (const seed of SEEDS) {
    try {
      const hits = await searchMixcloudMixes(seed.query, PER_QUERY_FETCH);
      const candidates = rankCandidates(hits, seed, seenKeys);
      // Walk the ranked candidates, fetching tracklists until we find
      // one with actual tracks. Hard cap to bound the API budget per
      // seed — if 4 of the top-favorited mixes are all untagged, we
      // skip this seed entirely rather than chew through more.
      for (
        let i = 0;
        i < Math.min(candidates.length, MAX_TRACKLIST_PROBES_PER_SEED);
        i++
      ) {
        const mix = candidates[i];
        seenKeys.add(mix.key);
        const tracks = await fetchMixcloudTracklist(mix.key);
        if (tracks.length === 0) continue;
        out.push(mixcloudToInspirationPlaylist(mix, tracks, seed.tags));
        break;
      }
      if (out.length >= RESULT_CAP) break;
    } catch {
      /* skip this seed; row still ships with whatever did pick */
    }
  }

  writeCache(out);
  return out;
}

/** True iff this playlist came from Mixcloud — used by the Scrape
 *  commit path to format the tracklist as a pasted list (we don't have
 *  a Spotify URL the auto-scrape effect can fetch). */
export function isMixcloudPlaylist(playlist: InspirationPlaylist): boolean {
  return playlist.id.startsWith("mixcloud:");
}

/**
 * Cross-source search for the Inspiration board.
 *
 * Fans the user's query out across:
 *   - **Spotify** — live playlist search via client_credentials
 *   - **Mixcloud** — live mix search via REST search endpoint
 *   - **Curated** — local filter on the bundled / pool-rotated JSON
 *   - **Trending** — local filter on the bundled / pool-rotated JSON
 *
 * Each source returns `InspirationPlaylist[]` so the existing card +
 * peek-modal infrastructure consumes them without a type switch.
 * Spotify + Mixcloud run in parallel; the two local filters are
 * synchronous and basically free.
 *
 * Tracklists for search results are NOT pre-fetched — that would 5x
 * the response time. The peek modal lazy-loads tracks per source
 * (Spotify for spotify_url-shaped IDs, Mixcloud for `mixcloud:` ids).
 */
import { searchPlaylists, type SpotifyCreds } from "./spotify";
import { searchMixcloudMixes, mixcloudToInspirationPlaylist } from "./mixcloud";
import {
  getInspirationPlaylists,
  type InspirationPlaylist,
} from "./inspiration-board";
import { getTrendingPlaylists } from "./trending";
import { loadSettings } from "./settings";

export type MultiSearchResults = {
  query: string;
  spotify: InspirationPlaylist[];
  mixcloud: InspirationPlaylist[];
  curated: InspirationPlaylist[];
  trending: InspirationPlaylist[];
};

const SPOTIFY_LIMIT = 12;
const MIXCLOUD_LIMIT = 8;
const LOCAL_LIMIT = 12;

// ─── Local filter (Curated + Trending) ────────────────────────────────────

function normalize(s: string): string {
  return s.toLowerCase().trim();
}

/** Simple name + tag + description includes-match. Splits the query
 *  on whitespace and requires every token to match somewhere in the
 *  playlist's searchable text — keeps short queries broad while
 *  letting longer queries narrow naturally. */
function localFilter(
  playlists: InspirationPlaylist[],
  query: string,
  limit: number,
): InspirationPlaylist[] {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const matches: InspirationPlaylist[] = [];
  for (const p of playlists) {
    const haystack = normalize(
      `${p.name} ${p.curator} ${p.description} ${p.tags.join(" ")}`,
    );
    if (tokens.every((t) => haystack.includes(t))) {
      matches.push(p);
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

// ─── Live source fetches ───────────────────────────────────────────────────

async function searchSpotifySource(
  query: string,
  creds: SpotifyCreds | undefined,
): Promise<InspirationPlaylist[]> {
  if (!creds?.clientId || !creds?.clientSecret) return [];
  const hits = await searchPlaylists(query, creds, SPOTIFY_LIMIT);
  return hits.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    spotify_url: r.spotify_url,
    curator: r.owner,
    tags: [],
    estimated_tracks: r.estimated_tracks,
    cover_image_url: r.cover_image_url,
    tracks: undefined,
  }));
}

async function searchMixcloudSource(
  query: string,
): Promise<InspirationPlaylist[]> {
  const mixes = await searchMixcloudMixes(query, MIXCLOUD_LIMIT);
  // No tracklist fetch here — peek modal lazy-loads it when opened.
  // Editorial tags don't apply since these are dynamic search results
  // (no seed mapping); leave tags empty.
  return mixes.map((mix) => mixcloudToInspirationPlaylist(mix, [], []));
}

// ─── Public entry ─────────────────────────────────────────────────────────

/** Run all sources in parallel and return their per-source result
 *  arrays. Empty query returns empty arrays everywhere (caller hides
 *  the surface). */
export async function searchAllSources(
  query: string,
): Promise<MultiSearchResults> {
  const q = query.trim();
  if (!q) {
    return { query: "", spotify: [], mixcloud: [], curated: [], trending: [] };
  }

  // Local + remote fan out together. Local filters are sync but we
  // run the lookups first so the `Promise.all` resolves with the
  // remote calls in the same tick.
  const curated = localFilter(getInspirationPlaylists(), q, LOCAL_LIMIT);
  const trending = localFilter(getTrendingPlaylists(), q, LOCAL_LIMIT);

  const settings = await loadSettings();
  const [spotify, mixcloud] = await Promise.all([
    searchSpotifySource(q, settings.spotify),
    searchMixcloudSource(q),
  ]);

  return { query: q, spotify, mixcloud, curated, trending };
}

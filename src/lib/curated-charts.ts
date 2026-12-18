/**
 * Charts row data — multi-source.
 *
 * Currently surfaces:
 *   - All Billboard charts in {@link BILLBOARD_CHARTS} (Hot 100,
 *     R&B/Hip-Hop, Dance/Electronic, Latin, Country, TikTok, Adult
 *     Contemporary, Rock — easy to add more by extending the catalog).
 *   - All Apple Music feeds in {@link APPLE_MUSIC_CHARTS} (Top Songs,
 *     New Songs).
 *
 * Each chart becomes one InspirationPlaylist card. All fetches run in
 * parallel and the row is cached for 24h since these charts update
 * daily-to-weekly. Failed fetches drop their card silently — others
 * still render.
 */
import type { InspirationPlaylist } from "./inspiration-board";
import {
  BILLBOARD_CHARTS,
  billboardChartUrl,
  fetchBillboardChart,
} from "./billboard";
import { APPLE_MUSIC_CHARTS, fetchAppleMusicFeed } from "./apple-music";

// Bump when adding new chart sources so old single-source caches are
// silently ignored and the row re-pulls everything on next load.
const CACHE_KEY = "groovix-tagdeck:charts-v4";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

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

export function clearChartsCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    /* ignore */
  }
}

/** Fetch the charts row. Returns the cached copy when fresh, otherwise
 *  fans out to every configured chart in parallel and caches the
 *  result. Empty array on total failure so the caller hides the row. */
export async function fetchCuratedCharts(): Promise<InspirationPlaylist[]> {
  const cached = readCache();
  if (cached) return cached;

  // All chart fetches in parallel. Even with 8 Billboard + 2 Apple
  // = 10 endpoints, this finishes in ~2-3s end-to-end (each Billboard
  // page is ~3MB but downloads concurrently).
  const billboardPromises = BILLBOARD_CHARTS.map((config) =>
    fetchBillboardChart(config.slug).then((entries) => ({ config, entries })),
  );
  const applePromises = APPLE_MUSIC_CHARTS.map((config) =>
    fetchAppleMusicFeed(config.feed, config.count, config.country).then(
      (chart) => ({ config, chart }),
    ),
  );

  const [billboardResults, appleResults] = await Promise.all([
    Promise.all(billboardPromises),
    Promise.all(applePromises),
  ]);

  const out: InspirationPlaylist[] = [];

  for (const { config, entries } of billboardResults) {
    if (entries.length === 0) continue;
    out.push({
      id: `billboard:${config.id}`,
      name: config.name,
      description: config.description,
      // Scrape commit path checks for the `billboard:` id prefix and
      // uses the embedded tracklist; this URL still drives the "Open"
      // button in the peek modal.
      spotify_url: billboardChartUrl(config.slug),
      curator: "Billboard",
      tags: config.tags,
      estimated_tracks: entries.length,
      cover_image_url: undefined,
      tracks: entries.map((e) => ({
        artist: e.artist,
        title: e.title,
        duration_ms: null,
      })),
    });
  }

  for (const { config, chart } of appleResults) {
    if (!chart || chart.entries.length === 0) continue;
    out.push({
      id: `apple-music:${config.id}`,
      name: config.name,
      description: config.description,
      spotify_url: "https://music.apple.com/us/browse",
      curator: "Apple Music",
      tags: config.tags,
      estimated_tracks: chart.entries.length,
      cover_image_url: chart.cover_image_url,
      tracks: chart.entries.map((e) => ({
        artist: e.artist,
        title: e.title,
        duration_ms: null,
      })),
    });
  }

  if (out.length > 0) writeCache(out);
  return out;
}

/** True iff this playlist came from a real chart source (Billboard,
 *  Apple Music, etc.). Used by the Scrape commit path to switch to
 *  pasted-list mode — there's no Spotify URL behind these. */
export function isChartPlaylist(playlist: InspirationPlaylist): boolean {
  return (
    playlist.id.startsWith("billboard:") ||
    playlist.id.startsWith("apple-music:")
  );
}

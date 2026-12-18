/**
 * Last.fm API client — public reads only.
 *
 * We use `track.getsimilar` + `artist.getsimilar` to build a "songs that
 * mix well with your top-played" pool, which then re-ranks the curated
 * inspiration playlists for the For-You row.
 *
 * The API key is baked into the bundle at build time via Vite's
 * `VITE_LASTFM_API_KEY` env var (read from `.env.local`, gitignored).
 * Public reads don't expose any user-private data and the key is
 * effectively a public app identifier for rate-limiting purposes.
 *
 * Last.fm's documented rate limit is 5 req/sec — well above what we
 * need. We still throttle to a couple hundred ms between calls so a
 * burst of 10 seed tracks doesn't trip anything.
 *
 * Endpoint base: https://ws.audioscrobbler.com/2.0/
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isInBrowser } from "./browser";

const ENDPOINT = "https://ws.audioscrobbler.com/2.0/";
const MIN_INTERVAL_MS = 220;

const API_KEY = (import.meta.env.VITE_LASTFM_API_KEY as string | undefined) ?? "";

export function hasLastfmKey(): boolean {
  return API_KEY.length > 0;
}

let _lastCall = 0;
async function throttle(): Promise<void> {
  const wait = MIN_INTERVAL_MS - (Date.now() - _lastCall);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  _lastCall = Date.now();
}

// ─── Response shapes (only fields we read) ─────────────────────────────────

type LastfmSimilarTracksResponse = {
  similartracks?: {
    track?: Array<{
      name?: string;
      match?: string;
      artist?: { name?: string };
    }>;
  };
  error?: number;
  message?: string;
};

type LastfmSimilarArtistsResponse = {
  similarartists?: {
    artist?: Array<{
      name?: string;
      match?: string;
    }>;
  };
  error?: number;
  message?: string;
};

export type SimilarTrack = {
  artist: string;
  title: string;
  /** 0..1 similarity score from Last.fm. */
  match: number;
};

export type SimilarArtist = {
  name: string;
  match: number;
};

// ─── Public API ────────────────────────────────────────────────────────────

/** Look up tracks similar to `(artist, title)`. Returns up to `limit`
 *  ranked by Last.fm's match score. Returns `[]` on 404 (track not on
 *  Last.fm), no key, browser-dev mode, or any other error — callers
 *  treat absence as "no signal" rather than failure. */
export async function getSimilarTracks(
  artist: string,
  title: string,
  limit = 30,
): Promise<SimilarTrack[]> {
  if (isInBrowser() || !API_KEY || !artist || !title) return [];
  await throttle();
  const url = new URL(ENDPOINT);
  url.searchParams.set("method", "track.getsimilar");
  url.searchParams.set("artist", artist);
  url.searchParams.set("track", title);
  url.searchParams.set("api_key", API_KEY);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", String(limit));
  try {
    const res = await tauriFetch(url.toString());
    if (!res.ok) return [];
    const data = (await res.json()) as LastfmSimilarTracksResponse;
    if (data.error) return [];
    const tracks = data.similartracks?.track ?? [];
    return tracks
      .map((t) => ({
        artist: t.artist?.name ?? "",
        title: t.name ?? "",
        match: parseFloat(t.match ?? "0") || 0,
      }))
      .filter((t) => t.artist && t.title);
  } catch {
    return [];
  }
}

/** Look up artists similar to `artist`. Same failure-as-empty contract
 *  as {@link getSimilarTracks}. */
export async function getSimilarArtists(
  artist: string,
  limit = 30,
): Promise<SimilarArtist[]> {
  if (isInBrowser() || !API_KEY || !artist) return [];
  await throttle();
  const url = new URL(ENDPOINT);
  url.searchParams.set("method", "artist.getsimilar");
  url.searchParams.set("artist", artist);
  url.searchParams.set("api_key", API_KEY);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", String(limit));
  try {
    const res = await tauriFetch(url.toString());
    if (!res.ok) return [];
    const data = (await res.json()) as LastfmSimilarArtistsResponse;
    if (data.error) return [];
    const artists = data.similarartists?.artist ?? [];
    return artists
      .map((a) => ({
        name: a.name ?? "",
        match: parseFloat(a.match ?? "0") || 0,
      }))
      .filter((a) => a.name);
  } catch {
    return [];
  }
}

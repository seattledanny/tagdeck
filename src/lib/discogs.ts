/**
 * Discogs autofill source. Authenticates with an OAuth app's consumer
 * key + secret — for public metadata (database search) Discogs accepts
 * these directly via the `Authorization` header, so we skip the 3-legged
 * user OAuth flow entirely. Auth'd requests get ~60/min, so we throttle to
 * ~1/sec.
 *
 * Routed through the Tauri HTTP plugin (Discogs doesn't send CORS headers
 * for browser fetch, and we need to set User-Agent — forbidden from JS
 * fetch). Discogs is the strongest of our three for DJ-useful genre data:
 * its `style` field carries the specific subgenre (e.g. "Deep House").
 *
 * We pull: release year, genre (prefer `style[0]`, fall back to
 * `genre[0]`), and album (the release title, minus the "Artist - " prefix
 * Discogs prepends).
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isInBrowser } from "./browser";
import { normalizeText } from "./normalize";
import type { TrackMeta } from "./spotify";

const ENDPOINT = "https://api.discogs.com/database/search";
const USER_AGENT = "Groovix-TagDeck/0.1 +https://groovix.app";
const MIN_INTERVAL_MS = 1100;

let _lastCall = 0;
async function throttle(): Promise<void> {
  const wait = MIN_INTERVAL_MS - (Date.now() - _lastCall);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  _lastCall = Date.now();
}

// ─── Response shape (only fields we read) ───────────────────────────────────
type DiscogsResult = {
  title?: string; // "Artist - Release Title"
  year?: string | number;
  genre?: string[];
  style?: string[];
};
export type DiscogsResponse = { results?: DiscogsResult[] };

/** Split Discogs' "Artist - Album" title into its album part. */
function albumFromTitle(title: string | undefined): string | null {
  if (!title) return null;
  const idx = title.indexOf(" - ");
  return idx >= 0 ? title.slice(idx + 3).trim() : title.trim();
}

/**
 * Pure: parse a Discogs search response into TrackMeta. Discogs search has
 * no per-track name in results (it matches server-side on artist+track), so
 * confidence is derived from whether the queried artist appears in the
 * result's "Artist - Album" title. Exported for unit testing.
 */
export function parseDiscogsResponse(
  data: DiscogsResponse,
  artist: string,
  _title: string,
): TrackMeta | null {
  const results = data.results ?? [];
  if (results.length === 0) return null;

  const wantA = normalizeText(artist);
  // Prefer the first result whose title contains the artist; else the first.
  let best = results.find((r) =>
    normalizeText(r.title ?? "").includes(wantA),
  );
  const matchedArtist = !!best;
  if (!best) best = results[0];

  let year: number | null = null;
  if (best.year != null) {
    const y =
      typeof best.year === "number" ? best.year : parseInt(best.year, 10);
    if (!Number.isNaN(y) && y > 1900) year = y;
  }

  let genre: string | null = null;
  if (best.style && best.style.length > 0) genre = best.style[0];
  else if (best.genre && best.genre.length > 0) genre = best.genre[0];

  return {
    year,
    genre,
    album: albumFromTitle(best.title),
    matchedArtist: best.title ?? "",
    matchedTitle: best.title ?? "",
    confidence: matchedArtist ? 0.75 : 0.3,
  };
}

export type DiscogsAuth = { key: string; secret: string };

export async function searchTrackMeta(
  artist: string,
  title: string,
  auth: DiscogsAuth,
): Promise<TrackMeta | null> {
  if (isInBrowser()) return null;
  if (!auth.key || !auth.secret) throw new Error("Discogs key/secret missing");
  await throttle();
  const params = new URLSearchParams({
    artist,
    track: title,
    type: "release",
    per_page: "5",
  });
  const url = `${ENDPOINT}?${params.toString()}`;
  const res = await tauriFetch(url, {
    method: "GET",
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      Authorization: `Discogs key=${auth.key}, secret=${auth.secret}`,
    },
  });
  if (!res.ok) {
    throw new Error(`Discogs ${res.status}`);
  }
  const data = (await res.json()) as DiscogsResponse;
  return parseDiscogsResponse(data, artist, title);
}

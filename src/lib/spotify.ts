/**
 * Spotify playlist fetcher — direct client_credentials grant against the
 * Spotify Web API. For local dev only. Production should proxy through
 * the Groovix Worker (same pattern CrateScrape uses) so the keys stay
 * server-side and the suite shares a single rate-limit pool.
 *
 * Returns the same shape as `mock-playlist.ts`'s ScrapedPlaylist so the
 * UI doesn't need to fork code paths.
 *
 * Credentials are passed in by the caller (read from .env / localStorage /
 * settings UI — that's outside this module's concern).
 */
import type { ScrapedPlaylist, ScrapedTrack } from "../views/scrape/mock-playlist";

const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API_BASE = "https://api.spotify.com/v1";

type Token = { access_token: string; expires_at: number; clientId: string };
let _token: Token | null = null;

async function getToken(clientId: string, clientSecret: string): Promise<string> {
  const now = Date.now() / 1000;
  // Cache is keyed by clientId — if creds change in Settings mid-session,
  // the stale token is dropped instead of reused.
  if (_token && _token.clientId === clientId && _token.expires_at > now + 30) {
    return _token.access_token;
  }
  const body = new URLSearchParams({ grant_type: "client_credentials" });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization:
        "Basic " + btoa(`${clientId}:${clientSecret}`),
    },
    body,
  });
  if (!res.ok) {
    throw new Error(`Spotify token: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  _token = {
    access_token: data.access_token,
    expires_at: now + (data.expires_in ?? 3600),
    clientId,
  };
  return _token.access_token;
}

/** Pull the playlist ID out of a Spotify URL (open.spotify.com or spotify:). */
export function extractPlaylistId(input: string): string | null {
  const trimmed = input.trim();
  const m1 = trimmed.match(/playlist[/:]([a-zA-Z0-9]+)/);
  if (m1) return m1[1].split("?")[0];
  return null;
}

type SpAlbum = {
  name: string;
  release_date?: string;
  images?: Array<{ url: string; width: number; height: number }>;
};
type SpArtist = { id: string; name: string };
type SpTrack = {
  name: string;
  duration_ms: number;
  artists: SpArtist[];
  album?: SpAlbum;
};
type SpPlaylistItem = { track: SpTrack | null };
type SpPlaylistResponse = {
  id: string;
  name: string;
  owner: { display_name: string };
  description: string;
  images?: Array<{ url: string }>;
  followers?: { total: number };
  tracks: {
    items: SpPlaylistItem[];
    total: number;
    next: string | null;
  };
};

async function spotifyGet<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Spotify GET ${url}: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as T;
}

async function fetchAllPlaylistItems(
  id: string,
  token: string,
): Promise<SpPlaylistItem[]> {
  const items: SpPlaylistItem[] = [];
  let url:
    | string
    | null = `${API_BASE}/playlists/${id}/tracks?limit=100&fields=items(track(name,duration_ms,artists(id,name),album(name,release_date,images))),next`;
  while (url) {
    const page: { items: SpPlaylistItem[]; next: string | null } =
      await spotifyGet<{ items: SpPlaylistItem[]; next: string | null }>(
        url,
        token,
      );
    items.push(...page.items);
    url = page.next;
  }
  return items;
}

export type SpotifyCreds = {
  clientId: string;
  clientSecret: string;
};

// ─── Autofill: per-track metadata lookup ────────────────────────────────────

/** Normalize for fuzzy match scoring — drop punctuation/feat/parens. */
function normTitle(s: string): string {
  return (s || "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\s+(feat|featuring|ft|with)\.?\s+.+$/i, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type TrackMeta = {
  year: number | null;
  genre: string | null;
  album: string | null;
  matchedArtist: string;
  matchedTitle: string;
  /** 0..1 confidence that this is the same track (title+artist overlap). */
  confidence: number;
};

type SpSearchTrack = SpTrack & { artists: Array<SpArtist> };
type SpSearchResponse = { tracks?: { items: SpSearchTrack[] } };
type SpArtistFull = { id: string; genres?: string[] };

// Cache artist genres for the session — autofilling a 500-track library hits
// the same artists repeatedly; one lookup each is plenty.
const _artistGenreCache = new Map<string, string[]>();

async function getArtistGenres(
  artistId: string,
  token: string,
): Promise<string[]> {
  if (_artistGenreCache.has(artistId)) return _artistGenreCache.get(artistId)!;
  try {
    const a = await spotifyGet<SpArtistFull>(
      `${API_BASE}/artists/${artistId}`,
      token,
    );
    const genres = a.genres ?? [];
    _artistGenreCache.set(artistId, genres);
    return genres;
  } catch {
    _artistGenreCache.set(artistId, []);
    return [];
  }
}

/** Title-case a Spotify genre slug ("deep house" → "Deep House"). */
function prettyGenre(g: string): string {
  return g
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

/**
 * Look up canonical metadata for a single track by artist + title. Returns
 * the best-matching Spotify track's release year + (artist-level) genre +
 * album, or null if nothing plausible matched.
 */
export async function searchTrackMeta(
  artist: string,
  title: string,
  creds: SpotifyCreds,
): Promise<TrackMeta | null> {
  const token = await getToken(creds.clientId, creds.clientSecret);
  const q = `track:${title} artist:${artist}`.trim();
  const url = `${API_BASE}/search?type=track&limit=5&q=${encodeURIComponent(q)}`;
  const res = await spotifyGet<SpSearchResponse>(url, token);
  const items = res.tracks?.items ?? [];
  if (items.length === 0) return null;

  const wantT = normTitle(title);
  const wantA = normTitle(artist);
  let best: SpSearchTrack | null = null;
  let bestScore = -1;
  for (const it of items) {
    const tScore = normTitle(it.name) === wantT ? 1 : 0;
    const itArtists = it.artists.map((a) => normTitle(a.name));
    const aScore = itArtists.some((a) => a === wantA || wantA.includes(a) || a.includes(wantA))
      ? 1
      : 0;
    const score = tScore + aScore;
    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  }
  if (!best) return null;
  const confidence = bestScore / 2;

  const release = best.album?.release_date;
  let year: number | null = null;
  if (release) {
    const y = parseInt(release.slice(0, 4), 10);
    if (!Number.isNaN(y) && y > 1900) year = y;
  }

  let genre: string | null = null;
  const firstArtistId = best.artists[0]?.id;
  if (firstArtistId) {
    const genres = await getArtistGenres(firstArtistId, token);
    if (genres.length > 0) genre = prettyGenre(genres[0]);
  }

  return {
    year,
    genre,
    album: best.album?.name ?? null,
    matchedArtist: best.artists.map((a) => a.name).join(", "),
    matchedTitle: best.name,
    confidence,
  };
}

export async function fetchPlaylist(
  input: string,
  creds: SpotifyCreds,
): Promise<ScrapedPlaylist> {
  const id = extractPlaylistId(input);
  if (!id) throw new Error("Not a Spotify playlist URL");
  const token = await getToken(creds.clientId, creds.clientSecret);

  // Fetch the playlist metadata + paginated tracks.
  const meta = await spotifyGet<SpPlaylistResponse>(
    `${API_BASE}/playlists/${id}?fields=id,name,owner(display_name),description,images,followers(total),tracks(total,next)`,
    token,
  );
  const items = await fetchAllPlaylistItems(id, token);

  // Build the tracklist + roll up artists / genres / decades / runtime.
  const tracks: ScrapedTrack[] = [];
  const artistCount = new Map<string, number>();
  const decadeCount = new Map<number, number>();
  let totalMs = 0;
  let yearMin: number | null = null;
  let yearMax: number | null = null;

  for (const it of items) {
    const t = it.track;
    if (!t) continue;
    const artist = t.artists.map((a) => a.name).join(", ");
    tracks.push({
      artist,
      title: t.name,
      duration_ms: t.duration_ms,
    });
    totalMs += t.duration_ms;
    for (const a of t.artists) {
      artistCount.set(a.name, (artistCount.get(a.name) ?? 0) + 1);
    }
    const release = t.album?.release_date;
    if (release) {
      const y = parseInt(release.slice(0, 4), 10);
      if (!Number.isNaN(y) && y > 1900) {
        if (yearMin == null || y < yearMin) yearMin = y;
        if (yearMax == null || y > yearMax) yearMax = y;
        const dec = Math.floor(y / 10) * 10;
        decadeCount.set(dec, (decadeCount.get(dec) ?? 0) + 1);
      }
    }
  }

  const topArtists = Array.from(artistCount.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const decades = Array.from(decadeCount.entries())
    .map(([decade, count]) => ({ decade, count }))
    .sort((a, b) => a.decade - b.decade);

  const result: ScrapedPlaylist = {
    source: "spotify",
    name: meta.name,
    owner: meta.owner?.display_name ?? "",
    description: meta.description ?? "",
    image_url: meta.images?.[0]?.url,
    followers: meta.followers?.total ?? 0,
    duration_ms: totalMs,
    track_count: tracks.length,
    year_min: yearMin ?? undefined,
    year_max: yearMax ?? undefined,
    top_artists: topArtists,
    top_genres: [], // Spotify artist-genre lookup is a follow-up
    decades,
    tracks,
  };
  return result;
}

// ─── Playlist search (Inspiration view) ─────────────────────────────────────

/** Compact playlist info for the Inspiration search grid. Mirrors the
 *  `InspirationPlaylist` shape so the same card can render either a
 *  curated entry or a live search result — tags are empty for search
 *  results and the tracklist is fetched lazily when the peek modal
 *  opens. */
export type SpotifyPlaylistSearchResult = {
  id: string;
  name: string;
  description: string;
  owner: string;
  spotify_url: string;
  cover_image_url?: string;
  estimated_tracks?: number;
  followers: number;
};

type SpSearchPlaylistItem = {
  id: string;
  name: string;
  description?: string;
  owner?: { id?: string; display_name?: string };
  external_urls?: { spotify?: string };
  images?: Array<{ url: string; width: number; height: number }>;
  followers?: { total: number };
  tracks?: { total: number };
};

type SpSearchPlaylistsResponse = {
  playlists?: { items?: (SpSearchPlaylistItem | null)[] };
};

/** Hit Spotify's search for playlists matching `query`. Filters out
 *  Spotify-owned editorial playlists (those 404 under client_credentials —
 *  same gotcha as the build-time refresh script). Ranked by Spotify's
 *  own relevance order. Returns `[]` on empty query / fetch errors. */
export async function searchPlaylists(
  query: string,
  creds: SpotifyCreds,
  limit = 24,
): Promise<SpotifyPlaylistSearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  const token = await getToken(creds.clientId, creds.clientSecret);
  const url = new URL(`${API_BASE}/search`);
  url.searchParams.set("type", "playlist");
  url.searchParams.set("q", q);
  url.searchParams.set("limit", String(Math.min(50, Math.max(1, limit))));
  url.searchParams.set("market", "US");
  let data: SpSearchPlaylistsResponse;
  try {
    data = await spotifyGet<SpSearchPlaylistsResponse>(url.toString(), token);
  } catch {
    return [];
  }
  const items = (data.playlists?.items ?? []).filter(
    (p): p is SpSearchPlaylistItem => !!p && !!p.id && !!p.owner,
  );
  return items
    .filter((p) => p.owner?.id !== "spotify")
    .map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description ?? "",
      owner: p.owner?.display_name ?? "Unknown",
      spotify_url:
        p.external_urls?.spotify ?? `https://open.spotify.com/playlist/${p.id}`,
      cover_image_url: pickMidImage(p.images),
      estimated_tracks: p.tracks?.total,
      followers: p.followers?.total ?? 0,
    }));
}

function pickMidImage(
  images: Array<{ url: string; width: number; height: number }> | undefined,
): string | undefined {
  if (!images || images.length === 0) return undefined;
  const mid = images.find((i) => i.width && i.width >= 200 && i.width <= 400);
  return (mid ?? images[0]).url;
}

/** Lazy-fetch just the tracklist for a Spotify playlist by ID — used by
 *  the peek modal when a search-result card is opened (curated cards
 *  already have tracks baked into the JSON). Limited to the first 500
 *  tracks for the same reason the build-time script is capped. */
export async function fetchPlaylistTracksLite(
  playlistId: string,
  creds: SpotifyCreds,
): Promise<Array<{ artist: string; title: string; duration_ms: number | null }>> {
  const token = await getToken(creds.clientId, creds.clientSecret);
  const out: Array<{
    artist: string;
    title: string;
    duration_ms: number | null;
  }> = [];
  let url:
    | string
    | null = `${API_BASE}/playlists/${playlistId}/tracks?limit=100&fields=items(track(name,duration_ms,artists(name))),next`;
  let pageBudget = 5;
  while (url && pageBudget-- > 0) {
    const page: {
      items: Array<{
        track: {
          name: string;
          duration_ms: number;
          artists: Array<{ name: string }>;
        } | null;
      }>;
      next: string | null;
    } = await spotifyGet(url, token);
    for (const item of page.items) {
      const t = item?.track;
      if (!t || !t.name) continue;
      out.push({
        artist: (t.artists ?? [])
          .map((a) => a.name)
          .filter(Boolean)
          .join(", "),
        title: t.name,
        duration_ms: t.duration_ms ?? null,
      });
    }
    url = page.next;
  }
  return out;
}

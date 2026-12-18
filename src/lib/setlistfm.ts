/**
 * Setlist.fm API client — real performance setlists from real venues.
 *
 * Surfaced in the Inspiration view as a "Live setlists" row alongside
 * the curated Spotify playlists. Each setlist becomes one card with the
 * full played tracklist baked in (search responses include songs), so
 * the library-overlap badge works without a second round-trip.
 *
 * Auth: `x-api-key` header. The key is bundled at build time via
 * `VITE_SETLISTFM_API_KEY` (gitignored `.env.local`) — same pattern as
 * Last.fm. Public reads only; no OAuth.
 *
 * Rate limit is documented at 16 req/sec. We throttle to ~200ms between
 * calls so a fan-out across the seed-artist list doesn't trip anything.
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isInBrowser } from "./browser";
import type { InspirationPlaylist } from "./inspiration-board";

const ENDPOINT = "https://api.setlist.fm/rest/1.0";
const MIN_INTERVAL_MS = 220;

const API_KEY =
  (import.meta.env.VITE_SETLISTFM_API_KEY as string | undefined) ?? "";

export function hasSetlistfmKey(): boolean {
  return API_KEY.length > 0;
}

let _lastCall = 0;
async function throttle(): Promise<void> {
  const wait = MIN_INTERVAL_MS - (Date.now() - _lastCall);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  _lastCall = Date.now();
}

// ─── Response shapes (only fields we read) ─────────────────────────────────

type SetlistSong = {
  name?: string;
  /** When the song was performed by someone else originally — for DJ
   *  sets this is almost always populated (DJ plays other artists). */
  cover?: { name?: string };
  /** Pre-show or interlude tracks. Skipped during conversion. */
  tape?: boolean;
};

type SetlistSet = {
  song?: SetlistSong[];
};

type Setlist = {
  id: string;
  /** DD-MM-YYYY per setlist.fm convention. */
  eventDate?: string;
  artist?: { name?: string; mbid?: string };
  venue?: {
    name?: string;
    city?: { name?: string; country?: { name?: string } };
  };
  sets?: { set?: SetlistSet[] };
  url?: string;
};

type SearchSetlistsResponse = {
  setlist?: Setlist[];
  total?: number;
};

// ─── Public API ────────────────────────────────────────────────────────────

/** Fetch the most recent setlists for an artist. Returns at most 20
 *  results (setlist.fm's page size). Returns `[]` on missing key, no
 *  matches, fetch errors — same fail-soft contract as the Last.fm lib. */
export async function searchSetlistsByArtist(
  artistName: string,
  limit = 5,
): Promise<Setlist[]> {
  if (isInBrowser() || !API_KEY || !artistName) return [];
  await throttle();
  const url = new URL(`${ENDPOINT}/search/setlists`);
  url.searchParams.set("artistName", artistName);
  url.searchParams.set("p", "1");
  try {
    const res = await tauriFetch(url.toString(), {
      headers: {
        Accept: "application/json",
        "x-api-key": API_KEY,
        "User-Agent": "Groovix-TagDeck/0.1 (+https://groovix.app)",
      },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as SearchSetlistsResponse;
    const all = data.setlist ?? [];
    // Filter to setlists that actually have songs — many entries are
    // empty stubs (artist booked but no tracklist logged).
    const populated = all.filter((s) => countSongs(s) >= 4);
    return populated.slice(0, limit);
  } catch {
    return [];
  }
}

function countSongs(setlist: Setlist): number {
  let n = 0;
  for (const s of setlist.sets?.set ?? []) {
    for (const song of s.song ?? []) {
      if (!song.tape && song.name) n++;
    }
  }
  return n;
}

/** Convert a setlist.fm response into the `InspirationPlaylist` shape
 *  the card + peek-modal components already consume. `tracks` is filled
 *  in from `sets.set[].song[]`, using `cover.name` (original artist)
 *  when present so the matcher can find them in the local library. */
export function setlistToInspirationPlaylist(
  setlist: Setlist,
): InspirationPlaylist {
  const tracks: { artist: string; title: string; duration_ms: null }[] = [];
  for (const s of setlist.sets?.set ?? []) {
    for (const song of s.song ?? []) {
      if (song.tape || !song.name) continue;
      const artist =
        song.cover?.name ?? setlist.artist?.name ?? "Unknown";
      tracks.push({ artist, title: song.name, duration_ms: null });
    }
  }

  const date = parseSetlistDate(setlist.eventDate);
  const venueName = setlist.venue?.name ?? "Unknown venue";
  const city = setlist.venue?.city?.name ?? "";

  return {
    id: `setlistfm:${setlist.id}`,
    name: `${setlist.artist?.name ?? "Unknown DJ"} @ ${venueName}`,
    description: [
      city,
      date ? formatHumanDate(date) : setlist.eventDate ?? "",
    ]
      .filter(Boolean)
      .join(" · "),
    spotify_url: setlist.url ?? "https://www.setlist.fm",
    curator: setlist.artist?.name ?? "Unknown",
    tags: ["setlist"],
    estimated_tracks: tracks.length,
    cover_image_url: undefined,
    tracks,
  };
}

function parseSetlistDate(s?: string): Date | null {
  if (!s) return null;
  // setlist.fm uses DD-MM-YYYY. Manually parse so we don't get JS Date's
  // locale-dependent guessing.
  const m = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) return null;
  return new Date(parseInt(m[3]), parseInt(m[2]) - 1, parseInt(m[1]));
}

function formatHumanDate(d: Date): string {
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

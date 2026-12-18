/**
 * Curated setlists for the Inspiration view.
 *
 * Seed list of touring DJs/artists whose setlists tend to be
 * well-documented on setlist.fm. We fetch the most recent 1-2 setlists
 * per artist, dedupe by ID, and cache in localStorage for 24h.
 *
 * Setlists already include the played songs in the search response, so
 * the card's overlap badge works out of the box — no lazy fetch needed
 * (unlike Spotify search results).
 */
import type { InspirationPlaylist } from "./inspiration-board";
import {
  hasSetlistfmKey,
  searchSetlistsByArtist,
  setlistToInspirationPlaylist,
} from "./setlistfm";

const CACHE_KEY = "groovix-tagdeck:setlists-v1";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Touring DJs/artists likely to have played sets a DJ would want to
 *  study. Mix of festival headliners and venue residents. Easy to swap
 *  out — edit, re-launch, the next session refreshes its cache. */
const SEED_ARTISTS = [
  "Diplo",
  "Calvin Harris",
  "Marshmello",
  "DJ Snake",
  "David Guetta",
  "Tiësto",
  "Skrillex",
  "Mark Ronson",
];

const PER_ARTIST_LIMIT = 2;
const RESULT_CAP = 8;

type CacheEntry = {
  computedAt: number;
  playlists: InspirationPlaylist[];
};

/** Returns up to {@link RESULT_CAP} setlist cards, cached for 24h. Empty
 *  array if the key is missing or all lookups silently failed. */
export async function fetchCuratedSetlists(): Promise<InspirationPlaylist[]> {
  if (!hasSetlistfmKey()) return [];

  const cached = readCache();
  if (cached) return cached;

  const all = await Promise.all(
    SEED_ARTISTS.map((name) => searchSetlistsByArtist(name, PER_ARTIST_LIMIT)),
  );

  // Flatten + convert + dedupe by id. The throttle inside setlistfm.ts
  // serializes these end-to-end despite the Promise.all — fine for ~8
  // artists.
  const seen = new Set<string>();
  const playlists: InspirationPlaylist[] = [];
  for (const list of all) {
    for (const setlist of list) {
      const pl = setlistToInspirationPlaylist(setlist);
      if (seen.has(pl.id)) continue;
      seen.add(pl.id);
      playlists.push(pl);
    }
  }

  // Most setlist.fm dates come back sorted newest-first, but we
  // interleaved multiple artists. Re-sort so the freshest gigs land at
  // the top of the row.
  playlists.sort((a, b) => {
    const da = extractDateForSort(a.description);
    const db = extractDateForSort(b.description);
    return db - da;
  });

  const top = playlists.slice(0, RESULT_CAP);
  writeCache(top);
  return top;
}

function extractDateForSort(description: string): number {
  // We embedded the human date as the last "·"-separated chunk —
  // parse what we can; failures sort to the bottom.
  const tail = description.split("·").pop()?.trim() ?? "";
  const t = Date.parse(tail);
  return Number.isFinite(t) ? t : 0;
}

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

/** True iff the playlist came from setlist.fm. The Scrape commit path
 *  uses this to switch from URL-mode to pasted-list mode (setlists have
 *  tracks but no Spotify URL). */
export function isSetlistPlaylist(playlist: InspirationPlaylist): boolean {
  return playlist.id.startsWith("setlistfm:");
}

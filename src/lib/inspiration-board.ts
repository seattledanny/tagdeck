/**
 * Inspiration board — curated Spotify playlists DJs can one-click load
 * into the Scrape workflow.
 *
 * The playlist data is bundled JSON, refreshed by
 * `pnpm refresh:inspiration` (see `scripts/refresh_inspiration.mjs`).
 * That script searches Spotify per theme, picks the most-followed
 * user-owned playlist, and writes `inspiration-board.generated.json`.
 * Re-run it whenever the board feels stale — Spotify removes playlists
 * + follower counts drift.
 *
 * Why bundled JSON instead of runtime fetch: Spotify locked down Client
 * Credentials access to editorial / algorithmic playlists in late 2024,
 * AND the desktop app shouldn't ship API secrets. Build-time refresh
 * gives us a fast offline-capable board.
 */
import generated from "./inspiration-board.generated.json";
import { readRotatedCurated } from "./inspiration-refresh";

export type InspirationPlaylistTrack = {
  artist: string;
  title: string;
  duration_ms?: number | null;
};

export type InspirationPlaylist = {
  id: string;
  name: string;
  description: string;
  spotify_url: string;
  curator: string;
  tags: string[];
  estimated_tracks?: number;
  cover_image_url?: string;
  /** Full tracklist (capped at 500), populated by `refresh:inspiration`.
   *  Drives the library-overlap badge + peek modal. Empty for playlists
   *  fetched before the script was extended. */
  tracks?: InspirationPlaylistTrack[];
};

export const CANONICAL_TAGS = [
  // Event types — drive the "where does this play" filter.
  "wedding",
  "corporate",
  "mitzvah",
  "school",
  "club",
  // Wedding moments — specific cues in the program.
  "first-dance",
  "parent-dance",
  "processional",
  "hora",
  "closers",
  // Time-of-event surfaces — different vibes per chapter.
  "cocktail",
  "dinner",
  // Era + vibe.
  "throwback",
  "modern",
  "high-energy",
  "chill",
  // Genre.
  "hip-hop",
  "rock",
  "rnb",
  "pop",
  "country",
  "latin",
] as const;

export type CanonicalTag = (typeof CANONICAL_TAGS)[number];

const PLAYLISTS: InspirationPlaylist[] = generated as InspirationPlaylist[];


export function getInspirationPlaylists(): InspirationPlaylist[] {
  // Prefer the pool-rotated copy from `inspiration-refresh.ts` (a
  // fresh card is sampled per seed per rotation tick). Falls through
  // to the bundled JSON when the pool is empty / stale / never built.
  const rotated = readRotatedCurated();
  if (rotated && rotated.length > 0) return rotated;
  return PLAYLISTS;
}

export function getPlaylistsByTag(tag: string): InspirationPlaylist[] {
  return PLAYLISTS.filter((p) => p.tags.includes(tag));
}

export function getAllTags(): string[] {
  return [...CANONICAL_TAGS];
}

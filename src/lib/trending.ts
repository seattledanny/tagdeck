/**
 * Trending playlists — Spotify-mirrored Billboard / Top 50 USA / TikTok
 * viral / hot rap. Refreshed by `pnpm refresh:trending`
 * (`scripts/refresh_trending.mjs`).
 *
 * Why these are split from the curated inspiration set:
 *   - they update weekly-ish (the curated set is evergreen)
 *   - Spotify's editorial chart playlists 404 under client_credentials,
 *     so we mirror via search for user-maintained chart copies
 *
 * Re-run the refresh script weekly to keep the row current.
 */
import generated from "./trending.generated.json";
import type { InspirationPlaylist } from "./inspiration-board";
import { readRotatedTrending } from "./inspiration-refresh";

const PLAYLISTS: InspirationPlaylist[] = generated as InspirationPlaylist[];

export function getTrendingPlaylists(): InspirationPlaylist[] {
  // Same pool-rotation pattern as `getInspirationPlaylists`. Falls
  // through to bundled JSON when no pool exists yet (first launch,
  // never refreshed) or it's gone stale.
  const rotated = readRotatedTrending();
  if (rotated && rotated.length > 0) return rotated;
  return PLAYLISTS;
}

/**
 * MusicBrainz autofill source. Free, no API key — but it REQUIRES a
 * descriptive User-Agent and asks callers to stay under 1 request/second.
 *
 * Because the Fetch standard forbids setting `User-Agent` from JS, and
 * MusicBrainz has no CORS-friendly browser story, we go through the Tauri
 * HTTP plugin (`@tauri-apps/plugin-http`) — requests run in Rust where we
 * can set the header and skip CORS entirely.
 *
 * We pull: release year (earliest release date on the matched recording),
 * album (first release title), and genre (top community tag, if any —
 * MB genre coverage is sparse, so this is often null).
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isInBrowser } from "./browser";
import { normalizeText } from "./normalize";
import type { TrackMeta } from "./spotify";

const ENDPOINT = "https://musicbrainz.org/ws/2/recording/";
const USER_AGENT = "Groovix-TagDeck/0.1 ( https://groovix.app )";
const MIN_INTERVAL_MS = 1100; // stay comfortably under MB's 1 req/sec

let _lastCall = 0;
async function throttle(): Promise<void> {
  const wait = MIN_INTERVAL_MS - (Date.now() - _lastCall);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  _lastCall = Date.now();
}

// ─── Response shapes (only the fields we read) ──────────────────────────────
type MbArtistCredit = { name: string };
type MbReleaseGroup = { "first-release-date"?: string };
type MbRelease = {
  title?: string;
  date?: string;
  "release-group"?: MbReleaseGroup;
};
type MbTag = { count: number; name: string };
type MbRecording = {
  title?: string;
  "artist-credit"?: MbArtistCredit[];
  releases?: MbRelease[];
  tags?: MbTag[];
};
export type MbResponse = { recordings?: MbRecording[] };

function prettyGenre(g: string): string {
  return g
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

function yearFromRelease(r: MbRelease): number | null {
  const candidates = [r["release-group"]?.["first-release-date"], r.date];
  for (const d of candidates) {
    if (d) {
      const y = parseInt(d.slice(0, 4), 10);
      if (!Number.isNaN(y) && y > 1900) return y;
    }
  }
  return null;
}

/**
 * Pure: turn a MusicBrainz recording-search response into TrackMeta. Picks
 * the recording whose normalized title + artist best matches the query.
 * Exported for unit testing without network.
 */
export function parseMusicBrainzResponse(
  data: MbResponse,
  artist: string,
  title: string,
): TrackMeta | null {
  const recs = data.recordings ?? [];
  if (recs.length === 0) return null;

  const wantT = normalizeText(title);
  const wantA = normalizeText(artist);
  let best: MbRecording | null = null;
  let bestScore = -1;
  for (const r of recs) {
    const tScore = normalizeText(r.title ?? "") === wantT ? 1 : 0;
    const credit = (r["artist-credit"] ?? []).map((a) => normalizeText(a.name));
    const aScore = credit.some(
      (a) => a === wantA || wantA.includes(a) || a.includes(wantA),
    )
      ? 1
      : 0;
    const score = tScore + aScore;
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  if (!best) return null;

  // Earliest release year across the recording's releases.
  let year: number | null = null;
  for (const rel of best.releases ?? []) {
    const y = yearFromRelease(rel);
    if (y != null && (year == null || y < year)) year = y;
  }

  const album = best.releases?.[0]?.title ?? null;

  let genre: string | null = null;
  const tags = (best.tags ?? []).slice().sort((a, b) => b.count - a.count);
  if (tags.length > 0 && tags[0].name) genre = prettyGenre(tags[0].name);

  return {
    year,
    genre,
    album,
    matchedArtist: (best["artist-credit"] ?? []).map((a) => a.name).join(", "),
    matchedTitle: best.title ?? title,
    confidence: bestScore / 2,
  };
}

export async function searchTrackMeta(
  artist: string,
  title: string,
): Promise<TrackMeta | null> {
  if (isInBrowser()) return null;
  await throttle();
  const query = `recording:"${title}" AND artist:"${artist}"`;
  const url = `${ENDPOINT}?query=${encodeURIComponent(query)}&fmt=json&limit=5&inc=releases+tags`;
  const res = await tauriFetch(url, {
    method: "GET",
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`MusicBrainz ${res.status}`);
  }
  const data = (await res.json()) as MbResponse;
  return parseMusicBrainzResponse(data, artist, title);
}

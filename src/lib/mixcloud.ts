/**
 * Mixcloud API client — public reads only, no auth required.
 *
 * Used to surface real DJ mixes (not concerts, not Spotify playlists) on
 * the Inspiration board. Mixcloud is a DJ-mix platform — each upload is
 * a multi-artist live set, often from working wedding/event DJs.
 * Tracklist quality varies wildly per uploader; cards whose tracklists
 * come back empty render without an overlap badge.
 *
 * Endpoints:
 *   - `https://api.mixcloud.com/search/?type=cloudcast&q=…` — mix search
 *   - `https://app.mixcloud.com/graphql` — tracklists
 *
 * IMPORTANT: tracklists do NOT live in the REST detail endpoint — the
 * `sections` field on the REST response is empty for everyone, even
 * mixes that clearly have tracklists on mixcloud.com. The only working
 * source is the GraphQL `cloudcastLookup` query with username + slug
 * variables. This bit a previous integration; mark it down.
 *
 * No rate limit documented but we throttle to ~200ms between requests to
 * stay friendly.
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isInBrowser } from "./browser";
import type { InspirationPlaylist } from "./inspiration-board";

const REST_BASE = "https://api.mixcloud.com";
const GRAPHQL_URL = "https://app.mixcloud.com/graphql";
const MIN_INTERVAL_MS = 220;

let _lastCall = 0;
async function throttle(): Promise<void> {
  const wait = MIN_INTERVAL_MS - (Date.now() - _lastCall);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  _lastCall = Date.now();
}

// ─── Response shapes ───────────────────────────────────────────────────────

type SearchPicture = {
  medium?: string;
  large?: string;
  "320wx320h"?: string;
};

type SearchUser = {
  username?: string;
  name?: string;
};

type SearchMix = {
  key?: string;
  name?: string;
  slug?: string;
  url?: string;
  audio_length?: number;
  play_count?: number;
  favorite_count?: number;
  user?: SearchUser;
  pictures?: SearchPicture;
};

type SearchResponse = {
  data?: SearchMix[];
};

type GraphqlSection = {
  __typename?: string;
  artistName?: string;
  songName?: string;
};

type GraphqlCloudcastLookup = {
  name?: string;
  audioLength?: number;
  sections?: GraphqlSection[];
};

type GraphqlResponse = {
  data?: { cloudcastLookup?: GraphqlCloudcastLookup | null };
  errors?: unknown;
};

// ─── Public types ──────────────────────────────────────────────────────────

export type MixcloudMix = {
  /** Mixcloud's URL-style key, e.g. `/some-dj/summer-mix-2025/`. */
  key: string;
  name: string;
  user_name: string;
  user_display_name: string;
  /** Full public URL on mixcloud.com. */
  url: string;
  audio_length_sec: number;
  play_count: number;
  favorite_count: number;
  cover_image_url?: string;
};

// ─── Public API ────────────────────────────────────────────────────────────

/** Search Mixcloud for mixes matching `query`. Returns up to `limit`
 *  results ranked by Mixcloud's own relevance. Returns `[]` in browser
 *  dev / fetch errors. */
export async function searchMixcloudMixes(
  query: string,
  limit = 10,
): Promise<MixcloudMix[]> {
  if (isInBrowser() || !query.trim()) return [];
  await throttle();
  const url = new URL(`${REST_BASE}/search/`);
  url.searchParams.set("type", "cloudcast");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  try {
    const res = await tauriFetch(url.toString());
    if (!res.ok) return [];
    const data = (await res.json()) as SearchResponse;
    return (data.data ?? []).flatMap((m): MixcloudMix[] => {
      if (!m.key || !m.name) return [];
      return [
        {
          key: m.key,
          name: m.name,
          user_name: m.user?.username ?? "",
          user_display_name: m.user?.name ?? m.user?.username ?? "Unknown DJ",
          url:
            m.url ??
            `https://www.mixcloud.com${m.key.startsWith("/") ? "" : "/"}${m.key}`,
          audio_length_sec: m.audio_length ?? 0,
          play_count: m.play_count ?? 0,
          favorite_count: m.favorite_count ?? 0,
          cover_image_url:
            m.pictures?.["320wx320h"] ?? m.pictures?.medium ?? m.pictures?.large,
        },
      ];
    });
  } catch {
    return [];
  }
}

const TRACKLIST_QUERY = `
  query Tracklist($lookup: CloudcastLookup!) {
    cloudcastLookup(lookup: $lookup) {
      name
      audioLength
      sections {
        __typename
        ... on TrackSection { artistName songName }
      }
    }
  }
`;

/** Parse a Mixcloud key like `/some-dj/summer-mix-2025/` into
 *  the `{username, slug}` shape the GraphQL endpoint wants. Returns
 *  null when the key doesn't fit. */
function parseMixKey(mixKey: string): { username: string; slug: string } | null {
  // Strip leading + trailing slashes, split on /.
  const parts = mixKey.replace(/^\/+|\/+$/g, "").split("/");
  if (parts.length < 2) return null;
  return { username: parts[0], slug: parts[1] };
}

/** Fetch the tracklist for a mix via its key. Returns `[]` when the
 *  uploader didn't tag tracks (very common — caller should filter
 *  these out before showing the card). */
export async function fetchMixcloudTracklist(
  mixKey: string,
): Promise<{ artist: string; title: string }[]> {
  if (isInBrowser() || !mixKey) return [];
  const lookup = parseMixKey(mixKey);
  if (!lookup) return [];
  await throttle();
  try {
    const res = await tauriFetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: TRACKLIST_QUERY,
        variables: { lookup },
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as GraphqlResponse;
    const sections = data.data?.cloudcastLookup?.sections ?? [];
    const out: { artist: string; title: string }[] = [];
    const seen = new Set<string>();
    for (const s of sections) {
      if (s.__typename !== "TrackSection") continue;
      const artist = (s.artistName ?? "").trim();
      const title = (s.songName ?? "").trim();
      if (!artist || !title) continue;
      // Mixcloud occasionally returns the same tracklist duplicated —
      // dedupe by normalized (artist|title).
      const dedupeKey = `${artist.toLowerCase()}|${title.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({ artist, title });
    }
    return out;
  } catch {
    return [];
  }
}

// ─── Conversion to InspirationPlaylist ─────────────────────────────────────

/** Format a length-in-seconds as "1h 23m" / "45m" for the card
 *  description. */
function formatLength(seconds: number): string {
  if (!seconds || seconds <= 0) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds - h * 3600) / 60);
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** Convert a Mixcloud mix (plus its lazily-fetched tracks) to the
 *  `InspirationPlaylist` shape the rest of the Inspiration UI consumes.
 *  Tracks default to `[]` when the uploader didn't tag them. */
export function mixcloudToInspirationPlaylist(
  mix: MixcloudMix,
  tracks: { artist: string; title: string }[],
  editorialTags: string[],
): InspirationPlaylist {
  const lengthLabel = formatLength(mix.audio_length_sec);
  const parts = [
    mix.user_display_name,
    lengthLabel,
    mix.favorite_count > 0
      ? `${mix.favorite_count.toLocaleString()} faves`
      : null,
  ].filter(Boolean);
  return {
    id: `mixcloud:${mix.key}`,
    name: mix.name,
    description: parts.join(" · "),
    spotify_url: mix.url,
    curator: mix.user_display_name,
    tags: editorialTags,
    estimated_tracks: tracks.length > 0 ? tracks.length : undefined,
    cover_image_url: mix.cover_image_url,
    tracks: tracks.map((t) => ({
      artist: t.artist,
      title: t.title,
      duration_ms: null,
    })),
  };
}

/**
 * Apple Music "Top Songs" via the public RSS feed.
 *
 * Apple publishes its charts as JSON at
 * `https://rss.applemarketingtools.com/api/v2/{country}/music/most-played/{count}/songs.json`.
 * It's free, no auth, no rate limit documented. The feed updates
 * daily-ish. Same fail-soft contract as the Billboard scraper: returns
 * `[]` on any error so the Charts row's other cards still render.
 *
 * Pattern is the original `rss.applemarketingtools.com` URL serves a
 * redirect to `rss.marketingtools.apple.com`. Both domains are in the
 * Tauri capability allow-list so following the redirect is fine.
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isInBrowser } from "./browser";

const FEED_URL_TEMPLATE = (
  country: string,
  feed: string,
  count: number,
  kind: string,
) =>
  `https://rss.applemarketingtools.com/api/v2/${country}/music/${feed}/${count}/${kind}.json`;

/** Catalog of Apple Music feeds we surface. Apple's chart variety is
 *  thinner than Billboard's but the `most-played` + `new-music` split
 *  carries enough signal for two distinct cards. */
export type AppleMusicChartConfig = {
  id: string;
  /** Apple feed slug — `most-played`, `new-music`, etc. */
  feed: string;
  /** ISO country code. */
  country: string;
  /** Number of entries the feed returns (Apple caps at 100). */
  count: number;
  /** Display name on the card. */
  name: string;
  description: string;
  tags: string[];
};

export const APPLE_MUSIC_CHARTS: readonly AppleMusicChartConfig[] = [
  // ── US-centered feeds ────────────────────────────────────────────
  {
    id: "top-songs-us",
    feed: "most-played",
    country: "us",
    count: 100,
    name: "Apple Music · Top Songs (US)",
    description:
      "Apple Music's daily Top Songs (US) — pulled live from the public RSS feed.",
    tags: ["trending", "pop", "chart"],
  },
  {
    id: "new-songs-us",
    feed: "new-music",
    country: "us",
    count: 50,
    name: "Apple Music · New Songs (US)",
    description:
      "Just-released tracks that are charting on Apple Music — discovery layer.",
    tags: ["trending", "modern", "chart"],
  },
  {
    id: "coming-soon-us",
    feed: "coming-soon",
    country: "us",
    count: 25,
    name: "Apple Music · Coming Soon (US)",
    description:
      "Pre-release tracks Apple is teeing up — heads-up for what'll be everywhere next month.",
    tags: ["trending", "modern", "chart"],
  },
  // ── Country variations — cultural variety for mixed crowds ───────
  {
    id: "top-songs-gb",
    feed: "most-played",
    country: "gb",
    count: 50,
    name: "Apple Music · Top Songs (UK)",
    description:
      "What's hot in the UK — different rotation than the US chart, useful for international weddings.",
    tags: ["trending", "pop", "chart"],
  },
  {
    id: "top-songs-mx",
    feed: "most-played",
    country: "mx",
    count: 50,
    name: "Apple Music · Top Songs (Mexico)",
    description:
      "Mexico's Top Songs — reggaeton, regional Mexican, Latin pop. Wedding-essential for Latin gigs.",
    tags: ["trending", "latin", "high-energy", "chart"],
  },
  {
    id: "top-songs-ca",
    feed: "most-played",
    country: "ca",
    count: 50,
    name: "Apple Music · Top Songs (Canada)",
    description:
      "Canadian chart — often surfaces tracks a few weeks before the US picks them up.",
    tags: ["trending", "pop", "chart"],
  },
  {
    id: "top-songs-br",
    feed: "most-played",
    country: "br",
    count: 50,
    name: "Apple Music · Top Songs (Brazil)",
    description:
      "Brazil's chart — funk, sertanejo, Latin pop. Good for Portuguese-speaking guests + diverse Latin crowds.",
    tags: ["trending", "latin", "high-energy", "chart"],
  },
];

// ─── Response shape (only fields we read) ─────────────────────────────────

type AppleMusicEntry = {
  artistName?: string;
  name?: string;
  artworkUrl100?: string;
  contentAdvisoryRating?: string;
};

type AppleMusicFeedResponse = {
  feed?: {
    title?: string;
    updated?: string;
    results?: AppleMusicEntry[];
  };
};

export type AppleMusicChartEntry = {
  rank: number;
  artist: string;
  title: string;
  explicit: boolean;
};

export type AppleMusicChart = {
  title: string;
  updated: string;
  cover_image_url?: string;
  entries: AppleMusicChartEntry[];
};

/** Fetch one Apple Music feed (`most-played`, `new-music`, etc.) and
 *  return its tracks. Returns null on any error so the caller can skip
 *  the card. */
export async function fetchAppleMusicFeed(
  feed: string,
  count: number,
  country: string,
): Promise<AppleMusicChart | null> {
  if (isInBrowser()) return null;
  try {
    const res = await tauriFetch(
      FEED_URL_TEMPLATE(country, feed, count, "songs"),
      {
        headers: {
          Accept: "application/json",
        },
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as AppleMusicFeedResponse;
    const entries = data.feed?.results ?? [];
    const out: AppleMusicChartEntry[] = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e.artistName || !e.name) continue;
      out.push({
        rank: i + 1,
        artist: e.artistName,
        title: e.name,
        // Apple's flag literal is "Explict" (sic). Any non-empty
        // rating means explicit content.
        explicit: !!e.contentAdvisoryRating,
      });
    }
    if (out.length === 0) return null;
    return {
      title: data.feed?.title ?? "Apple Music Top Songs",
      updated: data.feed?.updated ?? "",
      // Use the first entry's artwork as the chart cover — Apple
      // doesn't publish a chart-level cover image.
      cover_image_url: entries[0]?.artworkUrl100?.replace(
        /\/100x100bb\.jpg$/i,
        "/600x600bb.jpg",
      ),
      entries: out,
    };
  } catch {
    return null;
  }
}

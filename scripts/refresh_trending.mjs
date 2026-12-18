#!/usr/bin/env node
/**
 * Refresh the "Trending now" row from the Spotify API.
 *
 * Sibling to `refresh_inspiration.mjs` — same Spotify token, same
 * search-by-theme, same output JSON shape. Different because the seed
 * queries here target user-maintained mirrors of the live charts:
 *   - Billboard Hot 100
 *   - Spotify Top 50 USA
 *   - TikTok viral
 *   - Spotify Viral 50
 *   - Pop hits this week
 *   - Hot rap
 *
 * Those mirrors update weekly-ish — way faster than the curated
 * inspiration set. So they're kept in a separate JSON + a separate
 * refresh script (`pnpm refresh:trending`), so you can re-pull just
 * the trending data without churning the curated grid.
 *
 * Spotify's own editorial playlists ("Today's Top Hits" etc.) 404 under
 * client_credentials since late 2024, which is why we mirror via search.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const APP_ROOT = resolve(__dirname, "..");
const OUT_PATH = join(APP_ROOT, "src/lib/trending.generated.json");

const CURRENT_YEAR = new Date().getFullYear();

/** @type {Array<{id: string, query: string, description: string, tags: string[], minTracks?: number}>} */
const SEEDS = [
  {
    id: "billboard-hot-100",
    query: `billboard hot 100 ${CURRENT_YEAR}`,
    description: "Mirror of this week's Billboard Hot 100 — the radio mainstream.",
    tags: ["trending", "pop"],
    minTracks: 50,
  },
  {
    id: "spotify-top-50-usa",
    query: `top 50 usa ${CURRENT_YEAR}`,
    description: "Mirror of Spotify's Top 50 USA — what's actually being streamed.",
    tags: ["trending", "pop"],
    minTracks: 40,
  },
  {
    id: "tiktok-viral",
    query: `tiktok viral ${CURRENT_YEAR}`,
    description: "Songs going viral on TikTok — non-negotiable for school + mitzvah work.",
    tags: ["trending", "modern"],
    minTracks: 40,
  },
  {
    id: "spotify-viral-50",
    query: `viral hits ${CURRENT_YEAR}`,
    description: "Songs surging in streams — the breakout candidates before they hit the chart.",
    tags: ["trending", "modern"],
    minTracks: 30,
  },
  {
    id: "pop-this-week",
    query: `top hits this week ${CURRENT_YEAR}`,
    description: "Current pop rotation — wedding-safe, corporate-safe, sing-along-safe.",
    tags: ["trending", "pop"],
    minTracks: 40,
  },
  {
    id: "hot-rap",
    query: `hot rap songs ${CURRENT_YEAR}`,
    description: "What's hot in hip-hop right now — for the late-floor energy lift.",
    tags: ["trending", "hip-hop"],
    minTracks: 30,
  },
];

// ─── Spotify auth (duplicated from refresh_inspiration.mjs — small enough
//     that sharing a module isn't worth the build setup) ──────────────────

function loadDotEnv() {
  // Keys come from the shell, or from .env.local in the app folder (git-ignored).
  const env = { ...process.env };
  const path = join(APP_ROOT, ".env.local");
  let text = "";
  try { text = readFileSync(path, "utf8"); } catch { return env; }
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.+?)\s*$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].replace(/^["']|["']$/g, ""); // shell wins
  }
  return env;
}

async function getToken(env) {
  const id = env.SPOTIPY_CLIENT_ID;
  const secret = env.SPOTIPY_CLIENT_SECRET;
  if (!id || !secret) {
    throw new Error(
      "Missing SPOTIPY_CLIENT_ID / SPOTIPY_CLIENT_SECRET in the environment or .env.local",
    );
  }
  const auth = Buffer.from(`${id}:${secret}`).toString("base64");
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) {
    throw new Error(`Spotify token failed: ${res.status} ${await res.text()}`);
  }
  const j = await res.json();
  return j.access_token;
}

async function searchPlaylists(token, query, limit = 20) {
  const url = new URL("https://api.spotify.com/v1/search");
  url.searchParams.set("type", "playlist");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("market", "US");
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(
      `search "${query}" failed: ${res.status} ${await res.text()}`,
    );
  }
  const j = await res.json();
  return (j.playlists?.items ?? []).filter((p) => p && p.id && p.owner);
}

async function fetchPlaylistDetail(token, id) {
  const url = new URL(`https://api.spotify.com/v1/playlists/${id}`);
  url.searchParams.set(
    "fields",
    "id,name,description,external_urls,owner(display_name,id),followers(total),tracks(total),images",
  );
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    console.warn(`  detail ${id} → ${res.status}`);
    return null;
  }
  return await res.json();
}

async function fetchPlaylistTracks(token, id) {
  const out = [];
  let url = new URL(`https://api.spotify.com/v1/playlists/${id}/tracks`);
  url.searchParams.set(
    "fields",
    "items(track(name,duration_ms,artists(name))),next",
  );
  url.searchParams.set("limit", "100");
  let pageBudget = 5;
  while (url && pageBudget-- > 0) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      console.warn(`  tracks ${id} → ${res.status}`);
      break;
    }
    const j = await res.json();
    for (const item of j.items ?? []) {
      const t = item?.track;
      if (!t || !t.name) continue;
      const artist = (t.artists ?? [])
        .map((a) => a.name)
        .filter(Boolean)
        .join(", ");
      out.push({
        artist,
        title: t.name,
        duration_ms: t.duration_ms ?? null,
      });
    }
    url = j.next ? new URL(j.next) : null;
    await sleep(120);
  }
  return out;
}

function pickCover(images) {
  if (!Array.isArray(images) || images.length === 0) return undefined;
  const mid = images.find((i) => i.width && i.width >= 200 && i.width <= 400);
  return (mid ?? images[0]).url;
}

async function pickBestForSeed(token, seed, excludedIds) {
  const candidates = await searchPlaylists(token, seed.query, 20);
  const eligible = candidates.filter((c) => {
    if (c.owner?.id === "spotify") return false;
    if (excludedIds.has(c.id)) return false;
    const declared = c.tracks?.total ?? 0;
    return declared >= (seed.minTracks ?? 30);
  });
  if (eligible.length === 0) {
    console.warn(`  no eligible candidates for "${seed.query}"`);
    return null;
  }
  const top = eligible.slice(0, 6);
  const detailed = [];
  for (const c of top) {
    if (excludedIds.has(c.id)) continue;
    const d = await fetchPlaylistDetail(token, c.id);
    if (d) detailed.push(d);
    await sleep(120);
  }
  if (detailed.length === 0) return null;
  detailed.sort(
    (a, b) => (b.followers?.total ?? 0) - (a.followers?.total ?? 0),
  );
  return detailed[0];
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
  const env = loadDotEnv();
  const token = await getToken(env);
  console.log(`✓ Spotify token acquired (${token.length} chars)`);

  const out = [];
  // Track Spotify playlist IDs we've already picked so a later seed's
  // search doesn't surface the same chart-mirror twice (search returns
  // the same most-followed playlist for several similar queries).
  const pickedIds = new Set();
  for (const seed of SEEDS) {
    process.stdout.write(`→ ${seed.id} … `);
    try {
      const pl = await pickBestForSeed(token, seed, pickedIds);
      if (!pl) {
        console.log("SKIP (no unique match)");
        continue;
      }
      pickedIds.add(pl.id);
      const tracks = await fetchPlaylistTracks(token, pl.id);
      const entry = {
        id: `trending:${seed.id}`,
        name: pl.name,
        description: seed.description,
        spotify_url:
          pl.external_urls?.spotify ??
          `https://open.spotify.com/playlist/${pl.id}`,
        curator: pl.owner?.display_name ?? "Unknown",
        tags: seed.tags,
        estimated_tracks: pl.tracks?.total ?? undefined,
        cover_image_url: pickCover(pl.images),
        tracks,
        followers: pl.followers?.total ?? 0,
      };
      console.log(
        `${pl.name.slice(0, 40)} · ${tracks.length}/${entry.estimated_tracks ?? "?"} tr · ${entry.followers.toLocaleString()} flw`,
      );
      out.push(entry);
    } catch (e) {
      console.log(`ERROR ${e.message}`);
    }
    await sleep(180);
  }

  const final = out.map(({ followers: _ignored, ...rest }) => rest);
  writeFileSync(OUT_PATH, JSON.stringify(final, null, 2) + "\n");
  console.log(`\n✓ Wrote ${final.length} playlists → ${OUT_PATH}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

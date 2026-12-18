#!/usr/bin/env node
/**
 * Refresh the Inspiration board from the Spotify API.
 *
 * Why a build-time script: Spotify's editorial / algorithmic playlists
 * (Today's Top Hits etc.) 404 against client_credentials since late 2024,
 * so the board has to point at *user-owned* public playlists. Picking
 * good ones by hand is tedious + they rot — a script that searches for
 * each theme and picks the most-followed user playlist gives us a
 * refreshable source of truth. Output is bundled JSON, so the desktop
 * app never needs the API secret at runtime.
 *
 * Inputs:
 *   - SPOTIPY_CLIENT_ID / SPOTIPY_CLIENT_SECRET from the environment or .env.local
 *
 * Output:
 *   - src/lib/inspiration-board.generated.json
 *
 * Re-run with `pnpm refresh:inspiration` whenever the board feels stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const APP_ROOT = resolve(__dirname, "..");
const OUT_PATH = join(APP_ROOT, "src/lib/inspiration-board.generated.json");

// ─── Seed list ──────────────────────────────────────────────────────────────
// Editorial layer: one entry per card. `query` drives the Spotify search;
// the script picks the top-follower public user playlist and stitches in
// real metadata (cover, title, owner, track count). `tags` + `description`
// are the editorial overrides we keep stable regardless of which playlist
// the search lands on.

/** @type {Array<{id: string, query: string, description: string, tags: string[], curator_override?: string, minTracks?: number}>} */
const SEEDS = [
  {
    id: "wedding-first-dances",
    query: "first dance wedding",
    description:
      "Slow, romantic openers — the song every couple agonizes over.",
    tags: ["wedding", "chill"],
    minTracks: 30,
  },
  {
    id: "wedding-reception-bangers",
    query: "wedding reception party hits",
    description: "Floor-fillers that work at every wedding, every year.",
    tags: ["wedding", "high-energy", "pop"],
    minTracks: 60,
  },
  {
    id: "modern-pop-2025",
    query: "pop hits 2025",
    description: "The current radio rotation.",
    tags: ["modern", "pop", "high-energy"],
    minTracks: 40,
  },
  {
    id: "80s-prom-night",
    query: "80s prom night",
    description: "Big-hair anthems and synth-soaked slow dances.",
    tags: ["throwback", "rock", "pop"],
    minTracks: 40,
  },
  {
    id: "90s-throwback-rnb",
    query: "90s r&b slow jams",
    description:
      "Smooth, slow-jam-ready, every wedding's late-night sweet spot.",
    tags: ["throwback", "rnb", "chill"],
    minTracks: 40,
  },
  {
    id: "2000s-throwback-hits",
    query: "2000s throwback party hits",
    description: "Crunk, pop-punk, club rap — the messy good stuff.",
    tags: ["throwback", "pop", "hip-hop"],
    minTracks: 50,
  },
  {
    id: "2010s-pop-hits",
    query: "2010s pop hits",
    description: "EDM-pop, festival anthems — the millennial canon.",
    tags: ["throwback", "pop", "high-energy"],
    minTracks: 50,
  },
  {
    id: "hip-hop-classics",
    query: "classic hip hop old school",
    description:
      "Golden era through early 2010s — requests that never stop coming.",
    tags: ["hip-hop", "throwback", "high-energy"],
    minTracks: 50,
  },
  {
    id: "club-anthems",
    query: "club anthems peak time",
    description: "Peak-time energy, big drops, no breathers.",
    tags: ["club", "high-energy", "modern"],
    minTracks: 40,
  },
  {
    id: "yacht-rock-classics",
    query: "yacht rock",
    description: "Soft-rock cruise-deck staples — cocktail-hour gold.",
    tags: ["corporate", "chill", "rock", "throwback"],
    minTracks: 30,
  },
  {
    id: "corporate-cocktail-hour",
    query: "cocktail jazz lounge instrumental",
    description: "Inoffensive groove for mingling — no f-bombs.",
    tags: ["corporate", "chill"],
    minTracks: 30,
  },
  {
    id: "country-line-dance",
    query: "country line dance",
    description: "Boot-scoot staples plus the modern crossovers.",
    tags: ["country", "high-energy", "wedding"],
    minTracks: 20,
  },
  {
    id: "latin-floor-fillers",
    query: "reggaeton latin party",
    description: "Reggaeton, Bad Bunny, salsa — the bilingual sure-things.",
    tags: ["latin", "high-energy", "modern"],
    minTracks: 40,
  },
  {
    id: "indie-chill-cocktail",
    query: "indie chill mellow",
    description: "Mellow indie / alt for slow rooms and welcome music.",
    tags: ["chill", "rock", "modern"],
    minTracks: 30,
  },

  // ── Event canons — moment-specific staples per gig type ─────────────────
  {
    id: "wedding-first-dance",
    query: "first dance wedding songs",
    description:
      "First-dance options — romantic, mid-tempo, lyrically safe-bet.",
    tags: ["wedding", "first-dance", "chill"],
    minTracks: 40,
  },
  {
    id: "wedding-parent-dance",
    query: "mother son father daughter dance",
    description:
      "Parent-dance options — mother-son + father-daughter staples in one place.",
    tags: ["wedding", "parent-dance", "chill"],
    minTracks: 30,
  },
  {
    id: "wedding-processional",
    query: "wedding processional ceremony songs",
    description: "Ceremony cues — processional + recessional candidates.",
    tags: ["wedding", "processional", "chill"],
    minTracks: 25,
  },
  {
    id: "wedding-closers",
    query: "last dance wedding closers",
    description:
      "End-of-night closers — Don't Stop Believin', New York New York, the canon.",
    tags: ["wedding", "closers", "high-energy"],
    minTracks: 30,
  },
  {
    id: "wedding-hora",
    query: "jewish wedding hora hava nagila",
    description:
      "Hora set — Hava Nagila, Siman Tov, the must-haves for a Jewish wedding.",
    tags: ["wedding", "mitzvah", "hora", "high-energy"],
    minTracks: 15,
  },
  {
    id: "bar-bat-mitzvah",
    query: "bar bat mitzvah party songs",
    description:
      "Mitzvah dance floor — clean Top 40 + crowd games + hora staples.",
    tags: ["mitzvah", "school", "high-energy", "pop"],
    minTracks: 50,
  },
  {
    id: "school-dance-clean",
    query: "school dance clean hits 2026",
    description:
      "School-dance ready — current Top 40 with clean-version coverage.",
    tags: ["school", "modern", "pop", "high-energy"],
    minTracks: 40,
  },
];

// ─── Spotify auth ───────────────────────────────────────────────────────────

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

// ─── Search + pick ──────────────────────────────────────────────────────────
// Spotify search returns up to 50 playlists at a time. We pull a page,
// filter out null entries (the API returns sparse results), filter out
// official Spotify-owned playlists (which 404 on detail fetch under
// client_credentials), require a minimum track count, then pick by
// follower count after a detail fetch.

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
  // `fields` keeps the response small + reliable. `followers.total` and
  // `tracks.total` are what we sort by; everything else feeds the JSON.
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

/** Fetch the full tracklist for a playlist, paged 100 at a time. Returns
 *  a compact `{artist, title, duration_ms}` per track — that's the shape
 *  the matcher expects, and it keeps the bundled JSON small. Local tracks
 *  (user-uploaded MP3s in someone's Spotify desktop client) come back
 *  with `track === null` and get filtered out. */
async function fetchPlaylistTracks(token, id) {
  const out = [];
  let url = new URL(`https://api.spotify.com/v1/playlists/${id}/tracks`);
  url.searchParams.set(
    "fields",
    "items(track(name,duration_ms,artists(name))),next",
  );
  url.searchParams.set("limit", "100");
  // Hard cap at 5 pages (500 tracks). Some seed playlists have 1k+
  // tracks; we cap to keep the bundled JSON sane and the matcher fast.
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
  // Spotify returns largest → smallest. Prefer a mid-size image (~300px)
  // so the bundled JSON references something the card can load fast.
  if (!Array.isArray(images) || images.length === 0) return undefined;
  const mid = images.find((i) => i.width && i.width >= 200 && i.width <= 400);
  return (mid ?? images[0]).url;
}

async function pickBestForSeed(token, seed, excludedIds) {
  const candidates = await searchPlaylists(token, seed.query, 20);
  // Filter: must NOT be Spotify-owned (those 404), must NOT already have
  // been picked by another seed (so we don't render the same playlist
  // twice when several similar queries resolve to the same chart-mirror),
  // and must have enough tracks declared in the search snippet.
  const eligible = candidates.filter((c) => {
    if (c.owner?.id === "spotify") return false;
    if (excludedIds && excludedIds.has(c.id)) return false;
    const declared = c.tracks?.total ?? 0;
    return declared >= (seed.minTracks ?? 30);
  });
  if (eligible.length === 0) {
    console.warn(`  no eligible candidates for "${seed.query}"`);
    return null;
  }
  // Detail-fetch top 6 candidates and pick by follower count. We don't
  // detail-fetch all 20 because rate budget — top 6 is enough overlap.
  const top = eligible.slice(0, 6);
  const detailed = [];
  for (const c of top) {
    if (excludedIds && excludedIds.has(c.id)) continue;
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
  // Track picked Spotify playlist IDs so different canon seeds don't
  // both land on the same mega-playlist (the first dance / parent dance
  // queries in particular tend to share the same top mirror).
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
      // Pull the actual tracklist so we can compute library overlap +
      // power the click-to-peek modal at runtime without another API
      // round-trip from the app.
      const tracks = await fetchPlaylistTracks(token, pl.id);
      const entry = {
        id: seed.id,
        name: pl.name,
        description: seed.description,
        spotify_url:
          pl.external_urls?.spotify ??
          `https://open.spotify.com/playlist/${pl.id}`,
        curator: seed.curator_override ?? pl.owner?.display_name ?? "Unknown",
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

  // Strip the `followers` count before writing — it's debug-only, not
  // part of the InspirationPlaylist type the app consumes.
  const final = out.map(({ followers: _ignored, ...rest }) => rest);
  writeFileSync(OUT_PATH, JSON.stringify(final, null, 2) + "\n");
  console.log(`\n✓ Wrote ${final.length} playlists → ${OUT_PATH}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

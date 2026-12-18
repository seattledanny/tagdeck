/**
 * Seeds for the Inspiration board's Curated + Trending surfaces.
 *
 * These mirror the seed arrays in `scripts/refresh_inspiration.mjs` +
 * `scripts/refresh_trending.mjs` exactly. Both copies exist because:
 *   - the .mjs scripts run under Node at build-time and don't have
 *     access to the TS module graph,
 *   - the runtime Refresh button (in InspirationView) runs the same
 *     picker logic against these seeds to surface fresh playlists
 *     without needing the CLI.
 * If you edit one, edit the other.
 *
 * `query` drives Spotify search. `tags`, `description`, `curator_override`
 * (when set) are the editorial layer we keep stable regardless of which
 * playlist the search lands on.
 */

export type InspirationSeed = {
  id: string;
  query: string;
  description: string;
  tags: string[];
  minTracks?: number;
  curator_override?: string;
};

export const CURATED_SEEDS: readonly InspirationSeed[] = [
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
  // ── Event canons — moment-specific staples per gig type ─────────────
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

const CURRENT_YEAR = new Date().getFullYear();

export const TRENDING_SEEDS: readonly InspirationSeed[] = [
  {
    id: "billboard-hot-100",
    query: `billboard hot 100 ${CURRENT_YEAR}`,
    description:
      "Mirror of this week's Billboard Hot 100 — the radio mainstream.",
    tags: ["trending", "pop"],
    minTracks: 50,
  },
  {
    id: "spotify-top-50-usa",
    query: `top 50 usa ${CURRENT_YEAR}`,
    description:
      "Mirror of Spotify's Top 50 USA — what's actually being streamed.",
    tags: ["trending", "pop"],
    minTracks: 40,
  },
  {
    id: "tiktok-viral",
    query: `tiktok viral ${CURRENT_YEAR}`,
    description:
      "Songs going viral on TikTok — non-negotiable for school + mitzvah work.",
    tags: ["trending", "modern"],
    minTracks: 40,
  },
  {
    id: "spotify-viral-50",
    query: `viral hits ${CURRENT_YEAR}`,
    description:
      "Songs surging in streams — the breakout candidates before they hit the chart.",
    tags: ["trending", "modern"],
    minTracks: 30,
  },
  {
    id: "pop-this-week",
    query: `top hits this week ${CURRENT_YEAR}`,
    description:
      "Current pop rotation — wedding-safe, corporate-safe, sing-along-safe.",
    tags: ["trending", "pop"],
    minTracks: 40,
  },
  {
    id: "hot-rap",
    query: `hot rap songs ${CURRENT_YEAR}`,
    description:
      "What's hot in hip-hop right now — for the late-floor energy lift.",
    tags: ["trending", "hip-hop"],
    minTracks: 30,
  },
];

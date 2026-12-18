/**
 * Mock Spotify playlist for the Scrape view visual port.
 *
 * Real Spotify integration lands later via the Groovix Worker (the same
 * proxy CrateScrape uses) — keeps the credentials server-side and gets
 * us a single rate-limit pool across the suite. Until then, the Scrape
 * view runs against this static fixture so the layout can be designed +
 * iterated without the network in the loop.
 */

export type ScrapedTrack = {
  artist: string;
  title: string;
  duration_ms: number;
};

export type ScrapedArtist = {
  name: string;
  count: number;
};

export type ScrapedGenre = {
  name: string;
  count: number;
};

export type ScrapedDecade = {
  decade: number; // e.g. 1990, 2010
  count: number;
};

export type ScrapedPlaylist = {
  source: "spotify" | "list" | "apple_music" | "deezer";
  name: string;
  owner?: string;
  description?: string;
  image_url?: string;
  followers?: number;
  duration_ms: number;
  track_count: number;
  year_min?: number;
  year_max?: number;
  top_artists: ScrapedArtist[];
  top_genres: ScrapedGenre[];
  decades: ScrapedDecade[];
  tracks: ScrapedTrack[];
};

const TRACK_FIXTURES: Array<[string, string, number]> = [
  ["The Weeknd", "Blinding Lights", 200_040],
  ["Tyler, The Creator", "EARFQUAKE", 190_080],
  ["Doja Cat", "Paint The Town Red", 230_400],
  ["Olivia Rodrigo", "Vampire", 219_300],
  ["Dua Lipa", "Houdini", 226_613],
  ["SZA", "Snooze", 201_546],
  ["Travis Scott", "FE!N (feat. Playboi Carti)", 192_310],
  ["Taylor Swift", "Cruel Summer", 178_426],
  ["Jack Harlow", "Lovin On Me", 137_667],
  ["Beyoncé", "TEXAS HOLD 'EM", 233_413],
  ["Sabrina Carpenter", "Espresso", 175_000],
  ["Kendrick Lamar", "Not Like Us", 274_192],
  ["Billie Eilish", "BIRDS OF A FEATHER", 210_373],
  ["Hozier", "Too Sweet", 246_493],
  ["Ariana Grande", "we can't be friends", 228_385],
  ["Chappell Roan", "Good Luck, Babe!", 218_423],
  ["Benson Boone", "Beautiful Things", 179_133],
  ["Future, Metro Boomin", "Like That", 271_426],
  ["Drake", "Family Matters", 469_625],
  ["Post Malone", "I Had Some Help (feat. Morgan Wallen)", 178_280],
  ["Shaboozey", "A Bar Song (Tipsy)", 171_000],
  ["Charli xcx", "360", 134_640],
  ["Tate McRae", "greedy", 131_872],
  ["Noah Kahan", "Stick Season", 182_640],
  ["Bruno Mars, Lady Gaga", "Die With A Smile", 251_667],
  ["Teddy Swims", "Lose Control", 211_320],
  ["FloyyMenor, Cris MJ", "GATA ONLY", 200_640],
  ["Myke Towers", "LALA", 192_000],
  ["Bad Bunny", "MONACO", 264_000],
  ["Peso Pluma, Eslabon Armado", "Ella Baila Sola", 165_493],
  ["Linkin Park", "The Emptiness Machine", 190_226],
  ["The Beatles", "Now And Then", 248_133],
];

export const MOCK_PLAYLIST: ScrapedPlaylist = {
  source: "spotify",
  name: "Today's Top Hits",
  owner: "Spotify",
  description:
    "The hottest 50. Cover: Sabrina Carpenter. Curated by Spotify's editorial team.",
  image_url: undefined, // forces the fallback-initials cover
  followers: 36_900_000,
  duration_ms: TRACK_FIXTURES.reduce((s, [, , ms]) => s + ms, 0),
  track_count: TRACK_FIXTURES.length,
  year_min: 2019,
  year_max: 2024,
  top_artists: [
    { name: "Taylor Swift", count: 4 },
    { name: "Drake", count: 3 },
    { name: "The Weeknd", count: 2 },
    { name: "SZA", count: 2 },
    { name: "Dua Lipa", count: 2 },
    { name: "Bad Bunny", count: 2 },
    { name: "Doja Cat", count: 2 },
    { name: "Tate McRae", count: 2 },
  ],
  top_genres: [
    { name: "Pop", count: 14 },
    { name: "Hip Hop", count: 9 },
    { name: "R&B", count: 6 },
    { name: "Latin", count: 4 },
    { name: "Country", count: 3 },
    { name: "Rock", count: 2 },
  ],
  decades: [
    { decade: 1970, count: 1 },
    { decade: 1980, count: 0 },
    { decade: 1990, count: 0 },
    { decade: 2000, count: 0 },
    { decade: 2010, count: 4 },
    { decade: 2020, count: 27 },
  ].filter((d) => d.count > 0),
  tracks: TRACK_FIXTURES.map(([artist, title, duration_ms]) => ({
    artist,
    title,
    duration_ms,
  })),
};

export function formatMs(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatTrackDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatFollowers(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, "") + "k";
  return String(n);
}

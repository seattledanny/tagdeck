/**
 * Genre normalization — collapse raw ID3 genre tags into ~20 canonical
 * buckets useful for a wedding DJ. Direct port of CrateScrape v1's
 * dj_crates/genre_map.py so users see the same buckets across the suite.
 *
 * Mapping is substring-based and ORDER-SENSITIVE: each bucket has a
 * list of substrings; the first bucket whose substring fires wins. So
 * "pop rock" lands in Rock (Rock fires before Pop), "pop rap" lands
 * in Hip-Hop / Rap (rap before pop). Order is tuned against a real
 * wedding-DJ library — change with care.
 *
 * bucketForGenre(raw) is the only public entry point. Returns one of
 * the BUCKET_ORDER strings, or "Other" when nothing matches.
 */

const BUCKETS: Array<readonly [string, readonly string[]]> = [
  // Specific subgenres FIRST so they don't get caught by broader buckets.
  ["80s", ["80s"]],
  ["Holiday", ["holiday", "christmas", "xmas"]],
  // Rock family before Pop ("pop rock" → Rock).
  ["Metal / Punk", ["metal", "punk"]],
  ["Indie", ["indie"]],
  ["Rock", ["rock"]],
  // Hip-Hop before Pop ("pop rap" → Hip-Hop).
  [
    "Hip-Hop / Rap",
    ["hip hop", "hip-hop", "rap", "gangsta", "conscious", "trap", "drill"],
  ],
  ["R&B / Soul", ["r&b", "rnb", "r and b", "neo soul", "soul"]],
  ["Top 40", ["top 40", "top40"]],
  ["Country", ["country"]],
  [
    "Latin / Hispanic",
    [
      "latin",
      "salsa",
      "reggaeton",
      "bachata",
      "merengue",
      "cumbia",
      "mariachi",
      "mexican",
      "spanish",
      "banda",
      "hispanic",
      "tropical",
      "urbano",
    ],
  ],
  ["Reggae / Caribbean", ["reggae", "dancehall", "soca", "ska"]],
  ["Disco", ["disco"]],
  ["Funk", ["funk"]],
  // House/Electronic before Dance ("tech house" → House/Electronic).
  [
    "House / Electronic",
    [
      "house",
      "trance",
      "techno",
      "dubstep",
      "drum and bass",
      "dnb",
      "drum n bass",
      "breakbeat",
      "ambient",
      "idm",
      "electronic",
      "electronica",
      "electro",
    ],
  ],
  ["Dance / EDM", ["dance", "edm"]],
  ["Jazz", ["jazz", "swing", "big band", "bebop"]],
  ["Folk / Acoustic", ["acoustic", "folk"]],
  ["World", ["world", "african", "k-pop", "j-pop", "afrobeat", "afrobeats"]],
  // Pop is last so more-specific genres above win.
  ["Pop", ["pop", "ballad"]],
];

/** Display order for the genre drawer chips. Different from match-
 * priority order — DJs scan this visually so it's grouped by feel. */
export const BUCKET_ORDER: string[] = [
  "Pop",
  "Top 40",
  "Hip-Hop / Rap",
  "R&B / Soul",
  "Rock",
  "Indie",
  "Country",
  "Latin / Hispanic",
  "Reggae / Caribbean",
  "Disco",
  "Funk",
  "House / Electronic",
  "Dance / EDM",
  "Folk / Acoustic",
  "Jazz",
  "80s",
  "Metal / Punk",
  "Holiday",
  "World",
  "Other",
];

const WS_RE = /\s+/g;

/** Map a raw ID3 genre string to one of the canonical buckets. */
export function bucketForGenre(raw: string | null | undefined): string {
  if (!raw) return "Other";
  const s = String(raw).toLowerCase().trim().replace(WS_RE, " ");
  if (!s) return "Other";
  for (const [bucket, needles] of BUCKETS) {
    for (const n of needles) {
      if (s.includes(n)) return bucket;
    }
  }
  return "Other";
}

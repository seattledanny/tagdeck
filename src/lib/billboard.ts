/**
 * Billboard Hot 100 scraper.
 *
 * Billboard doesn't publish a public chart API and the third-party
 * mirrors (Kworb, RapidAPI) either don't cover Hot 100 or require a
 * paid key. So we scrape the SSR'd HTML at
 * https://www.billboard.com/charts/hot-100/ — entries are in the
 * page's initial render (not hydrated client-side), so a plain
 * `fetch` is enough.
 *
 * Each chart row is a `<ul class="o-chart-results-list-row"
 * data-detail-target="N">` where N is the rank. Inside it the song
 * title sits in an `<h3 id="title-of-a-story" class="c-title a-font-basic …">`
 * and the artist is the first `<a href="https://www.billboard.com/artist/…">`
 * that follows it.
 *
 * Brittle: if Billboard's chart layout changes, the regexes go stale
 * silently and the row hides itself. Mitigation: the row falls back to
 * empty without breaking the rest of Inspiration, and we cache the
 * last good parse for 24h so a momentary hiccup doesn't blank it.
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isInBrowser } from "./browser";

const BILLBOARD_BASE = "https://www.billboard.com/charts";

/** Catalog of Billboard charts we surface in the Charts row. All of
 *  these are rendered with the same SSR HTML structure
 *  (`o-chart-results-list-row` + `data-detail-target` + the same h3
 *  title + artist-link pattern), so the parser handles them
 *  uniformly. */
export type BillboardChartConfig = {
  /** Internal id; gets the `billboard:` prefix downstream. */
  id: string;
  /** URL slug — appended to `BILLBOARD_BASE`. */
  slug: string;
  /** Display name on the card. */
  name: string;
  /** Editorial description; can mention what the chart's good for. */
  description: string;
  /** Tags surfaced on the card + used by the local cross-source
   *  filter when the user searches. */
  tags: string[];
};

export const BILLBOARD_CHARTS: readonly BillboardChartConfig[] = [
  {
    id: "hot-100",
    slug: "hot-100",
    name: "Billboard Hot 100",
    description: "The flagship weekly chart — top 100 songs across every genre.",
    tags: ["trending", "pop", "chart"],
  },
  {
    id: "hot-r-and-b-hip-hop-songs",
    slug: "hot-r-and-b-hip-hop-songs",
    name: "Hot R&B / Hip-Hop Songs",
    description:
      "Late-night reception fuel — what's hot in R&B + hip-hop right now.",
    tags: ["trending", "hip-hop", "rnb", "chart"],
  },
  {
    id: "dance-electronic-songs",
    slug: "dance-electronic-songs",
    name: "Hot Dance / Electronic Songs",
    description:
      "EDM, house, dance-pop — the floor-fillers for club-leaning gigs.",
    tags: ["trending", "club", "high-energy", "chart"],
  },
  {
    id: "hot-latin-songs",
    slug: "hot-latin-songs",
    name: "Hot Latin Songs",
    description:
      "Reggaeton, Latin pop, urbano — the bilingual sure-thing chart.",
    tags: ["trending", "latin", "high-energy", "chart"],
  },
  {
    id: "hot-country-songs",
    slug: "hot-country-songs",
    name: "Hot Country Songs",
    description:
      "Country chart — modern crossovers + line-dance staples both surface here.",
    tags: ["trending", "country", "chart"],
  },
  {
    id: "tiktok-billboard-top-50",
    slug: "tiktok-billboard-top-50",
    name: "TikTok Billboard Top 50",
    description:
      "What's going viral on TikTok — non-negotiable for school dances + mitzvahs.",
    tags: ["trending", "modern", "pop", "chart"],
  },
  {
    id: "adult-contemporary",
    slug: "adult-contemporary",
    name: "Adult Contemporary",
    description:
      "Soft pop, mature radio rotation — corporate cocktail hour safe.",
    tags: ["trending", "corporate", "chill", "chart"],
  },
  {
    id: "hot-rock-songs",
    slug: "hot-rock-songs",
    name: "Hot Rock & Alternative Songs",
    description:
      "Modern rock + alt-pop — for indie weddings + late-floor energy lifts.",
    tags: ["trending", "rock", "chart"],
  },
];

/** Convenience for the chart URL — exported so the card can deep-link
 *  to billboard.com when the user hits "Open." */
export function billboardChartUrl(slug: string): string {
  return `${BILLBOARD_BASE}/${slug}/`;
}
// Pretending to be Safari avoids the JS-required wall Billboard
// sometimes serves to unidentified UAs.
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) " +
  "Version/17.0 Safari/605.1.15";

export type BillboardEntry = {
  rank: number;
  artist: string;
  title: string;
};

/** Decode HTML entities the chart titles commonly carry (`&amp;`,
 *  `&#039;`, etc.). DOMParser would be simpler but every place we'd
 *  use this is server-render-safe-ish so we keep it manual. */
function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function cleanWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Parse one Billboard `o-chart-results-list-row` block into a
 *  `{ rank, title, artist }` triple. Returns null when either field
 *  can't be located. */
function parseEntry(rank: number, block: string): BillboardEntry | null {
  // Song title — h3 with `c-title  a-font-basic` (note double-space,
  // intentional in Billboard's markup). The class on every-other h3
  // in the row is different (`a-font-secondary-fancy-s`), which
  // happens to differentiate the song title from the songwriter +
  // label sub-tags.
  const titleMatch = block.match(
    /<h3[^>]*class="c-title\s+a-font-basic[^"]*"[^>]*>([\s\S]*?)<\/h3>/i,
  );
  if (!titleMatch) return null;
  const title = cleanWhitespace(
    decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, "")),
  );
  if (!title) return null;

  // Artist — the first artist link AFTER the title block. The
  // `/artist/{slug}/` path is distinctive enough that any other link
  // pattern (e.g. /charts/) won't match.
  const afterTitle = block.slice(titleMatch.index! + titleMatch[0].length);
  const artistMatch = afterTitle.match(
    /<a[^>]*href="https?:\/\/www\.billboard\.com\/artist\/[^"]+"[^>]*>([\s\S]*?)<\/a>/i,
  );
  if (!artistMatch) return null;
  const artist = cleanWhitespace(
    decodeHtmlEntities(artistMatch[1].replace(/<[^>]+>/g, "")),
  );
  if (!artist) return null;

  return { rank, artist, title };
}

/** Pull a Billboard chart by its URL slug and parse the entries.
 *  Returns an empty array on any failure — the caller hides the card
 *  in that case so the rest of Inspiration keeps working. */
export async function fetchBillboardChart(
  slug: string,
): Promise<BillboardEntry[]> {
  if (isInBrowser()) return [];
  try {
    const res = await tauriFetch(billboardChartUrl(slug), {
      headers: {
        "User-Agent": USER_AGENT,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
      },
    });
    if (!res.ok) return [];
    const html = await res.text();
    // Split the doc into chart-row blocks. The opening tag carries the
    // rank in `data-detail-target="N"`; we slice from one row to the
    // next so the title/artist regexes only see the current entry.
    const rowRe =
      /<ul[^>]*class="o-chart-results-list-row[^"]*"[^>]*data-detail-target="(\d+)"[^>]*>/g;
    const rowStarts: { rank: number; start: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = rowRe.exec(html))) {
      rowStarts.push({ rank: parseInt(m[1], 10), start: m.index });
    }
    const out: BillboardEntry[] = [];
    for (let i = 0; i < rowStarts.length; i++) {
      const block = html.slice(
        rowStarts[i].start,
        i + 1 < rowStarts.length ? rowStarts[i + 1].start : undefined,
      );
      const entry = parseEntry(rowStarts[i].rank, block);
      if (entry) out.push(entry);
    }
    // Billboard returns ranks 1..100 in source order but defensive
    // sort anyway in case they ever ship out of order.
    out.sort((a, b) => a.rank - b.rank);
    return out;
  } catch {
    return [];
  }
}

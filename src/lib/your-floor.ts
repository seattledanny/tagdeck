/**
 * "Your floor" — surfaces the songs you've actually played most at each
 * event type, sourced from the local `plays` + `events` tables.
 *
 * Why this is the most valuable Inspiration row for a working event DJ:
 * the rest are educated guesses based on what other people play. This
 * row is *what works for your crowds* — it's literally your gig
 * archive, ranked by floor count.
 *
 * One card per event type that has ≥{@link MIN_PLAYS_PER_TYPE} total
 * plays in the last 5 years. Each card holds the top
 * {@link TRACKS_PER_CARD} tracks for that event type.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";
import type {
  InspirationPlaylist,
  InspirationPlaylistTrack,
} from "./inspiration-board";

const TRACKS_PER_CARD = 30;
const MIN_PLAYS_PER_TYPE = 30;
const MIN_PLAYS_PER_TRACK = 2;

type EventTypeKey = "wedding" | "corporate" | "private" | "club" | "other";

const EVENT_TYPE_LABELS: Record<EventTypeKey, string> = {
  wedding: "Your wedding floor",
  corporate: "Your corporate floor",
  private: "Your private-event floor",
  club: "Your club floor",
  other: "Your other-events floor",
};

const EVENT_TYPE_DESCRIPTIONS: Record<EventTypeKey, string> = {
  wedding: "Top tracks across your weddings — the songs that actually filled the floor.",
  corporate: "Top tracks from your corporate gigs — safe, dance-floor-tested.",
  private: "Top tracks from your private parties — mitzvahs, birthdays, anniversaries.",
  club: "Top tracks from your club / late-night sets.",
  other: "Top tracks across the rest of your gigs.",
};

// ─── DB plumbing ───────────────────────────────────────────────────────────

let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
let _dbUuid: string | null = null;

async function getDb() {
  const driveId = await getActiveDriveId();
  if (_db && _dbUuid === driveId) return _db;
  if (_db && _dbUuid !== driveId) {
    try {
      await _db.close();
    } catch {
      /* ignore */
    }
    _db = null;
  }
  const dbPath = await getActiveLibraryDbPath();
  _db = await Database.load(`sqlite:${dbPath}`);
  _dbUuid = driveId;
  return _db;
}

// ─── Public API ────────────────────────────────────────────────────────────

export async function buildYourFloorPlaylists(): Promise<InspirationPlaylist[]> {
  if (isInBrowser()) return [];
  try {
    const db = await getDb();

    // Per-type gig counts — drives the description ("from your last N
    // weddings") and the inclusion threshold.
    const gigCountRows = (await db.select(
      `SELECT e.type AS event_type, COUNT(DISTINCT e.date) AS gigs, COUNT(p.id) AS plays
         FROM events e
         JOIN plays p ON p.gig_date = e.date
        WHERE e.type IS NOT NULL AND e.type != ''
          AND e.date >= date('now', '-5 years')
        GROUP BY e.type`,
    )) as Array<{ event_type: string; gigs: number; plays: number }>;

    const out: InspirationPlaylist[] = [];

    for (const row of gigCountRows) {
      const eventType = row.event_type as EventTypeKey;
      if (!(eventType in EVENT_TYPE_LABELS)) continue;
      if (row.plays < MIN_PLAYS_PER_TYPE) continue;

      // Top tracks for this event type. We GROUP BY normalized
      // artist/title so multiple files of the same song collapse into
      // one row, then return the canonical artist/title from any one
      // of them (MAX() is arbitrary but stable per group).
      const trackRows = (await db.select(
        `SELECT MAX(p.artist) AS artist, MAX(p.title) AS title, COUNT(*) AS plays
           FROM events e
           JOIN plays p ON p.gig_date = e.date
          WHERE e.type = ?
            AND p.artist IS NOT NULL AND p.title IS NOT NULL
            AND p.artist != '' AND p.title != ''
            AND e.date >= date('now', '-5 years')
          GROUP BY p.norm_artist, p.norm_title
         HAVING plays >= ?
          ORDER BY plays DESC
          LIMIT ?`,
        [eventType, MIN_PLAYS_PER_TRACK, TRACKS_PER_CARD],
      )) as Array<{ artist: string; title: string; plays: number }>;

      if (trackRows.length === 0) continue;

      const tracks: InspirationPlaylistTrack[] = trackRows.map((t) => ({
        artist: t.artist,
        title: t.title,
        duration_ms: null,
      }));

      const description =
        EVENT_TYPE_DESCRIPTIONS[eventType] +
        ` (Based on ${row.gigs} gig${row.gigs === 1 ? "" : "s"}.)`;

      out.push({
        id: `your-floor:${eventType}`,
        name: EVENT_TYPE_LABELS[eventType],
        description,
        // No URL — the Scrape commit path branches on this prefix and
        // formats tracks as a pasted list instead.
        spotify_url: "",
        curator: "Your Serato history",
        tags: ["your-floor", eventType],
        estimated_tracks: tracks.length,
        cover_image_url: undefined,
        tracks,
      });
    }

    // Wedding gigs first since that's likely the bread-and-butter event
    // type for the typical event DJ; corporate / private next; club /
    // other last.
    const priority: Record<EventTypeKey, number> = {
      wedding: 0,
      corporate: 1,
      private: 2,
      club: 3,
      other: 4,
    };
    out.sort((a, b) => {
      const ta = a.id.split(":")[1] as EventTypeKey;
      const tb = b.id.split(":")[1] as EventTypeKey;
      return (priority[ta] ?? 9) - (priority[tb] ?? 9);
    });

    return out;
  } catch {
    return [];
  }
}

/** True iff this playlist came from the local plays history. The Scrape
 *  commit path uses this to switch from URL-mode to pasted-list mode. */
export function isYourFloorPlaylist(playlist: InspirationPlaylist): boolean {
  return playlist.id.startsWith("your-floor:");
}

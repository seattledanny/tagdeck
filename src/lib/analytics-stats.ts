/**
 * Year + Performance stats for the Analytics tabs.
 *
 * All queries are against the `plays` + `events` tables on the active
 * drive's `library.db`. SQL stays simple — GROUP BY normalized fields
 * + ORDER BY count DESC — because the indexes (`idx_plays_norm_artist`,
 * `idx_plays_norm_title`, `idx_plays_gig_date`, `idx_events_type`)
 * already cover every query here. Even a 9K-play history finishes the
 * heaviest of these in <20ms.
 *
 * All functions return empty arrays / null on failure so the Analytics
 * cards can render their own "no data yet" empty states without the
 * page crashing.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";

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

// ─── Headline stats ────────────────────────────────────────────────────────

export type YearStats = {
  year: number;
  totalPlays: number;
  totalGigs: number;
  uniqueArtists: number;
  uniqueTracks: number;
  avgTracksPerGig: number;
};

/** Aggregate stats for a year window. `year=null` → all-time. */
export async function getYearStats(
  year: number | null,
): Promise<YearStats | null> {
  if (isInBrowser()) return null;
  try {
    const db = await getDb();
    const where = year != null
      ? `WHERE substr(gig_date, 1, 4) = ?`
      : "";
    const params = year != null ? [String(year)] : [];

    const [agg] = (await db.select(
      `SELECT
         COUNT(*) AS total_plays,
         COUNT(DISTINCT gig_date) AS total_gigs,
         COUNT(DISTINCT norm_artist) AS unique_artists,
         COUNT(DISTINCT norm_artist || '|' || norm_title) AS unique_tracks
       FROM plays
       ${where}`,
      params,
    )) as Array<{
      total_plays: number;
      total_gigs: number;
      unique_artists: number;
      unique_tracks: number;
    }>;

    if (!agg || agg.total_plays === 0) return null;

    return {
      year: year ?? new Date().getFullYear(),
      totalPlays: agg.total_plays,
      totalGigs: agg.total_gigs,
      uniqueArtists: agg.unique_artists,
      uniqueTracks: agg.unique_tracks,
      avgTracksPerGig:
        agg.total_gigs > 0
          ? Math.round((agg.total_plays / agg.total_gigs) * 10) / 10
          : 0,
    };
  } catch {
    return null;
  }
}

// ─── Top tracks / artists ──────────────────────────────────────────────────

export type TopTrack = {
  artist: string;
  title: string;
  plays: number;
};

export type TopArtist = {
  artist: string;
  plays: number;
  tracks: number;
};

export async function getTopTracks(
  year: number | null,
  limit = 25,
): Promise<TopTrack[]> {
  if (isInBrowser()) return [];
  try {
    const db = await getDb();
    const where = [
      "artist IS NOT NULL AND title IS NOT NULL",
      "artist != '' AND title != ''",
    ];
    const params: (string | number)[] = [];
    if (year != null) {
      where.push("substr(gig_date, 1, 4) = ?");
      params.push(String(year));
    }
    params.push(limit);
    const rows = (await db.select(
      `SELECT MAX(artist) AS artist, MAX(title) AS title, COUNT(*) AS plays
       FROM plays
       WHERE ${where.join(" AND ")}
       GROUP BY norm_artist, norm_title
       ORDER BY plays DESC
       LIMIT ?`,
      params,
    )) as Array<{ artist: string; title: string; plays: number }>;
    return rows.map((r) => ({
      artist: r.artist,
      title: r.title,
      plays: r.plays,
    }));
  } catch {
    return [];
  }
}

export async function getTopArtists(
  year: number | null,
  limit = 25,
): Promise<TopArtist[]> {
  if (isInBrowser()) return [];
  try {
    const db = await getDb();
    const where = ["artist IS NOT NULL AND artist != ''"];
    const params: (string | number)[] = [];
    if (year != null) {
      where.push("substr(gig_date, 1, 4) = ?");
      params.push(String(year));
    }
    params.push(limit);
    const rows = (await db.select(
      `SELECT
         MAX(artist) AS artist,
         COUNT(*) AS plays,
         COUNT(DISTINCT norm_title) AS tracks
       FROM plays
       WHERE ${where.join(" AND ")}
       GROUP BY norm_artist
       ORDER BY plays DESC
       LIMIT ?`,
      params,
    )) as Array<{ artist: string; plays: number; tracks: number }>;
    return rows.map((r) => ({
      artist: r.artist,
      plays: r.plays,
      tracks: r.tracks,
    }));
  } catch {
    return [];
  }
}

// ─── Event-type breakdown ──────────────────────────────────────────────────

export type EventTypeBreakdown = {
  eventType: string;
  gigs: number;
  plays: number;
  avgTracksPerGig: number;
  topTrack: { artist: string; title: string } | null;
};

export async function getEventTypeBreakdown(
  year: number | null,
): Promise<EventTypeBreakdown[]> {
  if (isInBrowser()) return [];
  try {
    const db = await getDb();
    const where = ["e.type IS NOT NULL AND e.type != ''"];
    const params: (string | number)[] = [];
    if (year != null) {
      where.push("substr(e.date, 1, 4) = ?");
      params.push(String(year));
    }
    const rows = (await db.select(
      `SELECT
         e.type AS event_type,
         COUNT(DISTINCT e.date) AS gigs,
         COUNT(p.id) AS plays
       FROM events e
       LEFT JOIN plays p ON p.gig_date = e.date
       WHERE ${where.join(" AND ")}
       GROUP BY e.type
       ORDER BY gigs DESC`,
      params,
    )) as Array<{ event_type: string; gigs: number; plays: number }>;

    // For each event type, also find its top track (one query per
    // type — still fast for the 5 event types we expect).
    const out: EventTypeBreakdown[] = [];
    for (const r of rows) {
      const topTrack = await fetchTopTrackForEventType(r.event_type, year);
      out.push({
        eventType: r.event_type,
        gigs: r.gigs,
        plays: r.plays,
        avgTracksPerGig: r.gigs > 0 ? Math.round(r.plays / r.gigs) : 0,
        topTrack,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchTopTrackForEventType(
  eventType: string,
  year: number | null,
): Promise<{ artist: string; title: string } | null> {
  try {
    const db = await getDb();
    const where = ["e.type = ?", "p.artist != ''", "p.title != ''"];
    const params: (string | number)[] = [eventType];
    if (year != null) {
      where.push("substr(e.date, 1, 4) = ?");
      params.push(String(year));
    }
    const rows = (await db.select(
      `SELECT MAX(p.artist) AS artist, MAX(p.title) AS title
       FROM events e
       JOIN plays p ON p.gig_date = e.date
       WHERE ${where.join(" AND ")}
       GROUP BY p.norm_artist, p.norm_title
       ORDER BY COUNT(*) DESC
       LIMIT 1`,
      params,
    )) as Array<{ artist: string; title: string }>;
    return rows[0] ? { artist: rows[0].artist, title: rows[0].title } : null;
  } catch {
    return null;
  }
}

// ─── Monthly trend ─────────────────────────────────────────────────────────

export type MonthlyPlays = {
  /** ISO `YYYY-MM`. */
  month: string;
  plays: number;
  gigs: number;
};

/** Plays + gigs grouped by month for the last `months` months ending
 *  on the current month. Used by the trend line chart. */
export async function getMonthlyPlays(
  months = 12,
): Promise<MonthlyPlays[]> {
  if (isInBrowser()) return [];
  try {
    const db = await getDb();
    const rows = (await db.select(
      `SELECT
         substr(gig_date, 1, 7) AS month,
         COUNT(*) AS plays,
         COUNT(DISTINCT gig_date) AS gigs
       FROM plays
       WHERE gig_date >= date('now', '-${months} months')
       GROUP BY substr(gig_date, 1, 7)
       ORDER BY month`,
    )) as Array<{ month: string; plays: number; gigs: number }>;
    return rows;
  } catch {
    return [];
  }
}

// ─── Set position (early / middle / late / closer) ────────────────────────
// Tracks the rank position within each gig — early = first 25% of the
// session, mid = 25-50%, peak = 50-75%, closer = last 25%. Useful for
// "what songs work at peak time?" gut-checking.

export type SetPositionBucket = {
  bucket: "openers" | "early" | "peak" | "closers";
  label: string;
  plays: number;
  percent: number;
};

export async function getSetPositionDistribution(
  year: number | null,
): Promise<SetPositionBucket[]> {
  if (isInBrowser()) return [];
  try {
    const db = await getDb();
    const where = ["track_order IS NOT NULL"];
    const params: string[] = [];
    if (year != null) {
      where.push("substr(gig_date, 1, 4) = ?");
      params.push(String(year));
    }
    // Window functions arrived in SQLite 3.25 — plenty long ago. We
    // bucket on quartile of (track_order / max_per_gig).
    const rows = (await db.select(
      `WITH gig_size AS (
         SELECT gig_date, session_part, MAX(track_order) AS max_pos
         FROM plays
         WHERE ${where.join(" AND ")}
         GROUP BY gig_date, session_part
       )
       SELECT
         CASE
           WHEN p.track_order = 1 THEN 'openers'
           WHEN CAST(p.track_order AS REAL) / NULLIF(g.max_pos, 0) <= 0.25 THEN 'early'
           WHEN CAST(p.track_order AS REAL) / NULLIF(g.max_pos, 0) <= 0.75 THEN 'peak'
           ELSE 'closers'
         END AS bucket,
         COUNT(*) AS plays
       FROM plays p
       JOIN gig_size g ON g.gig_date = p.gig_date AND g.session_part = p.session_part
       WHERE ${where.map((w) => `p.${w.startsWith("track_order") ? w : w}`).join(" AND ")}
       GROUP BY bucket`,
      [...params, ...params],
    )) as Array<{ bucket: string; plays: number }>;

    const total = rows.reduce((s, r) => s + r.plays, 0);
    const labels: Record<string, string> = {
      openers: "Openers (track 1)",
      early: "Early (≤ 25%)",
      peak: "Peak (25-75%)",
      closers: "Closers (75-100%)",
    };
    const order: SetPositionBucket["bucket"][] = [
      "openers",
      "early",
      "peak",
      "closers",
    ];
    return order
      .map((b) => {
        const row = rows.find((r) => r.bucket === b);
        const plays = row?.plays ?? 0;
        return {
          bucket: b,
          label: labels[b],
          plays,
          percent: total > 0 ? Math.round((plays / total) * 100) : 0,
        };
      })
      .filter((b) => b.plays > 0);
  } catch {
    return [];
  }
}

// ─── Year-over-year ────────────────────────────────────────────────────────

export type YearDelta = {
  current: YearStats;
  previous: YearStats | null;
  /** Percent change (current vs previous) for total plays, total gigs. */
  playsDelta: number | null;
  gigsDelta: number | null;
};

export async function getYearOverYear(year: number): Promise<YearDelta | null> {
  const [current, previous] = await Promise.all([
    getYearStats(year),
    getYearStats(year - 1),
  ]);
  if (!current) return null;
  const pct = (a: number, b: number) =>
    b > 0 ? Math.round(((a - b) / b) * 100) : null;
  return {
    current,
    previous,
    playsDelta: previous ? pct(current.totalPlays, previous.totalPlays) : null,
    gigsDelta: previous ? pct(current.totalGigs, previous.totalGigs) : null,
  };
}

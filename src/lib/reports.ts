/**
 * Report templates + CSV export. Each template runs a SQL query against
 * the library DB (or, for library-only reports, walks the in-memory
 * Track[]) and returns a tabular result + CSV download helpers.
 *
 * Browser-mode: returns synthetic / empty rows so the modal still
 * renders for UI smoke tests.
 */
import Database from "@tauri-apps/plugin-sql";
import { homeDir, join } from "@tauri-apps/api/path";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { isInBrowser } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";
import type { Track } from "./db";

export type ReportName =
  | "top-played"
  | "top-rated"
  | "by-event-type"
  | "recent-plays"
  | "library-metadata"
  | "untagged"
  | "library-health";

export type DateRange = { from: string; to: string } | null;

export type ReportRow = Record<string, string | number | null>;

export type ReportResult = {
  name: string;
  headers: string[];
  rows: ReportRow[];
  generated_at: number;
  date_range: DateRange;
};

export type ReportOpts = {
  dateRange?: DateRange;
  limit?: number;
  library?: Track[];
};

export const REPORT_CATALOG: Array<{
  name: ReportName;
  label: string;
  description: string;
  needsHistory: boolean;
}> = [
  {
    name: "top-played",
    label: "Top played tracks",
    description: "Most frequently played from Serato history (joins plays → tracks).",
    needsHistory: true,
  },
  {
    name: "top-rated",
    label: "Top rated tracks",
    description: "Highest-average-rated tracks (≥2 ratings).",
    needsHistory: true,
  },
  {
    name: "by-event-type",
    label: "Performance by event type",
    description: "Plays grouped by event type (wedding / club / corporate / …).",
    needsHistory: true,
  },
  {
    name: "recent-plays",
    label: "Recent plays",
    description: "Raw play history, newest first, within date range.",
    needsHistory: true,
  },
  {
    name: "library-metadata",
    label: "Library metadata",
    description: "Full tracks table dump for backup / external analysis.",
    needsHistory: false,
  },
  {
    name: "untagged",
    label: "Tracks missing key metadata",
    description: "Tracks lacking BPM, key, energy, or year — your tagging queue.",
    needsHistory: false,
  },
  {
    name: "library-health",
    label: "Library health summary",
    description: "% of tracks with each field set, dupe count, untagged count.",
    needsHistory: false,
  },
];

let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
let _dbUuid: string | null = null;

async function getDb() {
  const driveId = await getActiveDriveId();
  if (_db && _dbUuid === driveId) return _db;
  if (_db) {
    try {
      await _db.close();
    } catch {
      /* ignore */
    }
  }
  const dbPath = await getActiveLibraryDbPath();
  _db = await Database.load(`sqlite:${dbPath}`);
  _dbUuid = driveId;
  return _db;
}

export function resetReportsDbCache(): void {
  _db = null;
  _dbUuid = null;
}

export async function runReport(
  name: ReportName,
  opts: ReportOpts = {},
): Promise<ReportResult> {
  const dateRange = opts.dateRange ?? null;
  const limit = opts.limit ?? 50;
  const headers: string[] = [];
  let rows: ReportRow[] = [];

  // In browser mode we skip SQL-backed reports (no Tauri runtime), but
  // the three library-only reports still work against the in-memory
  // Track[] — those shortcut directly to the switch below.
  const isLibraryOnly =
    name === "library-metadata" ||
    name === "untagged" ||
    name === "library-health";
  if (isInBrowser() && !isLibraryOnly) {
    return {
      name,
      headers: ["(browser mode — no data)"],
      rows: [],
      generated_at: Date.now(),
      date_range: dateRange,
    };
  }

  try {
    switch (name) {
      case "top-played": {
        headers.push("artist", "title", "play_count", "last_played", "path");
        const db = await getDb();
        const { sql, params } = buildDateClause(
          "WHERE matched_path IS NOT NULL",
          dateRange,
          "gig_date",
        );
        const result = await db.select<
          Array<{
            artist: string | null;
            title: string | null;
            cnt: number;
            last_played: string | null;
            matched_path: string;
          }>
        >(
          `SELECT artist, title, COUNT(*) AS cnt,
                  MAX(gig_date) AS last_played, matched_path
             FROM plays
             ${sql}
            GROUP BY matched_path
            ORDER BY cnt DESC
            LIMIT ?`,
          [...params, limit],
        );
        rows = result.map((r) => ({
          artist: r.artist,
          title: r.title,
          play_count: r.cnt,
          last_played: r.last_played,
          path: r.matched_path,
        }));
        break;
      }
      case "top-rated": {
        headers.push("track_path", "avg_rating", "rating_count");
        const db = await getDb();
        const result = await db.select<
          Array<{ track_path: string; avg_rating: number; cnt: number }>
        >(
          `SELECT track_path, AVG(rating) AS avg_rating, COUNT(*) AS cnt
             FROM ratings
            GROUP BY track_path
           HAVING cnt >= 2
            ORDER BY avg_rating DESC, cnt DESC
            LIMIT ?`,
          [limit],
        );
        rows = result.map((r) => ({
          track_path: r.track_path,
          avg_rating: Math.round(r.avg_rating * 100) / 100,
          rating_count: r.cnt,
        }));
        break;
      }
      case "by-event-type": {
        headers.push("event_type", "play_count", "unique_tracks");
        const db = await getDb();
        const { sql, params } = buildDateClause("", dateRange, "p.gig_date");
        const result = await db.select<
          Array<{ type: string; plays: number; uniq: number }>
        >(
          `SELECT COALESCE(e.type, 'other') AS type,
                  COUNT(*) AS plays,
                  COUNT(DISTINCT p.matched_path) AS uniq
             FROM plays p
             LEFT JOIN events e ON e.date = p.gig_date
             ${sql}
            GROUP BY type
            ORDER BY plays DESC`,
          params,
        );
        rows = result.map((r) => ({
          event_type: r.type,
          play_count: r.plays,
          unique_tracks: r.uniq,
        }));
        break;
      }
      case "recent-plays": {
        headers.push(
          "gig_date",
          "track_order",
          "artist",
          "title",
          "bpm",
          "play_seconds",
        );
        const db = await getDb();
        const { sql, params } = buildDateClause("", dateRange, "gig_date");
        const result = await db.select<
          Array<{
            gig_date: string;
            track_order: number;
            artist: string | null;
            title: string | null;
            bpm: number | null;
            play_seconds: number | null;
          }>
        >(
          `SELECT gig_date, track_order, artist, title, bpm, play_seconds
             FROM plays
             ${sql}
            ORDER BY gig_date DESC, session_part DESC, track_order DESC
            LIMIT ?`,
          [...params, limit],
        );
        rows = result.map((r) => ({
          gig_date: r.gig_date,
          track_order: r.track_order,
          artist: r.artist,
          title: r.title,
          bpm: r.bpm,
          play_seconds: r.play_seconds,
        }));
        break;
      }
      case "library-metadata": {
        headers.push(
          "path",
          "artist",
          "title",
          "album",
          "year",
          "genre",
          "bpm",
          "key",
          "energy",
          "duration",
          "bitrate",
        );
        const lib = opts.library ?? [];
        rows = lib
          .slice(0, opts.limit ?? lib.length)
          .map((t) => ({
            path: t.path,
            artist: t.artist,
            title: t.title,
            album: t.album,
            year: t.year,
            genre: t.genre,
            bpm: t.bpm,
            key: t.key,
            energy: t.energy,
            duration: t.duration,
            bitrate: t.bitrate,
          }));
        break;
      }
      case "untagged": {
        headers.push(
          "path",
          "artist",
          "title",
          "missing_bpm",
          "missing_key",
          "missing_energy",
          "missing_year",
        );
        const lib = opts.library ?? [];
        rows = lib
          .filter((t) => !t.bpm || !t.key || t.energy == null || !t.year)
          .slice(0, opts.limit ?? lib.length)
          .map((t) => ({
            path: t.path,
            artist: t.artist,
            title: t.title,
            missing_bpm: t.bpm ? 0 : 1,
            missing_key: t.key ? 0 : 1,
            missing_energy: t.energy != null ? 0 : 1,
            missing_year: t.year ? 0 : 1,
          }));
        break;
      }
      case "library-health": {
        headers.push("metric", "value", "pct");
        const lib = opts.library ?? [];
        const total = lib.length;
        const hasField = (pred: (t: Track) => boolean) =>
          lib.filter(pred).length;
        const withBpm = hasField((t) => !!t.bpm);
        const withKey = hasField((t) => !!t.key);
        const withEnergy = hasField((t) => t.energy != null);
        const withYear = hasField((t) => !!t.year);
        const withGenre = hasField((t) => !!t.genre);
        const inCrate = hasField((t) => t.crate_count > 0);
        const pct = (n: number) =>
          total === 0 ? "0%" : `${Math.round((n / total) * 100)}%`;
        rows = [
          { metric: "Total tracks", value: total, pct: "100%" },
          { metric: "With BPM", value: withBpm, pct: pct(withBpm) },
          { metric: "With key", value: withKey, pct: pct(withKey) },
          { metric: "With energy", value: withEnergy, pct: pct(withEnergy) },
          { metric: "With year", value: withYear, pct: pct(withYear) },
          { metric: "With genre", value: withGenre, pct: pct(withGenre) },
          { metric: "In ≥1 Serato crate", value: inCrate, pct: pct(inCrate) },
        ];
        break;
      }
    }
  } catch (e) {
    // Tables may not exist yet (e.g. plays before history import). Return
    // an empty result with the error in the headers so the UI can show
    // "0 rows" instead of crashing.
    return {
      name,
      headers: [...headers, "_error"],
      rows: [{ _error: (e as Error).message }],
      generated_at: Date.now(),
      date_range: dateRange,
    };
  }

  return {
    name,
    headers,
    rows,
    generated_at: Date.now(),
    date_range: dateRange,
  };
}

function buildDateClause(
  prefix: string,
  range: DateRange,
  dateCol: string,
): { sql: string; params: unknown[] } {
  if (!range) return { sql: prefix, params: [] };
  const params: unknown[] = [];
  let where = prefix ? `${prefix} AND` : "WHERE";
  where += ` ${dateCol} >= ? AND ${dateCol} <= ?`;
  params.push(range.from, range.to);
  return { sql: where, params };
}

/** Convert a ReportResult into RFC-4180-ish CSV. */
export function toCsv(report: ReportResult): string {
  const escape = (v: string | number | null | undefined): string => {
    if (v == null) return "";
    const s = String(v);
    if (s.includes(",") || s.includes('"') || s.includes("\n")) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const lines: string[] = [];
  lines.push(report.headers.map(escape).join(","));
  for (const row of report.rows) {
    lines.push(report.headers.map((h) => escape(row[h])).join(","));
  }
  return lines.join("\n") + "\n";
}

/** Save a report to disk. Tauri: writes to ~/Downloads. Browser: triggers
 *  the <a download> dance. Returns the destination path (Tauri) or "" (browser). */
export async function downloadCsv(
  report: ReportResult,
  filename?: string,
): Promise<string> {
  const csv = toCsv(report);
  const name =
    filename ?? `tagdeck-${report.name}-${dateStamp(report.generated_at)}.csv`;

  if (isInBrowser()) {
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return "";
  }

  const home = await homeDir();
  const dest = await join(home, "Downloads", name);
  await writeTextFile(dest, csv);
  return dest;
}

function dateStamp(unixMs: number): string {
  const d = new Date(unixMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

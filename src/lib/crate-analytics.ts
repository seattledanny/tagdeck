/**
 * A6 · Crate-level analytics.
 *
 * Roll-up summary for a single SavedList (a "crate"). Combines two data
 * sources:
 *
 *   1. In-memory: walks `list.selectedPaths` against the already-loaded
 *      Track[] (which the UI keeps in a Zustand store) for BPM / key /
 *      energy / runtime stats. Avoids a second DB round-trip for fields
 *      we already have.
 *   2. SQL: a single `SELECT * FROM plays WHERE matched_path IN (...)`
 *      to count plays per track + capture each play's gig_date, which
 *      we then join client-side against the `events` table for the
 *      event-type histogram + top-venues list. Joining in JS keeps the
 *      SQL trivially correct on a fresh drive that has zero events.
 *
 * In browser mode the plays query is skipped (the table only exists in
 * the Tauri-side DB) and we still return a fully-populated `track_count`
 * /  `avg_bpm` / `avg_energy` / etc — usable for visual testing of the
 * CrateAnalyticsCard against SYNTHETIC_LIBRARY.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";
import type { Track } from "./db";
import type { SavedList } from "./saved-lists";
import { listEvents, type Event, type EventType } from "./events";

export type CrateAnalytics = {
  crate_id: string;
  crate_name: string;
  track_count: number;
  avg_bpm: number | null;
  avg_energy: number | null;
  bpm_range: [number, number] | null;
  /** Top 3 most-represented keys, count-desc, ties broken by key string. */
  dominant_keys: Array<{ key: string; count: number }>;
  total_runtime_seconds: number;
  total_plays: number;
  event_type_histogram: Partial<Record<EventType, number>>;
  /** Top 3 venues by play count. Plays whose date doesn't map to any
   *  event (or whose event has no venue) are dropped. */
  top_play_venues: Array<{ venue: string; count: number }>;
};

type PlayRow = {
  matched_path: string | null;
  gig_date: string | null;
};

// ─── Cached DB handle (Tauri-mode only) ────────────────────────────────────
let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
let _dbUuid: string | null = null;

/** Reset the cached SQLite handle on drive switch. */
export function resetCrateAnalyticsDbCache(): void {
  _db = null;
  _dbUuid = null;
}

async function getDb() {
  const driveId = await getActiveDriveId();
  if (_db && _dbUuid === driveId) return _db;
  if (_db && _dbUuid !== driveId) {
    try {
      await _db.close();
    } catch {
      /* best-effort */
    }
    _db = null;
  }
  const dbPath = await getActiveLibraryDbPath();
  _db = await Database.load(`sqlite:${dbPath}`);
  _dbUuid = driveId;
  return _db;
}

// ─── Pure helpers (exported for tests) ─────────────────────────────────────

/** Tally key strings → counts and return the top N, ties broken by
 *  alphabetical key for a deterministic order. */
export function rollupDominantKeys(
  tracks: Track[],
  topN = 3,
): Array<{ key: string; count: number }> {
  const counts = new Map<string, number>();
  for (const t of tracks) {
    const k = (t.key ?? "").trim().toUpperCase();
    if (!k) continue;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => (b.count - a.count) || a.key.localeCompare(b.key))
    .slice(0, topN);
}

/** Walk the selected tracks for BPM / energy / runtime aggregates. */
export function summarizeTracks(tracks: Track[]): {
  avg_bpm: number | null;
  avg_energy: number | null;
  bpm_range: [number, number] | null;
  total_runtime_seconds: number;
} {
  let bpmSum = 0;
  let bpmN = 0;
  let bpmMin = Infinity;
  let bpmMax = -Infinity;
  let enSum = 0;
  let enN = 0;
  let runtime = 0;
  for (const t of tracks) {
    if (t.bpm != null && t.bpm > 0) {
      bpmSum += t.bpm;
      bpmN += 1;
      if (t.bpm < bpmMin) bpmMin = t.bpm;
      if (t.bpm > bpmMax) bpmMax = t.bpm;
    }
    if (t.energy != null && t.energy > 0) {
      enSum += t.energy;
      enN += 1;
    }
    if (t.duration && t.duration > 0) runtime += t.duration;
  }
  return {
    avg_bpm: bpmN > 0 ? Math.round((bpmSum / bpmN) * 10) / 10 : null,
    avg_energy: enN > 0 ? Math.round((enSum / enN) * 10) / 10 : null,
    bpm_range:
      bpmN > 0 ? ([Math.round(bpmMin), Math.round(bpmMax)] as [number, number]) : null,
    total_runtime_seconds: runtime,
  };
}

/** Join play rows against the events list (by date) and build the
 *  event-type histogram + top-venue counts. Pure — no I/O. */
export function joinPlaysWithEvents(
  plays: PlayRow[],
  events: Event[],
  topVenues = 3,
): {
  event_type_histogram: Partial<Record<EventType, number>>;
  top_play_venues: Array<{ venue: string; count: number }>;
} {
  // Date may have multiple events (the user kept "wedding" + a private
  // after-party on the same day). Pick the lowest-id row for a stable
  // 1:1 join — listEvents() already sorts by id when dates tie.
  const byDate = new Map<string, Event>();
  for (const e of events) {
    if (!byDate.has(e.date)) byDate.set(e.date, e);
  }
  const histo: Partial<Record<EventType, number>> = {};
  const venueCounts = new Map<string, number>();
  for (const p of plays) {
    if (!p.gig_date) continue;
    const ev = byDate.get(p.gig_date);
    if (!ev) continue;
    histo[ev.type] = (histo[ev.type] ?? 0) + 1;
    if (ev.venue && ev.venue.trim()) {
      const v = ev.venue.trim();
      venueCounts.set(v, (venueCounts.get(v) ?? 0) + 1);
    }
  }
  const top_play_venues = Array.from(venueCounts.entries())
    .map(([venue, count]) => ({ venue, count }))
    .sort((a, b) => (b.count - a.count) || a.venue.localeCompare(b.venue))
    .slice(0, topVenues);
  return { event_type_histogram: histo, top_play_venues };
}

// ─── Main entry point ──────────────────────────────────────────────────────

export async function computeCrateAnalytics(
  list: SavedList,
  library: Track[],
): Promise<CrateAnalytics> {
  const paths = list.selectedPaths ?? [];

  // 1. Build a path → Track lookup once. Cheaper than .find() per path
  //    even on small lists, and avoids O(n*m) on a 30K-track library.
  const byPath = new Map<string, Track>();
  for (const t of library) byPath.set(t.path, t);

  const selectedTracks: Track[] = [];
  for (const p of paths) {
    const hit = byPath.get(p);
    if (hit) selectedTracks.push(hit);
  }

  const trackSummary = summarizeTracks(selectedTracks);
  const dominant_keys = rollupDominantKeys(selectedTracks);

  // 2. Pull plays (Tauri mode only). Chunk the IN-clause to stay under
  //    SQLite's 999-parameter ceiling.
  let plays: PlayRow[] = [];
  if (!isInBrowser() && paths.length > 0) {
    try {
      const db = await getDb();
      const CHUNK = 500;
      for (let i = 0; i < paths.length; i += CHUNK) {
        const slice = paths.slice(i, i + CHUNK);
        const placeholders = slice.map(() => "?").join(",");
        const rows = await db.select<PlayRow[]>(
          `SELECT matched_path, gig_date
             FROM plays
             WHERE matched_path IN (${placeholders})`,
          slice,
        );
        plays = plays.concat(rows);
      }
    } catch {
      // No plays table on this drive yet — leave plays = [] so the
      // event-driven sections render as empty rather than blowing up.
      plays = [];
    }
  }

  // 3. Pull all events. The list is bounded by the number of distinct
  //    gig dates on the drive (typically <1000), so a single SELECT is
  //    fine and avoids a second IN-clause chunk loop.
  let events: Event[] = [];
  try {
    events = await listEvents();
  } catch {
    events = [];
  }

  const joined = joinPlaysWithEvents(plays, events);

  return {
    crate_id: list.id,
    crate_name: list.name,
    track_count: selectedTracks.length,
    avg_bpm: trackSummary.avg_bpm,
    avg_energy: trackSummary.avg_energy,
    bpm_range: trackSummary.bpm_range,
    dominant_keys,
    total_runtime_seconds: trackSummary.total_runtime_seconds,
    total_plays: plays.length,
    event_type_histogram: joined.event_type_histogram,
    top_play_venues: joined.top_play_venues,
  };
}

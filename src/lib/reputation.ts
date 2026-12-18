/**
 * Track reputation — derives per-track stats from the plays + ratings +
 * events tables. Read-only; all the writes happened upstream via the
 * Rust history-import (F4), the rating walkthrough (A3), and the
 * events manager (A5).
 *
 * Used by:
 *   - Inspector pane (single-track reputation block)
 *   - Mix view side rail (P4 — "what mixes well after this track")
 *
 * Browser mode: returns empty stats. Don't throw.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";

export type EventType =
  | "wedding"
  | "club"
  | "corporate"
  | "private"
  | "other";

export type TransitionPair = {
  next_path: string;
  next_artist: string;
  next_title: string;
  count: number;
};

export type TrackReputation = {
  path: string;
  play_count: number;
  last_played_unix: number | null;
  first_played_unix: number | null;
  avg_rating: number | null;
  rating_count: number;
  event_type_histogram: Partial<Record<EventType, number>>;
  top_transitions_out: TransitionPair[];
  top_transitions_in: TransitionPair[];
  avg_position_in_set: number | null;
};

// Builder rather than a frozen constant — every emptyReputation() call
// gets fresh arrays / objects so callers can mutate without sharing
// state across reps.
function freshEmptyFields(): Omit<TrackReputation, "path"> {
  return {
    play_count: 0,
    last_played_unix: null,
    first_played_unix: null,
    avg_rating: null,
    rating_count: 0,
    event_type_histogram: {},
    top_transitions_out: [],
    top_transitions_in: [],
    avg_position_in_set: null,
  };
}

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

export function emptyReputation(path: string): TrackReputation {
  return { path, ...freshEmptyFields() };
}

/** Reset the cached SQLite handle. Called by the drive-switch hook. */
export function resetReputationDbCache(): void {
  _db = null;
  _dbUuid = null;
}

export async function computeReputation(
  trackPath: string,
): Promise<TrackReputation> {
  if (isInBrowser() || !trackPath) return emptyReputation(trackPath);
  const map = await bulkReputation([trackPath]);
  return map.get(trackPath) ?? emptyReputation(trackPath);
}

export async function bulkReputation(
  paths: string[],
): Promise<Map<string, TrackReputation>> {
  const out = new Map<string, TrackReputation>();
  for (const p of paths) out.set(p, emptyReputation(p));
  if (isInBrowser() || paths.length === 0) return out;

  const db = await getDb();

  // ── 1. Plays for the requested paths ─────────────────────────────────────
  const placeholders = paths.map(() => "?").join(",");
  let playRows: Array<{
    matched_path: string;
    gig_date: string;
    session_part: number;
    track_order: number;
    played_at_unix: number | null;
  }>;
  try {
    playRows = await db.select(
      `SELECT matched_path, gig_date, session_part, track_order, played_at_unix
         FROM plays
        WHERE matched_path IN (${placeholders})
        ORDER BY matched_path, gig_date, session_part, track_order`,
      paths,
    );
  } catch {
    // plays table may not exist yet on a fresh drive
    return out;
  }

  // Max track_order per (gig_date, session_part) for normalization.
  const sessionMax = new Map<string, number>();
  try {
    const rows = await db.select<
      Array<{ gig_date: string; session_part: number; mx: number }>
    >(
      `SELECT gig_date, session_part, MAX(track_order) AS mx
         FROM plays
        GROUP BY gig_date, session_part`,
    );
    for (const r of rows) {
      sessionMax.set(`${r.gig_date}|${r.session_part}`, r.mx);
    }
  } catch {
    /* no plays */
  }

  for (const r of playRows) {
    const rep = out.get(r.matched_path);
    if (!rep) continue;
    rep.play_count += 1;
    if (
      r.played_at_unix != null &&
      (rep.last_played_unix == null || r.played_at_unix > rep.last_played_unix)
    ) {
      rep.last_played_unix = r.played_at_unix;
    }
    if (
      r.played_at_unix != null &&
      (rep.first_played_unix == null ||
        r.played_at_unix < rep.first_played_unix)
    ) {
      rep.first_played_unix = r.played_at_unix;
    }
    // Position-in-set normalization: 0 = first track, 1 = last track.
    const mx = sessionMax.get(`${r.gig_date}|${r.session_part}`) ?? 1;
    const denom = Math.max(1, mx - 1);
    const norm = (r.track_order - 1) / denom;
    // Running average accumulator stored on the rep; finalize below.
    const acc = ((rep as unknown as { _posAcc?: number })._posAcc ?? 0) + norm;
    const cnt = ((rep as unknown as { _posCnt?: number })._posCnt ?? 0) + 1;
    (rep as unknown as { _posAcc?: number; _posCnt?: number })._posAcc = acc;
    (rep as unknown as { _posAcc?: number; _posCnt?: number })._posCnt = cnt;
  }
  for (const rep of out.values()) {
    const acc = (rep as unknown as { _posAcc?: number })._posAcc;
    const cnt = (rep as unknown as { _posCnt?: number })._posCnt;
    if (acc != null && cnt != null && cnt > 0) {
      rep.avg_position_in_set = acc / cnt;
    }
    delete (rep as Record<string, unknown>)._posAcc;
    delete (rep as Record<string, unknown>)._posCnt;
  }

  // ── 2. Ratings ───────────────────────────────────────────────────────────
  try {
    const rows = await db.select<
      Array<{ track_path: string; avg_rating: number; cnt: number }>
    >(
      `SELECT track_path, AVG(rating) AS avg_rating, COUNT(*) AS cnt
         FROM ratings
        WHERE track_path IN (${placeholders})
        GROUP BY track_path`,
      paths,
    );
    for (const r of rows) {
      const rep = out.get(r.track_path);
      if (!rep) continue;
      rep.avg_rating = r.avg_rating;
      rep.rating_count = r.cnt;
    }
  } catch {
    /* ratings table may not exist yet */
  }

  // ── 3. Event-type histogram ──────────────────────────────────────────────
  try {
    const rows = await db.select<
      Array<{ matched_path: string; type: EventType; cnt: number }>
    >(
      `SELECT p.matched_path AS matched_path,
              COALESCE(e.type, 'other') AS type,
              COUNT(*) AS cnt
         FROM plays p
         LEFT JOIN events e ON e.date = p.gig_date
        WHERE p.matched_path IN (${placeholders})
        GROUP BY p.matched_path, type`,
      paths,
    );
    for (const r of rows) {
      const rep = out.get(r.matched_path);
      if (!rep) continue;
      rep.event_type_histogram[r.type] =
        (rep.event_type_histogram[r.type] ?? 0) + r.cnt;
    }
  } catch {
    /* events / plays table may not exist */
  }

  // ── 4. Top transitions OUT (top tracks that follow each input) ───────────
  //   ROW_NUMBER over (gig_date, session_part) ordered by track_order tells
  //   us each play's slot; we then self-join to find slot+1 within the same
  //   session.
  try {
    const rows = await db.select<
      Array<{
        from_path: string;
        next_path: string;
        next_artist: string | null;
        next_title: string | null;
        cnt: number;
      }>
    >(
      `WITH ordered AS (
         SELECT matched_path, artist, title, gig_date, session_part, track_order,
                ROW_NUMBER() OVER (PARTITION BY gig_date, session_part ORDER BY track_order) AS rn
           FROM plays
       )
       SELECT a.matched_path AS from_path,
              b.matched_path AS next_path,
              b.artist AS next_artist,
              b.title AS next_title,
              COUNT(*) AS cnt
         FROM ordered a
         JOIN ordered b
           ON a.gig_date = b.gig_date
          AND a.session_part = b.session_part
          AND b.rn = a.rn + 1
        WHERE a.matched_path IN (${placeholders})
          AND b.matched_path IS NOT NULL
          AND b.matched_path != a.matched_path
        GROUP BY from_path, next_path
        ORDER BY cnt DESC`,
      paths,
    );
    for (const r of rows) {
      const rep = out.get(r.from_path);
      if (!rep) continue;
      if (rep.top_transitions_out.length >= 6) continue;
      rep.top_transitions_out.push({
        next_path: r.next_path,
        next_artist: r.next_artist ?? "",
        next_title: r.next_title ?? "",
        count: r.cnt,
      });
    }
  } catch {
    /* table missing or ROW_NUMBER unsupported (SQLite < 3.25) */
  }

  // ── 5. Top transitions IN (top tracks that precede each input) ───────────
  try {
    const rows = await db.select<
      Array<{
        into_path: string;
        prev_path: string;
        prev_artist: string | null;
        prev_title: string | null;
        cnt: number;
      }>
    >(
      `WITH ordered AS (
         SELECT matched_path, artist, title, gig_date, session_part, track_order,
                ROW_NUMBER() OVER (PARTITION BY gig_date, session_part ORDER BY track_order) AS rn
           FROM plays
       )
       SELECT b.matched_path AS into_path,
              a.matched_path AS prev_path,
              a.artist AS prev_artist,
              a.title AS prev_title,
              COUNT(*) AS cnt
         FROM ordered a
         JOIN ordered b
           ON a.gig_date = b.gig_date
          AND a.session_part = b.session_part
          AND b.rn = a.rn + 1
        WHERE b.matched_path IN (${placeholders})
          AND a.matched_path IS NOT NULL
          AND b.matched_path != a.matched_path
        GROUP BY into_path, prev_path
        ORDER BY cnt DESC`,
      paths,
    );
    for (const r of rows) {
      const rep = out.get(r.into_path);
      if (!rep) continue;
      if (rep.top_transitions_in.length >= 6) continue;
      rep.top_transitions_in.push({
        next_path: r.prev_path,
        next_artist: r.prev_artist ?? "",
        next_title: r.prev_title ?? "",
        count: r.cnt,
      });
    }
  } catch {
    /* same caveats as above */
  }

  return out;
}

/** Convenience: "tracks that mix well into this one". Returns up to N
 *  transition pairs ordered by count. */
export async function transitionsAfter(
  path: string,
  opts: { limit?: number } = {},
): Promise<TransitionPair[]> {
  const rep = await computeReputation(path);
  const limit = opts.limit ?? 6;
  return rep.top_transitions_out.slice(0, limit);
}

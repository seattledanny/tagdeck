/**
 * A3 · Post-set ratings.
 *
 * Lets the DJ rate tracks 1–5 after a set so gut reactions are
 * captured while the gig is fresh. Each rating is an append-only row
 * keyed by `track_path` (which may also be a synthetic
 * `unmatched:<normArtist>|<normTitle>` proxy when the play didn't
 * resolve to a real library track).
 *
 * Storage mirrors `lib/tags.ts`:
 *   - Tauri runtime: a `ratings` table provisioned lazily on the
 *     active drive's `library.db`. We open the same SQLite file
 *     independently (db.ts is owned by another agent) so this module
 *     stays zero-coupling.
 *   - Browser/Vite dev: localStorage under `ratings/<track_path>`.
 *     `listPlaysForGig` returns an empty array because there's no
 *     `plays` table to read from in browser mode.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser, lsGet, lsSet } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";

export type Rating = {
  id: number;
  track_path: string;
  rating: 1 | 2 | 3 | 4 | 5;
  rated_at: number;
  context: string | null;
  source: "walkthrough" | "manual" | "import";
};

export type PlaySummary = {
  play_id: number;
  gig_date: string;
  artist: string;
  title: string;
  /** null = the play didn't match a track in the library. Walkthrough
   *  still allows rating via the `unmatched:<normArtist>|<normTitle>`
   *  proxy key. */
  matched_path: string | null;
  bpm: number | null;
  existing_rating: 1 | 2 | 3 | 4 | 5 | null;
};

// ─── Tauri-mode DB plumbing ────────────────────────────────────────────────
let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
let _dbUuid: string | null = null;
let _schemaReady = false;

/** Reset the cached SQLite handle. Called on drive switch so the next
 *  call points at the new drive's library.db. */
export function resetRatingsDbCache(): void {
  _db = null;
  _dbUuid = null;
  _schemaReady = false;
}

async function getRatingsDb() {
  const driveId = await getActiveDriveId();
  if (_db && _dbUuid === driveId && _schemaReady) return _db;
  if (_db && _dbUuid !== driveId) {
    try {
      await _db.close();
    } catch {
      /* best-effort close */
    }
    _db = null;
    _schemaReady = false;
  }
  if (!_db) {
    const dbPath = await getActiveLibraryDbPath();
    _db = await Database.load(`sqlite:${dbPath}`);
    _dbUuid = driveId;
  }
  if (!_schemaReady) {
    // Idempotent — safe to run on every cold start.
    await _db.execute(
      `CREATE TABLE IF NOT EXISTS ratings (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         track_path TEXT NOT NULL,
         rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
         rated_at INTEGER NOT NULL,
         context TEXT,
         source TEXT NOT NULL,
         UNIQUE(track_path, rated_at)
       )`,
    );
    await _db.execute(
      `CREATE INDEX IF NOT EXISTS idx_ratings_track ON ratings(track_path)`,
    );
    await _db.execute(
      `CREATE INDEX IF NOT EXISTS idx_ratings_rated_at ON ratings(rated_at)`,
    );
    _schemaReady = true;
  }
  return _db;
}

// ─── Browser-mode storage helpers ──────────────────────────────────────────
const browserRatingsKey = (path: string) => `ratings/${path}`;

type BrowserRatingsState = {
  nextId: number;
  rows: Rating[];
};

function bLoadRatings(path: string): BrowserRatingsState {
  return lsGet<BrowserRatingsState>(browserRatingsKey(path), {
    nextId: 1,
    rows: [],
  });
}

function bWriteRatings(path: string, state: BrowserRatingsState): void {
  lsSet(browserRatingsKey(path), state);
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Record a rating for a track. Always appends a new row (never an
 * UPDATE) so the rating history forms an audit trail — the user can
 * change their mind tomorrow and we keep both data points.
 *
 * `averageRating(path)` smooths over multiple ratings; the walkthrough
 * UI surfaces the most recent rating as "existing_rating".
 */
export async function rateTrack(
  path: string,
  rating: 1 | 2 | 3 | 4 | 5,
  opts?: { context?: string; source?: "walkthrough" | "manual" },
): Promise<Rating> {
  if (!path) throw new Error("Track path is required");
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new Error(`Rating must be an integer 1–5 (got ${rating})`);
  }
  const ratedAt = Date.now();
  const source = opts?.source ?? "walkthrough";
  const context = opts?.context ?? null;

  if (isInBrowser()) {
    const state = bLoadRatings(path);
    // Guard against millisecond collisions when the walkthrough fires
    // rate calls back-to-back. Mirrors the SQLite UNIQUE constraint.
    let stamp = ratedAt;
    while (state.rows.some((r) => r.rated_at === stamp)) stamp += 1;
    const row: Rating = {
      id: state.nextId,
      track_path: path,
      rating,
      rated_at: stamp,
      context,
      source,
    };
    state.rows.push(row);
    state.nextId += 1;
    bWriteRatings(path, state);
    return row;
  }

  const db = await getRatingsDb();
  // Collision guard for the (track_path, rated_at) UNIQUE constraint —
  // two ratings inside the same millisecond fail the insert. Bump by 1.
  let stamp = ratedAt;
  // We only loop a handful of times in pathological cases.
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const res = await db.execute(
        `INSERT INTO ratings (track_path, rating, rated_at, context, source)
         VALUES (?, ?, ?, ?, ?)`,
        [path, rating, stamp, context, source],
      );
      return {
        id: Number(res.lastInsertId),
        track_path: path,
        rating,
        rated_at: stamp,
        context,
        source,
      };
    } catch (err) {
      const msg = String(err);
      if (msg.toLowerCase().includes("unique")) {
        stamp += 1;
        continue;
      }
      throw err;
    }
  }
  throw new Error("Failed to insert rating after 8 collision retries");
}

export async function listRatingsForTrack(path: string): Promise<Rating[]> {
  if (isInBrowser()) {
    return [...bLoadRatings(path).rows].sort((a, b) => b.rated_at - a.rated_at);
  }
  const db = await getRatingsDb();
  const rows = await db.select<Rating[]>(
    `SELECT id, track_path, rating, rated_at, context, source
     FROM ratings
     WHERE track_path = ?
     ORDER BY rated_at DESC`,
    [path],
  );
  return rows;
}

/**
 * Average of every rating ever assigned to this path. Returns null
 * when there are no ratings (caller distinguishes "unrated" from a
 * legitimate average of 0 — which can't happen, but null is more
 * explicit than NaN).
 */
export async function averageRating(path: string): Promise<number | null> {
  if (isInBrowser()) {
    const rows = bLoadRatings(path).rows;
    if (rows.length === 0) return null;
    const sum = rows.reduce((acc, r) => acc + r.rating, 0);
    return sum / rows.length;
  }
  const db = await getRatingsDb();
  const rows = await db.select<Array<{ avg: number | null; n: number }>>(
    `SELECT AVG(rating) AS avg, COUNT(*) AS n FROM ratings WHERE track_path = ?`,
    [path],
  );
  const first = rows[0];
  if (!first || !first.n) return null;
  return first.avg;
}

/**
 * Most-recent rating per matched_path. Used by listUnratedRecentPlays
 * + listPlaysForGig to attach `existing_rating` without a per-row
 * subquery. Keyed by track_path (the literal value, including
 * `unmatched:…` proxies).
 */
async function loadLatestRatingsMap(
  paths: string[],
): Promise<Map<string, 1 | 2 | 3 | 4 | 5>> {
  const out = new Map<string, 1 | 2 | 3 | 4 | 5>();
  if (paths.length === 0) return out;

  if (isInBrowser()) {
    for (const p of paths) {
      const rows = bLoadRatings(p).rows;
      if (rows.length === 0) continue;
      const latest = rows.reduce((a, b) => (a.rated_at >= b.rated_at ? a : b));
      out.set(p, latest.rating);
    }
    return out;
  }

  const db = await getRatingsDb();
  const CHUNK = 500;
  for (let i = 0; i < paths.length; i += CHUNK) {
    const slice = paths.slice(i, i + CHUNK);
    const placeholders = slice.map(() => "?").join(",");
    // SELECT the latest rating per path via a correlated subquery.
    const rows = await db.select<
      Array<{ track_path: string; rating: number }>
    >(
      `SELECT r.track_path, r.rating
       FROM ratings r
       WHERE r.track_path IN (${placeholders})
         AND r.rated_at = (
           SELECT MAX(rated_at) FROM ratings r2 WHERE r2.track_path = r.track_path
         )`,
      slice,
    );
    for (const row of rows) {
      // Defensive cast — the column is constrained 1–5 at write time.
      out.set(row.track_path, row.rating as 1 | 2 | 3 | 4 | 5);
    }
  }
  return out;
}

/** Build the synthetic proxy path for an unmatched play. Keeps the
 *  storage key stable across imports so re-rating the same Beyoncé play
 *  from two different gigs ends up under the same key. */
function unmatchedKey(normArtist: string, normTitle: string): string {
  return `unmatched:${normArtist}|${normTitle}`;
}

type PlayRow = {
  id: number;
  gig_date: string;
  artist: string;
  title: string;
  matched_path: string | null;
  bpm: number | null;
  norm_artist: string;
  norm_title: string;
};

async function hydrateExistingRatings(
  plays: PlayRow[],
): Promise<PlaySummary[]> {
  const keys: string[] = [];
  for (const p of plays) {
    keys.push(p.matched_path ?? unmatchedKey(p.norm_artist, p.norm_title));
  }
  const latest = await loadLatestRatingsMap(keys);
  return plays.map((p, i) => ({
    play_id: p.id,
    gig_date: p.gig_date,
    artist: p.artist,
    title: p.title,
    matched_path: p.matched_path,
    bpm: p.bpm,
    existing_rating: latest.get(keys[i]) ?? null,
  }));
}

/**
 * Recent plays that have NOT been rated yet, newest first.
 * "Newest" = most recent `played_at_unix` (falls back to gig_date
 * order when played_at_unix is null).
 */
export async function listUnratedRecentPlays(opts?: {
  limit?: number;
  onlySinceUnix?: number;
}): Promise<PlaySummary[]> {
  const limit = opts?.limit ?? 50;
  if (isInBrowser()) return [];

  const db = await getRatingsDb();
  // Pull more than `limit` to compensate for filtering rated plays out
  // after the fetch — we don't know which ones are rated until after
  // we look them up. 3× is enough headroom for typical "I rated half
  // my last gig" cases without scanning the whole plays table.
  const fetchN = limit * 3;
  const params: (number | string)[] = [];
  let where = "";
  if (typeof opts?.onlySinceUnix === "number") {
    where = "WHERE played_at_unix IS NOT NULL AND played_at_unix >= ?";
    params.push(opts.onlySinceUnix);
  }
  params.push(fetchN);
  const rows = await db.select<PlayRow[]>(
    `SELECT id, gig_date, artist, title, matched_path, bpm,
            norm_artist, norm_title
     FROM plays
     ${where}
     ORDER BY COALESCE(played_at_unix, 0) DESC, gig_date DESC, track_order DESC
     LIMIT ?`,
    params,
  );
  const hydrated = await hydrateExistingRatings(rows);
  return hydrated.filter((p) => p.existing_rating === null).slice(0, limit);
}

/** All plays for the single most recent gig_date in `plays`, in
 *  track order. Convenient one-liner for "walk through last night". */
export async function listLastGigPlays(): Promise<PlaySummary[]> {
  if (isInBrowser()) return [];
  const db = await getRatingsDb();
  const head = await db.select<Array<{ gig_date: string }>>(
    `SELECT gig_date FROM plays
     WHERE gig_date IS NOT NULL AND gig_date != ''
     ORDER BY gig_date DESC
     LIMIT 1`,
  );
  if (head.length === 0) return [];
  return listPlaysForGig(head[0].gig_date);
}

/** Distinct gig dates that exist in the plays table, newest first.
 *  Drives the modal's gig picker. */
export async function listGigDates(): Promise<string[]> {
  if (isInBrowser()) return [];
  const db = await getRatingsDb();
  const rows = await db.select<Array<{ gig_date: string }>>(
    `SELECT DISTINCT gig_date FROM plays
     WHERE gig_date IS NOT NULL AND gig_date != ''
     ORDER BY gig_date DESC`,
  );
  return rows.map((r) => r.gig_date);
}

/** All plays for a specific gig date, in track order. */
export async function listPlaysForGig(
  gigDate: string,
): Promise<PlaySummary[]> {
  if (isInBrowser()) return [];
  const db = await getRatingsDb();
  const rows = await db.select<PlayRow[]>(
    `SELECT id, gig_date, artist, title, matched_path, bpm,
            norm_artist, norm_title
     FROM plays
     WHERE gig_date = ?
     ORDER BY session_part ASC, track_order ASC`,
    [gigDate],
  );
  return hydrateExistingRatings(rows);
}

/** Compute the storage path the walkthrough will use for a play —
 *  exported so the modal can call `rateTrack(playStorageKey(play), …)`
 *  without re-implementing the unmatched fallback rule. */
export function playStorageKey(play: PlaySummary): string {
  if (play.matched_path) return play.matched_path;
  // Re-normalize on the fly. Cheap and avoids dragging norm_artist /
  // norm_title through PlaySummary just for this one consumer.
  return unmatchedKey(
    play.artist.trim().toLowerCase(),
    play.title.trim().toLowerCase(),
  );
}

// ─── Test-only reset hook ──────────────────────────────────────────────────
/** @internal */
export function _resetRatingsModuleForTests(): void {
  _db = null;
  _dbUuid = null;
  _schemaReady = false;
}

/** @internal — exposed for tests that want to verify the proxy key
 *  format without re-implementing it. */
export const _unmatchedKey = unmatchedKey;

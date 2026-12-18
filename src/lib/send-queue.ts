/**
 * Send-to-ReadySet / Send-to-MixStem handoff — the pipeline contract that
 * makes TagDeck the front door of the Groovix suite.
 *
 * ── The contract ──────────────────────────────────────────────────────────
 * TagDeck writes a row into a `send_queue` table that lives in the SAME
 * per-drive `library.db` the whole suite shares (`<drive>/_Groovix/library.db`).
 * The sibling apps (ReadySet, MixStem) poll it:
 *
 *     SELECT id, track_path, note, created_at
 *       FROM send_queue
 *      WHERE target = ?              -- 'readyset' | 'mixstem'
 *        AND status = 'queued'
 *   ORDER BY created_at ASC;
 *
 *   -- claim a row you're about to work on (so two instances don't double up)
 *   UPDATE send_queue SET status='claimed', updated_at=? WHERE id=? AND status='queued';
 *   -- when finished
 *   UPDATE send_queue SET status='done',    updated_at=? WHERE id=?;
 *   -- on failure (leave a breadcrumb; TagDeck can re-queue)
 *   UPDATE send_queue SET status='error',   note=?, updated_at=? WHERE id=?;
 *
 * status lifecycle:  queued → claimed → done   (or → error)
 *
 * This side (TagDeck) only ever INSERTs `queued` rows and reads counts. It
 * NEVER claims or completes — that's the receiving app's job. The receiving
 * apps aren't fully wired yet, so today this durably records intent; the
 * queue is real and pollable the moment they are.
 *
 * The table is created lazily + idempotently (CREATE TABLE IF NOT EXISTS) so
 * this is a purely additive schema change — it never drops or rewrites any
 * user data. Writes fail loudly when the library is the read-only Mac-side
 * cache (drive unplugged); callers should surface that.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";

export type SendTarget = "readyset" | "mixstem";
export type SendStatus = "queued" | "claimed" | "done" | "error";

export type SendQueueRow = {
  id: number;
  track_path: string;
  target: SendTarget;
  status: SendStatus;
  note: string | null;
  created_at: number;
  updated_at: number;
};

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
  await ensureSchema(_db);
  return _db;
}

/** Drop the cached handle so the next call reopens against a new drive.
 *  Wire this into the App's drive-switch reset alongside the other
 *  `reset*DbCache()` calls when convenient — safe to omit (getDb re-keys
 *  on driveId), kept for parity with the other lib modules. */
export function resetSendQueueDbCache(): void {
  _db = null;
  _dbUuid = null;
}

// Runs once per fresh connection open (getDb re-keys on driveId), so this is
// cheap and always targets the right drive's library.db.
async function ensureSchema(
  db: Awaited<ReturnType<typeof Database.load>>,
): Promise<void> {
  try {
    await db.execute(
      `CREATE TABLE IF NOT EXISTS send_queue (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         track_path TEXT NOT NULL,
         target TEXT NOT NULL,
         status TEXT NOT NULL DEFAULT 'queued',
         note TEXT,
         created_at INTEGER NOT NULL,
         updated_at INTEGER NOT NULL
       )`,
    );
    await db.execute(
      `CREATE INDEX IF NOT EXISTS idx_send_queue_target_status
         ON send_queue(target, status)`,
    );
  } catch {
    // Read-only cache (drive unplugged) — the table can't be created.
    // Reads below tolerate the missing table; a later live open retries.
  }
}

export type QueueSendResult = {
  /** Rows newly inserted as 'queued'. */
  queued: number;
  /** Paths skipped because an active (queued/claimed) row already existed. */
  skipped: number;
};

/**
 * Queue `paths` to be sent to `target`. Idempotent per (path, target): a
 * path that already has an ACTIVE row (queued or claimed) for this target is
 * skipped rather than duplicated, so double-clicking "Send" doesn't pile up
 * work. A path whose prior row is `done`/`error` CAN be re-queued.
 */
export async function queueSend(
  paths: string[],
  target: SendTarget,
  note?: string,
): Promise<QueueSendResult> {
  if (isInBrowser()) {
    // Dev/browser mode has no SQLite — pretend everything queued so the UI
    // flow can be exercised without Tauri.
    return { queued: paths.length, skipped: 0 };
  }
  const db = await getDb();
  const now = Date.now();
  let queued = 0;
  let skipped = 0;
  for (const path of paths) {
    const existing = await db.select<Array<{ n: number }>>(
      `SELECT COUNT(*) AS n FROM send_queue
        WHERE track_path = ? AND target = ?
          AND status IN ('queued','claimed')`,
      [path, target],
    );
    if ((existing[0]?.n ?? 0) > 0) {
      skipped += 1;
      continue;
    }
    await db.execute(
      `INSERT INTO send_queue
         (track_path, target, status, note, created_at, updated_at)
       VALUES (?, ?, 'queued', ?, ?, ?)`,
      [path, target, note ?? null, now, now],
    );
    queued += 1;
  }
  return { queued, skipped };
}

/** How many rows are currently `queued` (optionally for one target). Used to
 *  badge the pipeline handoff in the UI. Returns 0 if the table doesn't
 *  exist yet (fresh drive, or read-only cache). */
export async function countQueued(target?: SendTarget): Promise<number> {
  if (isInBrowser()) return 0;
  try {
    const db = await getDb();
    const rows = await db.select<Array<{ n: number }>>(
      target
        ? `SELECT COUNT(*) AS n FROM send_queue WHERE status='queued' AND target=?`
        : `SELECT COUNT(*) AS n FROM send_queue WHERE status='queued'`,
      target ? [target] : [],
    );
    return rows[0]?.n ?? 0;
  } catch {
    return 0;
  }
}

/** Active (queued/claimed) target set per track path — lets the UI show a
 *  "queued for ReadySet" affordance. Empty map on any error / missing table. */
export async function loadActiveSends(): Promise<Map<string, Set<SendTarget>>> {
  const out = new Map<string, Set<SendTarget>>();
  if (isInBrowser()) return out;
  try {
    const db = await getDb();
    const rows = await db.select<
      Array<{ track_path: string; target: SendTarget }>
    >(
      `SELECT track_path, target FROM send_queue
        WHERE status IN ('queued','claimed')`,
    );
    for (const r of rows) {
      const set = out.get(r.track_path) ?? new Set<SendTarget>();
      set.add(r.target);
      out.set(r.track_path, set);
    }
  } catch {
    /* table missing / read-only — empty map */
  }
  return out;
}

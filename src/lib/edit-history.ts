/**
 * Edit history journal — the "show me what I've changed and let me take it
 * back" layer.
 *
 * Every metadata change TagDeck applies (bulk field edits, autofill writes,
 * file renames) gets a row in `edit_history`. Rows are grouped into
 * *batches* by `batch_id` so a single user action that touched 200 tracks
 * shows up as one revertable entry, not 200.
 *
 * Reverting a batch:
 *   - field edits → stage the reverse edit (new = the captured old value)
 *     into `pending_tag_edits` + update the `tracks` row immediately so the
 *     UI reflects it. The Rust ID3 flusher writes the reversal to disk on
 *     the next Sync, same as any other edit.
 *   - rename edits (field `__path__`) → delegate to file-ops to move the
 *     file back. Done via dynamic import so we don't create an import cycle
 *     (file-ops records history here when it renames).
 *
 * A revert is itself recorded as a new batch (source `undo`), so the action
 * stays in the timeline and "undo your undo" works by reverting that batch.
 *
 * Storage mirrors tags.ts: lazy `CREATE TABLE IF NOT EXISTS` against the
 * active drive's library.db in Tauri, localStorage fallback in browser dev.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser, lsGet, lsSet } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";

/** Where a change originated. Drives the icon + label in the timeline. */
export type EditSource =
  | "manual"
  | "bulk"
  | "find-replace"
  | "autofill"
  | "rename"
  | "undo";

/** Sentinel "field" for a file rename/move. old/new hold the full paths. */
export const PATH_FIELD = "__path__";

export type HistoryEntry = {
  id: number;
  batch_id: string;
  ts: number;
  path: string;
  field: string;
  old_value: string | null;
  new_value: string | null;
  source: EditSource;
  undone: number;
};

/** A batch is one user action — N entries that share a batch_id. */
export type HistoryBatch = {
  batch_id: string;
  ts: number;
  source: EditSource;
  entries: HistoryEntry[];
  /** True once every entry in the batch has been reverted. */
  fully_undone: boolean;
};

/** Input shape for recording — caller supplies the value pairs, we stamp
 *  id/ts/batch_id. */
export type NewHistoryEntry = {
  path: string;
  field: string;
  old_value: string | null;
  new_value: string | null;
};

// ─── DB plumbing (mirrors tags.ts) ──────────────────────────────────────────
let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
let _dbUuid: string | null = null;
let _schemaReady = false;

export function resetEditHistoryDbCache(): void {
  _db = null;
  _dbUuid = null;
  _schemaReady = false;
}

async function getDb() {
  const driveId = await getActiveDriveId();
  if (_db && _dbUuid === driveId && _schemaReady) return _db;
  if (_db && _dbUuid !== driveId) {
    try {
      await _db.close();
    } catch {
      /* best-effort */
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
    await _db.execute(
      `CREATE TABLE IF NOT EXISTS edit_history (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         batch_id TEXT NOT NULL,
         ts INTEGER NOT NULL,
         path TEXT NOT NULL,
         field TEXT NOT NULL,
         old_value TEXT,
         new_value TEXT,
         source TEXT NOT NULL,
         undone INTEGER NOT NULL DEFAULT 0
       )`,
    );
    await _db.execute(
      `CREATE INDEX IF NOT EXISTS idx_edit_history_batch
         ON edit_history(batch_id)`,
    );
    await _db.execute(
      `CREATE INDEX IF NOT EXISTS idx_edit_history_ts
         ON edit_history(ts DESC)`,
    );
    _schemaReady = true;
  }
  return _db;
}

// ─── Browser fallback ───────────────────────────────────────────────────────
const BROWSER_KEY = "edit-history/log";
function bLog(): HistoryEntry[] {
  return lsGet<HistoryEntry[]>(BROWSER_KEY, []);
}
function bWrite(rows: HistoryEntry[]): void {
  lsSet(BROWSER_KEY, rows);
}

// ─── batch id ────────────────────────────────────────────────────────────────
let _seq = 0;
export function newBatchId(): string {
  _seq += 1;
  return `${Date.now().toString(36)}-${_seq.toString(36)}`;
}

// ─── Record ───────────────────────────────────────────────────────────────────
/**
 * Append entries to the journal. Skips no-op entries where old == new so
 * the timeline stays meaningful. Returns the batch_id used (the passed one,
 * or a fresh one).
 */
export async function recordHistory(
  entries: NewHistoryEntry[],
  source: EditSource,
  batchId?: string,
): Promise<string> {
  const bid = batchId ?? newBatchId();
  const ts = Math.floor(Date.now() / 1000);
  const meaningful = entries.filter(
    (e) => norm(e.old_value) !== norm(e.new_value),
  );
  if (meaningful.length === 0) return bid;

  if (isInBrowser()) {
    const log = bLog();
    let id = log.reduce((m, r) => Math.max(m, r.id), 0) + 1;
    for (const e of meaningful) {
      log.push({
        id: id++,
        batch_id: bid,
        ts,
        path: e.path,
        field: e.field,
        old_value: e.old_value,
        new_value: e.new_value,
        source,
        undone: 0,
      });
    }
    bWrite(log);
    return bid;
  }

  const db = await getDb();
  for (const e of meaningful) {
    await db.execute(
      `INSERT INTO edit_history
         (batch_id, ts, path, field, old_value, new_value, source, undone)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
      [bid, ts, e.path, e.field, e.old_value, e.new_value, source],
    );
  }
  return bid;
}

function norm(v: string | null): string {
  return v == null ? "" : String(v);
}

// ─── List ──────────────────────────────────────────────────────────────────
/** Most-recent-first list of batches, capped at `limit` batches. */
export async function listHistory(limit = 100): Promise<HistoryBatch[]> {
  let rows: HistoryEntry[];
  if (isInBrowser()) {
    rows = [...bLog()].sort((a, b) => b.ts - a.ts || b.id - a.id);
  } else {
    const db = await getDb();
    rows = await db.select<HistoryEntry[]>(
      `SELECT id, batch_id, ts, path, field, old_value, new_value, source, undone
       FROM edit_history
       ORDER BY ts DESC, id DESC`,
    );
  }
  const byBatch = new Map<string, HistoryBatch>();
  const order: string[] = [];
  for (const r of rows) {
    let b = byBatch.get(r.batch_id);
    if (!b) {
      b = {
        batch_id: r.batch_id,
        ts: r.ts,
        source: r.source,
        entries: [],
        fully_undone: true,
      };
      byBatch.set(r.batch_id, b);
      order.push(r.batch_id);
    }
    b.entries.push(r);
    if (!r.undone) b.fully_undone = false;
    // Batch timestamp = earliest entry (entries arrive newest-first here).
    b.ts = Math.min(b.ts, r.ts);
  }
  return order.slice(0, limit).map((id) => byBatch.get(id)!);
}

/** Human summary line for a batch, e.g. "Set genre on 42 tracks". */
export function describeBatch(b: HistoryBatch): string {
  const n = b.entries.length;
  const trackWord = (k: number) => `${k} track${k === 1 ? "" : "s"}`;
  if (b.source === "rename") {
    return `Renamed ${trackWord(n)}`;
  }
  if (b.source === "undo") {
    return `Reverted ${trackWord(n)}`;
  }
  const fields = Array.from(new Set(b.entries.map((e) => e.field))).filter(
    (f) => f !== PATH_FIELD,
  );
  const fieldLabel =
    fields.length === 1
      ? fields[0]
      : fields.length === 2
        ? `${fields[0]} + ${fields[1]}`
        : `${fields.length} fields`;
  const verb =
    b.source === "autofill"
      ? "Autofilled"
      : b.source === "find-replace"
        ? "Find-replaced"
        : "Set";
  return `${verb} ${fieldLabel} on ${trackWord(n)}`;
}

// ─── Revert ──────────────────────────────────────────────────────────────────
/**
 * Apply a single field edit reversal: stage it into pending_tag_edits and
 * mirror to the tracks row so the UI updates immediately. Used by the revert
 * paths. Mirrors the write side of bulk-edit.queueFieldEdit without the
 * progress/find-replace machinery.
 */
async function stageReverseFieldEdit(
  path: string,
  field: string,
  newValue: string | null,
): Promise<void> {
  if (isInBrowser()) return;
  const db = await getDb();
  // Snapshot what's currently in tracks so the undo-of-the-undo is correct.
  let current: string | null = null;
  try {
    const cur = await db.select<Array<{ v: string | number | null }>>(
      `SELECT ${field} AS v FROM tracks WHERE path = ?`,
      [path],
    );
    current = cur[0]?.v == null ? null : String(cur[0].v);
  } catch {
    /* tracks row missing — proceed with null */
  }
  const now = Math.floor(Date.now() / 1000);
  await db.execute(
    `INSERT OR REPLACE INTO pending_tag_edits
       (path, field, new_value, original_value, queued_at)
     VALUES (?, ?, ?, ?, ?)`,
    [path, field, newValue, current, now],
  );
  // Mirror into tracks immediately for instant UI feedback.
  const numeric = field === "year" || field === "bpm" || field === "energy";
  let bind: string | number | null = newValue;
  if (numeric && newValue != null && newValue !== "") {
    const n = Number(newValue);
    bind = Number.isNaN(n) ? newValue : n;
  } else if (newValue === "") {
    bind = null;
  }
  try {
    await db.execute(`UPDATE tracks SET ${field} = ? WHERE path = ?`, [
      bind,
      path,
    ]);
  } catch {
    /* leave tracks as-is; pending edit still carries the truth */
  }
}

/** Mark a set of history rows undone. */
async function markUndone(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  if (isInBrowser()) {
    const log = bLog();
    const set = new Set(ids);
    for (const r of log) if (set.has(r.id)) r.undone = 1;
    bWrite(log);
    return;
  }
  const db = await getDb();
  const placeholders = ids.map(() => "?").join(",");
  await db.execute(
    `UPDATE edit_history SET undone = 1 WHERE id IN (${placeholders})`,
    ids,
  );
}

export type RevertResult = {
  reverted: number;
  errors: string[];
};

/**
 * Revert every not-yet-undone entry in a batch. Field edits are reversed in
 * place; rename entries delegate to file-ops (reverse the move). The
 * reversals are recorded as a fresh `undo` batch so they're visible + can be
 * re-reverted.
 */
export async function revertBatch(batchId: string): Promise<RevertResult> {
  const batches = await listHistory(1000);
  const batch = batches.find((b) => b.batch_id === batchId);
  if (!batch) return { reverted: 0, errors: ["batch not found"] };
  return revertEntries(batch.entries.filter((e) => !e.undone));
}

/** Revert one specific entry. */
export async function revertEntry(entryId: number): Promise<RevertResult> {
  const batches = await listHistory(1000);
  for (const b of batches) {
    const e = b.entries.find((x) => x.id === entryId && !x.undone);
    if (e) return revertEntries([e]);
  }
  return { reverted: 0, errors: ["entry not found or already reverted"] };
}

async function revertEntries(entries: HistoryEntry[]): Promise<RevertResult> {
  const errors: string[] = [];
  let reverted = 0;
  const undoBatch = newBatchId();
  const undoEntries: NewHistoryEntry[] = [];

  // Split field edits from rename edits.
  const renames = entries.filter((e) => e.field === PATH_FIELD);
  const fields = entries.filter((e) => e.field !== PATH_FIELD);

  for (const e of fields) {
    try {
      await stageReverseFieldEdit(e.path, e.field, e.old_value);
      undoEntries.push({
        path: e.path,
        field: e.field,
        old_value: e.new_value,
        new_value: e.old_value,
      });
      reverted += 1;
    } catch (err) {
      errors.push(`${e.path} [${e.field}]: ${(err as Error).message}`);
    }
  }

  if (renames.length > 0) {
    // Reverse the move: new_value (current path) → old_value (original).
    // Dynamic import breaks the file-ops ↔ edit-history cycle.
    try {
      const { renameFiles } = await import("./file-ops");
      const ops = renames
        .filter((e) => e.new_value && e.old_value)
        .map((e) => ({ from: e.new_value as string, to: e.old_value as string }));
      const report = await renameFiles(ops, { recordHistorySource: null });
      for (const e of renames) {
        const ok = report.renamed.some((r) => r.from === e.new_value);
        if (ok) {
          undoEntries.push({
            path: e.old_value as string,
            field: PATH_FIELD,
            old_value: e.new_value,
            new_value: e.old_value,
          });
          reverted += 1;
        }
      }
      for (const f of report.errors) errors.push(`${f.path}: ${f.message}`);
    } catch (err) {
      errors.push(`rename revert: ${(err as Error).message}`);
    }
  }

  await markUndone(entries.map((e) => e.id));
  if (undoEntries.length > 0) {
    await recordHistory(undoEntries, "undo", undoBatch);
  }
  return { reverted, errors };
}

/** Clear the entire journal (used by a "Clear history" affordance). */
export async function clearHistory(): Promise<void> {
  if (isInBrowser()) {
    bWrite([]);
    return;
  }
  const db = await getDb();
  await db.execute("DELETE FROM edit_history");
}

/** @internal test hook */
export function _resetForTests(): void {
  _db = null;
  _schemaReady = false;
  _seq = 0;
}

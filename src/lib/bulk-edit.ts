/**
 * Bulk edit helpers — apply a tag / remove a tag / queue field edits
 * across N tracks at once. All operations report incremental progress
 * via an optional callback so the UI can render "x of N" + a result
 * toast.
 *
 * Tag operations go straight to `lib/tags.ts`. Field edits go into the
 * `pending_tag_edits` table — the Rust ID3 flusher (F1) drains it.
 *
 * Browser-mode: tag ops still work via the lib/tags.ts localStorage
 * fallback. Field edits accumulate in localStorage instead of the
 * SQLite table.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser, lsGet, lsSet } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";
import {
  addTagToTrack,
  listAllTags,
  loadTagsForTracks,
  removeTagFromTrack,
  type Tag,
} from "./tags";
import {
  newBatchId,
  recordHistory,
  type EditSource,
  type NewHistoryEntry,
} from "./edit-history";

export type FieldName =
  | "artist"
  | "title"
  | "album"
  | "year"
  | "genre"
  | "bpm"
  | "key"
  | "energy"
  | "comment";

export type BulkProgress = { done: number; total: number; current?: string };

export type BulkResult = {
  applied?: number;
  removed?: number;
  queued?: number;
  errors: number;
  errorMessages: string[];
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
  return _db;
}

export function resetBulkEditDbCache(): void {
  _db = null;
  _dbUuid = null;
}

export async function applyTagToTracks(
  paths: string[],
  tagId: number,
  onProgress?: (p: BulkProgress) => void,
): Promise<BulkResult> {
  const total = paths.length;
  let applied = 0;
  let errors = 0;
  const errorMessages: string[] = [];
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i];
    try {
      await addTagToTrack(path, tagId);
      applied += 1;
    } catch (e) {
      errors += 1;
      if (errorMessages.length < 10) {
        errorMessages.push(`${path}: ${(e as Error).message}`);
      }
    }
    onProgress?.({ done: i + 1, total, current: path });
  }
  return { applied, errors, errorMessages };
}

export async function removeTagFromTracks(
  paths: string[],
  tagId: number,
  onProgress?: (p: BulkProgress) => void,
): Promise<BulkResult> {
  const total = paths.length;
  let removed = 0;
  let errors = 0;
  const errorMessages: string[] = [];
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i];
    try {
      await removeTagFromTrack(path, tagId);
      removed += 1;
    } catch (e) {
      errors += 1;
      if (errorMessages.length < 10) {
        errorMessages.push(`${path}: ${(e as Error).message}`);
      }
    }
    onProgress?.({ done: i + 1, total, current: path });
  }
  return { removed, errors, errorMessages };
}

export type FieldEditOpts = {
  /** When set, replaces matches of `find` with `replace` inside the
   *  CURRENT field value (per-track read first). */
  findReplace?: { find: string; replace: string };
  onProgress?: (p: BulkProgress) => void;
  /** Where this edit came from — tags the entry in the history journal.
   *  Defaults to "bulk" (or "find-replace" when findReplace is set). */
  source?: EditSource;
  /** Group edits across multiple queueFieldEdit calls (e.g. autofill
   *  writing year + genre) into one revertable history batch. */
  batchId?: string;
};

/** Queue field edits into `pending_tag_edits`. The Rust F1 flusher
 *  writes them to ID3 on disk later. */
export async function queueFieldEdit(
  paths: string[],
  field: FieldName,
  newValue: string | null,
  opts: FieldEditOpts = {},
): Promise<BulkResult> {
  const total = paths.length;
  let queued = 0;
  let errors = 0;
  const errorMessages: string[] = [];
  const now = Math.floor(Date.now() / 1000);
  const source: EditSource =
    opts.source ?? (opts.findReplace ? "find-replace" : "bulk");
  const batchId = opts.batchId ?? newBatchId();
  const historyEntries: NewHistoryEntry[] = [];

  // Browser mode — store pending edits in localStorage under a flat list
  // so the UI can show a count. No SQL.
  if (isInBrowser()) {
    type PendingEntry = {
      path: string;
      field: FieldName;
      new_value: string | null;
      queued_at: number;
    };
    const KEY = "pending-tag-edits";
    const cur = lsGet<PendingEntry[]>(KEY, []);
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      let val = newValue;
      if (opts.findReplace) {
        // We can't read the file value in browser mode; treat newValue
        // as a literal replacement on the find pattern across the path
        // for demo purposes.
        val = path.split(opts.findReplace.find).join(opts.findReplace.replace);
      }
      cur.push({ path, field, new_value: val, queued_at: now });
      historyEntries.push({ path, field, old_value: null, new_value: val });
      queued += 1;
      opts.onProgress?.({ done: i + 1, total, current: path });
    }
    lsSet(KEY, cur);
    await recordHistory(historyEntries, source, batchId);
    return { queued, errors, errorMessages };
  }

  try {
    const db = await getDb();
    // For find-replace we need the current value per track — pull from
    // `tracks` table in one query then batch.
    let currentValues = new Map<string, string | null>();
    if (opts.findReplace) {
      const placeholders = paths.map(() => "?").join(",");
      try {
        const rows = await db.select<
          Array<{ path: string; v: string | number | null }>
        >(
          `SELECT path, ${field} AS v FROM tracks WHERE path IN (${placeholders})`,
          paths,
        );
        for (const r of rows) {
          currentValues.set(
            r.path,
            r.v == null ? null : String(r.v),
          );
        }
      } catch {
        /* table missing → leave map empty, fall through to literal newValue */
      }
    }
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      try {
        let val = newValue;
        if (opts.findReplace) {
          const cur = currentValues.get(path) ?? "";
          val = cur
            .split(opts.findReplace.find)
            .join(opts.findReplace.replace);
        }
        // Snapshot original value for conflict detection in F1's flusher.
        let original: string | null = null;
        try {
          const cur = await db.select<Array<{ v: string | number | null }>>(
            `SELECT ${field} AS v FROM tracks WHERE path = ?`,
            [path],
          );
          original = cur[0]?.v == null ? null : String(cur[0].v);
        } catch {
          /* tracks missing — skip original capture */
        }
        await db.execute(
          `INSERT OR REPLACE INTO pending_tag_edits
             (path, field, new_value, original_value, queued_at)
           VALUES (?, ?, ?, ?, ?)`,
          [path, field, val, original, now],
        );
        // Mirror into tracks immediately so search + the grid reflect the
        // edit without waiting for the next Sync/flush.
        const numeric =
          field === "year" || field === "bpm" || field === "energy";
        let mirror: string | number | null = val;
        if (numeric && val != null && val !== "") {
          const n = Number(val);
          mirror = Number.isNaN(n) ? val : n;
        } else if (val === "") {
          mirror = null;
        }
        try {
          await db.execute(`UPDATE tracks SET ${field} = ? WHERE path = ?`, [
            mirror,
            path,
          ]);
        } catch {
          /* tracks mirror is best-effort */
        }
        historyEntries.push({ path, field, old_value: original, new_value: val });
        queued += 1;
      } catch (e) {
        errors += 1;
        if (errorMessages.length < 10) {
          errorMessages.push(`${path}: ${(e as Error).message}`);
        }
      }
      opts.onProgress?.({ done: i + 1, total, current: path });
    }
  } catch (e) {
    errors = paths.length;
    errorMessages.push(`Could not open library DB: ${(e as Error).message}`);
  }
  await recordHistory(historyEntries, source, batchId);
  return { queued, errors, errorMessages };
}

/** Returns the union of tags present on any of the selected tracks.
 *  Used by the "Remove tag" tab to populate its dropdown. */
export async function loadCommonTagsForSelection(
  paths: string[],
): Promise<Tag[]> {
  if (paths.length === 0) return [];
  const tagsPerTrack = await loadTagsForTracks(paths);
  const seen = new Map<number, Tag>();
  for (const tags of tagsPerTrack.values()) {
    for (const t of tags) {
      if (!seen.has(t.id)) seen.set(t.id, t);
    }
  }
  return Array.from(seen.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

/** Helper: just re-exports listAllTags so the modal has one import. */
export { listAllTags };

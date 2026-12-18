/**
 * User-defined free-form tags for tracks (e.g. `wedding-banger`,
 * `transitions-well`, `club-ready`). These are SEPARATE from the
 * filename-derived variant flags in `variants.ts` — variants describe
 * what a file IS, tags describe what a DJ THINKS about it.
 *
 * Storage:
 *   - Tauri runtime: two tables in the active drive's library.db.
 *     We can't edit db.ts (other agents own it), so we open the same
 *     sqlite file independently and run CREATE TABLE IF NOT EXISTS on
 *     first access — schema is lazily provisioned.
 *   - Browser/Vite dev: localStorage under `tags/index` + `tags/track/<path>`.
 *     Mirrors the saved-lists.ts fallback pattern.
 *
 * Public API is the same in both modes so callers (Inspector, future
 * filter chips, bulk tagger) never have to branch.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser, lsGet, lsSet } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";

export type Tag = {
  id: number;
  name: string;
  color: string | null;
  created_at: number;
};

// ─── Tauri-mode DB plumbing ────────────────────────────────────────────────
let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
let _dbUuid: string | null = null;
let _schemaReady = false;

/** Reset the cached SQLite handle. Called by the drive-switch hook so a
 *  drive change point tag operations at the new drive's library.db. */
export function resetTagsDbCache(): void {
  _db = null;
  _dbUuid = null;
  _schemaReady = false;
}

async function getTagsDb() {
  const driveId = await getActiveDriveId();
  if (_db && _dbUuid === driveId && _schemaReady) return _db;
  // Drive changed (or first call) — drop the stale handle.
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
    // Lazy schema init. CREATE TABLE IF NOT EXISTS is idempotent so it's
    // safe to run on every cold start.
    await _db.execute(
      `CREATE TABLE IF NOT EXISTS user_tags (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         name TEXT UNIQUE NOT NULL,
         color TEXT,
         created_at INTEGER NOT NULL
       )`,
    );
    await _db.execute(
      `CREATE TABLE IF NOT EXISTS track_user_tags (
         track_path TEXT NOT NULL,
         tag_id INTEGER NOT NULL,
         PRIMARY KEY (track_path, tag_id)
       )`,
    );
    await _db.execute(
      `CREATE INDEX IF NOT EXISTS idx_track_user_tags_tag
         ON track_user_tags(tag_id)`,
    );
    _schemaReady = true;
  }
  return _db;
}

// ─── Browser-mode storage helpers ──────────────────────────────────────────
const BROWSER_INDEX_KEY = "tags/index";
const browserTrackKey = (path: string) => `tags/track/${path}`;

type BrowserIndex = { nextId: number; tags: Tag[] };

function bIndex(): BrowserIndex {
  return lsGet<BrowserIndex>(BROWSER_INDEX_KEY, { nextId: 1, tags: [] });
}
function bWriteIndex(ix: BrowserIndex): void {
  lsSet(BROWSER_INDEX_KEY, ix);
}
function bTrackTagIds(path: string): number[] {
  return lsGet<number[]>(browserTrackKey(path), []);
}
function bWriteTrackTagIds(path: string, ids: number[]): void {
  lsSet(browserTrackKey(path), ids);
}

// ─── Color helper ──────────────────────────────────────────────────────────
/**
 * Deterministic hue-derived chip color for tags that have no explicit
 * color set. Same input always yields the same output so the user sees
 * a stable color per tag across sessions.
 *
 * Fixed S/L keeps chips visually consistent — only hue varies.
 */
export function deterministicColor(name: string): string {
  const n = name.trim().toLowerCase();
  // FNV-ish 32-bit hash, plenty for hue selection.
  let h = 2166136261;
  for (let i = 0; i < n.length; i++) {
    h ^= n.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  const hue = h % 360;
  return `hsl(${hue} 55% 45%)`;
}

// ─── Public API ────────────────────────────────────────────────────────────
export async function listAllTags(): Promise<Tag[]> {
  if (isInBrowser()) {
    return [...bIndex().tags].sort((a, b) => a.name.localeCompare(b.name));
  }
  const db = await getTagsDb();
  const rows = await db.select<Tag[]>(
    "SELECT id, name, color, created_at FROM user_tags ORDER BY name COLLATE NOCASE ASC",
  );
  return rows;
}

export async function loadTagsForTrack(path: string): Promise<Tag[]> {
  if (isInBrowser()) {
    const ids = new Set(bTrackTagIds(path));
    return bIndex()
      .tags.filter((t) => ids.has(t.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  const db = await getTagsDb();
  const rows = await db.select<Tag[]>(
    `SELECT t.id, t.name, t.color, t.created_at
     FROM user_tags t
     JOIN track_user_tags tut ON tut.tag_id = t.id
     WHERE tut.track_path = ?
     ORDER BY t.name COLLATE NOCASE ASC`,
    [path],
  );
  return rows;
}

export async function loadTagsForTracks(
  paths: string[],
): Promise<Map<string, Tag[]>> {
  const out = new Map<string, Tag[]>();
  if (paths.length === 0) return out;

  if (isInBrowser()) {
    const tags = bIndex().tags;
    const byId = new Map(tags.map((t) => [t.id, t] as const));
    for (const p of paths) {
      const list: Tag[] = [];
      for (const id of bTrackTagIds(p)) {
        const t = byId.get(id);
        if (t) list.push(t);
      }
      list.sort((a, b) => a.name.localeCompare(b.name));
      if (list.length) out.set(p, list);
    }
    return out;
  }

  const db = await getTagsDb();
  // Chunk to avoid blowing SQLite's default 999 parameter ceiling.
  const CHUNK = 500;
  for (let i = 0; i < paths.length; i += CHUNK) {
    const slice = paths.slice(i, i + CHUNK);
    const placeholders = slice.map(() => "?").join(",");
    const rows = await db.select<
      Array<{
        track_path: string;
        id: number;
        name: string;
        color: string | null;
        created_at: number;
      }>
    >(
      `SELECT tut.track_path, t.id, t.name, t.color, t.created_at
       FROM track_user_tags tut
       JOIN user_tags t ON t.id = tut.tag_id
       WHERE tut.track_path IN (${placeholders})
       ORDER BY t.name COLLATE NOCASE ASC`,
      slice,
    );
    for (const r of rows) {
      const list = out.get(r.track_path) ?? [];
      list.push({
        id: r.id,
        name: r.name,
        color: r.color,
        created_at: r.created_at,
      });
      out.set(r.track_path, list);
    }
  }
  return out;
}

export async function createTag(name: string, color?: string): Promise<Tag> {
  const cleaned = name.trim();
  if (!cleaned) throw new Error("Tag name cannot be empty");
  const now = Math.floor(Date.now() / 1000);
  const explicitColor = color ?? null;

  if (isInBrowser()) {
    const ix = bIndex();
    const existing = ix.tags.find(
      (t) => t.name.toLowerCase() === cleaned.toLowerCase(),
    );
    if (existing) return existing;
    const tag: Tag = {
      id: ix.nextId,
      name: cleaned,
      color: explicitColor,
      created_at: now,
    };
    ix.tags.push(tag);
    ix.nextId += 1;
    bWriteIndex(ix);
    return tag;
  }

  const db = await getTagsDb();
  // Dedupe on name case-insensitively. SQLite UNIQUE without COLLATE
  // NOCASE only catches exact-case collisions, so do the lookup ourselves.
  const dupes = await db.select<Tag[]>(
    "SELECT id, name, color, created_at FROM user_tags WHERE name = ? COLLATE NOCASE",
    [cleaned],
  );
  if (dupes.length > 0) return dupes[0];

  const res = await db.execute(
    "INSERT INTO user_tags (name, color, created_at) VALUES (?, ?, ?)",
    [cleaned, explicitColor, now],
  );
  return {
    id: Number(res.lastInsertId),
    name: cleaned,
    color: explicitColor,
    created_at: now,
  };
}

export async function deleteTag(id: number): Promise<void> {
  if (isInBrowser()) {
    const ix = bIndex();
    ix.tags = ix.tags.filter((t) => t.id !== id);
    bWriteIndex(ix);
    // Cascade through every track that referenced this tag. No central
    // index of track keys in localStorage, so we walk the localStorage
    // namespace directly.
    if (typeof localStorage !== "undefined") {
      const prefix = "groovix-tagdeck:tags/track/";
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) keys.push(k);
      }
      for (const fullKey of keys) {
        const path = fullKey.slice("groovix-tagdeck:".length + "tags/track/".length);
        const ids = bTrackTagIds(path).filter((x) => x !== id);
        bWriteTrackTagIds(path, ids);
      }
    }
    return;
  }
  const db = await getTagsDb();
  // Cascade manually — we don't define a FK because the tracks table
  // is owned by db.ts (other agent) and we want zero coupling.
  await db.execute("DELETE FROM track_user_tags WHERE tag_id = ?", [id]);
  await db.execute("DELETE FROM user_tags WHERE id = ?", [id]);
}

export async function addTagToTrack(
  path: string,
  tagId: number,
): Promise<void> {
  if (isInBrowser()) {
    const ids = bTrackTagIds(path);
    if (!ids.includes(tagId)) {
      ids.push(tagId);
      bWriteTrackTagIds(path, ids);
    }
    return;
  }
  const db = await getTagsDb();
  await db.execute(
    "INSERT OR IGNORE INTO track_user_tags (track_path, tag_id) VALUES (?, ?)",
    [path, tagId],
  );
}

export async function removeTagFromTrack(
  path: string,
  tagId: number,
): Promise<void> {
  if (isInBrowser()) {
    const ids = bTrackTagIds(path).filter((x) => x !== tagId);
    bWriteTrackTagIds(path, ids);
    return;
  }
  const db = await getTagsDb();
  await db.execute(
    "DELETE FROM track_user_tags WHERE track_path = ? AND tag_id = ?",
    [path, tagId],
  );
}

export async function renameTag(id: number, newName: string): Promise<void> {
  const cleaned = newName.trim();
  if (!cleaned) throw new Error("Tag name cannot be empty");

  if (isInBrowser()) {
    const ix = bIndex();
    const collision = ix.tags.find(
      (t) => t.id !== id && t.name.toLowerCase() === cleaned.toLowerCase(),
    );
    if (collision) {
      throw new Error(`A tag named "${cleaned}" already exists`);
    }
    const tag = ix.tags.find((t) => t.id === id);
    if (!tag) return;
    tag.name = cleaned;
    bWriteIndex(ix);
    return;
  }

  const db = await getTagsDb();
  const collision = await db.select<Array<{ id: number }>>(
    "SELECT id FROM user_tags WHERE name = ? COLLATE NOCASE AND id != ?",
    [cleaned, id],
  );
  if (collision.length > 0) {
    throw new Error(`A tag named "${cleaned}" already exists`);
  }
  await db.execute("UPDATE user_tags SET name = ? WHERE id = ?", [cleaned, id]);
}

// ─── Test-only reset hook ──────────────────────────────────────────────────
/** @internal */
export function _resetTagsModuleForTests(): void {
  _db = null;
  _schemaReady = false;
}

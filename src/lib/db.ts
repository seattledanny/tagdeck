/**
 * Database access. Opens the active drive's library.db via tauri-plugin-sql
 * and exposes typed queries. The schema mirrors the Python TagDeck v1.7
 * `library.db` since they share the same on-disk file — see vault doc
 * `Projects/Groovix Design System/DATABASE.md` for the full schema reference.
 *
 * The active drive UUID is resolved by `lib/drives.ts` (Day 3 work) — we
 * cache the first lookup so subsequent queries don't re-hit the
 * filesystem. Use `switchActiveDrive(uuid)` to swap drives at runtime:
 * it closes the current connection + clears the cache so the next
 * getDb() opens the new drive's library.db.
 */
import Database from "@tauri-apps/plugin-sql";
import { mkdir } from "@tauri-apps/plugin-fs";
import { homeDir, join } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { getActiveDrive, setActiveDrive } from "./drives";
import { extractFeat } from "./normalize";

export type Track = {
  path: string;
  filename: string;
  source_folder: string;
  artist: string;
  title: string;
  album: string;
  year: number | null;
  genre: string;
  bpm: number | null;
  key: string;
  energy: number | null;
  duration: number | null;
  bitrate: number | null;
  sample_rate: number | null;
  file_size: number | null;
  comment: string;
  variant_edit: number;
  variant_remix: number;
  variant_clean: number;
  variant_dirty: number;
  variant_intro: number;
  /** Number of *curated* Serato crates this track lives in (catch-all
   * crates that hold ≥80% of the library are excluded — they're library
   * mirrors, not curatorial decisions). 0 when the track isn't in any
   * crate or when Serato data hasn't been imported. */
  crate_count: number;
  /** SHA-256 hex of the cover-art bytes when the scan extracted one.
   *  Inspector loads the file from `/Volumes/<drive>/_Groovix/covers/<hash>.<ext>`.
   *  Null when no cover was found (or scan ran with pullCovers off). */
  cover_hash: string | null;
  /** Number of Serato hot cues set on this track (parsed from the
   *  Serato Markers2 GEOB frame during scan). Null when the file
   *  has no Markers2 data. */
  cue_count: number | null;
  /** Number of Serato saved loops on this track. */
  loop_count: number | null;
  /** Serato track color as a packed RGB int (0x00RRGGBB). Null when
   *  the user never set a color or Serato wrote its "unset" sentinel. */
  serato_color: number | null;
  /** Scanner-side normalized strings — written by the Rust scanner's
   *  `norm()` (NFKD + lowercase + alphanumeric collapse). When present,
   *  search scoring uses these instead of re-normalizing artist/title
   *  on every keystroke. Falls back to runtime normalize when null
   *  (e.g. pre-migration rows). */
  norm_artist: string | null;
  norm_title: string | null;
  /** Featured-artist names parsed from the title at load time
   *  (`feat. Beyoncé`, `ft. Drake`, etc.), already normalized. Computed
   *  in `loadAllTracks` so search doesn't re-regex per keystroke. */
  feat_norm?: string;
  /** Integrated loudness (LUFS) measured by ReadySet's Platinum-Notes
   *  match, written back into the shared library.db. Present only for
   *  tracks ReadySet has processed — a *verified* "Clean" signal for the
   *  suite-integration detection (see lib/processing.ts). Undefined on
   *  legacy libraries where the column hasn't been populated yet. */
  loudness_lufs?: number | null;
  /** allin1 / ReadySet section analysis, JSON-encoded. Presence = the
   *  track has "Sections" (a SEPARATE flag from Processed). Undefined /
   *  null on legacy tracks — Sections is the new pipeline step. */
  sections_json?: string | null;
};

let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
/** Cached active drive identity. New-style entries carry `path`;
 *  legacy ones carry `uuid`. Cleared by switchActiveDrive(). */
let _cachedActive: { path: string | null; uuid: string | null } | null = null;
/** True while the last successful getDb() opened the cached Mac-side
 *  mirror instead of the on-drive library.db (because the drive was
 *  unreachable at open time). Surfaced to App.tsx via {@link isReadOnly}
 *  so it can show a banner + handle mutation failures gracefully. */
let _readOnly = false;

/** Whether the currently-open DB is the Mac-side cached copy (which
 *  is read-only — writes will fail at SQLite level). Used by App.tsx
 *  to render the "drive not connected" banner. */
export function isReadOnly(): boolean {
  return _readOnly;
}

/**
 * Close the current SQLite handle and clear the read-only flag so the
 * next `getDb()` re-runs the full flow (on-drive first, cache as
 * fallback). Used by App's "Try again" path after the user plugs the
 * drive back in — without this, getDb() short-circuits on the cached
 * handle and the banner never goes away even though the drive is now
 * reachable.
 */
export async function reopenDb(): Promise<void> {
  if (_db) {
    try {
      await _db.close();
    } catch {
      /* best-effort */
    }
    _db = null;
  }
  _readOnly = false;
}

async function getDb() {
  if (_db) return _db;
  if (!_cachedActive) _cachedActive = await getActiveDrive();
  let dbPath: string;
  if (_cachedActive.path) {
    // New world: catalog lives on the drive itself.
    dbPath = `${_cachedActive.path}/_Groovix/library.db`;
    // Ensure _Groovix exists so the first scan can create library.db
    // without bailing. The Rust `scan_drive` also does this, but
    // doing it here lets read-only TS queries also bootstrap the
    // file shape.
    try {
      await mkdir(`${_cachedActive.path}/_Groovix`, { recursive: true });
    } catch {
      /* directory exists already, or drive is read-only — fall through */
    }
    // If the file isn't there yet (fresh drive, never scanned), ask
    // Rust to bootstrap the schema so plugin-sql doesn't open an
    // empty file with no tracks table.
    try {
      await invoke<string>("init_drive_library", {
        drivePath: _cachedActive.path,
      });
    } catch {
      /* init is best-effort; the next scan will retry */
    }
  } else if (_cachedActive.uuid) {
    // Legacy fallback — read from ~/Library/.../drives/<uuid>/library.db.
    const home = await homeDir();
    dbPath = await join(
      home,
      "Library",
      "Application Support",
      "Groovix",
      "TagDeck",
      "drives",
      _cachedActive.uuid,
      "library.db",
    );
  } else {
    throw new Error(
      "No active drive — open the Add Drive wizard to point TagDeck at a drive.",
    );
  }
  // First, try to open the on-drive library. On success, fire off a
  // best-effort cache refresh so a future drive-unplugged session can
  // still browse what's there.
  try {
    _db = await Database.load(`sqlite:${dbPath}`);
    _readOnly = false;
    if (_cachedActive.path) {
      // Fire-and-forget; never await — slow SD card mirroring shouldn't
      // block the user from seeing their library.
      void import("./library-cache").then(({ refreshCache }) =>
        refreshCache(_cachedActive!.path!),
      );
    }
  } catch (onDriveErr) {
    // On-drive open failed (drive unplugged, _Groovix dir missing,
    // SQLite couldn't seek across the bus, etc). Fall back to the
    // Mac-side cache if we have one for this drive.
    if (_cachedActive.path) {
      const { cachedDbPath } = await import("./library-cache");
      const cached = await cachedDbPath(_cachedActive.path);
      if (cached) {
        _db = await Database.load(`sqlite:${cached}?mode=ro`);
        _readOnly = true;
      } else {
        throw onDriveErr;
      }
    } else {
      throw onDriveErr;
    }
  }
  // Lightweight migrations — additive ALTER TABLEs that ship alongside
  // a column rollout. SQLite will throw "duplicate column" once the
  // column already exists, which we swallow so the migration is a true
  // no-op on subsequent boots. Loading the app must not fail because
  // someone hasn't run a scan yet on a fresh library.db.
  for (const sql of [
    "ALTER TABLE tracks ADD COLUMN cover_hash TEXT",
    "ALTER TABLE tracks ADD COLUMN cue_count INTEGER",
    "ALTER TABLE tracks ADD COLUMN loop_count INTEGER",
    "ALTER TABLE tracks ADD COLUMN serato_color INTEGER",
    // Groovix suite-integration (additive, nullable). ReadySet writes the
    // measured Platinum-Notes loudness here; allin1/ReadySet write section
    // analysis into sections_json. Both are forward-looking contracts —
    // empty on legacy libraries, which read Processed via cues + the PN /
    // legacy-clean heuristic (see lib/processing.ts). Never dropped.
    "ALTER TABLE tracks ADD COLUMN loudness_lufs REAL",
    "ALTER TABLE tracks ADD COLUMN sections_json TEXT",
  ]) {
    try {
      await _db.execute(sql);
    } catch {
      /* column already present — expected on warm DBs */
    }
  }
  return _db;
}

/**
 * Switch the active drive at runtime. Closes the open SQLite handle
 * (so the OS releases the file lock + WAL files flush) and resets the
 * in-memory UUID cache so the next getDb() call opens the new drive.
 *
 * Persists the new uuid to active-drive.json so the choice survives a
 * restart. Caller is responsible for re-running loadAllTracks() +
 * pushing fresh tracks into the UI state.
 */
export async function switchActiveDrive(idOrPath: string): Promise<void> {
  if (!idOrPath) return;
  // Persist first so a crash mid-switch still leaves the user pointed
  // at their chosen drive on next launch.
  await setActiveDrive(idOrPath);
  if (_db) {
    try {
      await _db.close();
    } catch {
      /* close is best-effort — plugin-sql may already have torn down */
    }
    _db = null;
  }
  // Clear the cached identity so the next getDb() re-reads
  // active-drive.json — needed when callers switch from a legacy
  // UUID drive to a new path-based one (or vice versa).
  _cachedActive = null;
  // Drop the read-only flag — the next open will set it back to true
  // if the new drive isn't reachable either.
  _readOnly = false;
}

/** True when we're running in a plain browser (Vite dev) without Tauri's
 *  IPC bridge. Used to short-circuit DB / FS calls so the UI can render
 *  for visual + Playwright testing. */
function isInBrowser(): boolean {
  // @ts-expect-error — runtime probe for Tauri's injected globals.
  return typeof window !== "undefined" && !window.__TAURI_INTERNALS__;
}

export async function loadAllTracks(): Promise<Track[]> {
  if (isInBrowser()) {
    // Browser-mode fallback — return a small synthetic library so the
    // Library + Match screens have something to render against.
    return SYNTHETIC_LIBRARY;
  }
  const db = await getDb();
  // Two queries run in parallel:
  //   1. The tracks table itself (30K rows of metadata).
  //   2. Per-track crate counts, EXCLUDING catch-all crates (≥80% of total).
  // Counts are merged in JS — cheaper than a JOIN with GROUP BY at SQLite
  // size 30K and lets us keep the tracks query as a plain SELECT (which
  // SQLite can serve mostly from index without disk thrash).
  const [rows, crateCounts] = await Promise.all([
    db.select<Track[]>(
      "SELECT path, filename, source_folder, artist, title, album, year, " +
        "  genre, bpm, key, energy, duration, bitrate, sample_rate, " +
        "  file_size, comment, variant_edit, variant_remix, variant_clean, " +
        "  variant_dirty, variant_intro, cover_hash, " +
        "  cue_count, loop_count, serato_color, " +
        "  norm_artist, norm_title " +
        "FROM tracks",
    ),
    loadCrateCounts(),
  ]);
  // Two enrichments computed once per load so the per-keystroke filter
  // loop stays cheap: crate counts (already cached), and feat_norm
  // (parsed from titles). Both pay a one-time cost here instead of
  // 38K times per keystroke.
  for (const t of rows) {
    t.crate_count = crateCounts.get(t.path) ?? 0;
    t.feat_norm = extractFeat(t.title || "");
  }
  // Suite-integration enrichment — loudness / sections columns are recent
  // additive migrations that may not exist on an older read-only cache DB
  // (the ALTERs above no-op on `?mode=ro`). Query them separately + guarded
  // so a missing column degrades gracefully instead of failing the whole
  // load. On legacy libraries this returns nothing (columns are all NULL),
  // so it's cheap.
  await enrichProcessing(rows);
  return rows;
}

/** Best-effort merge of `loudness_lufs` + `sections_json` onto loaded tracks.
 *  Only pulls rows where at least one is set, so it's a no-op on the legacy
 *  library. Swallows "no such column" (pre-migration cache) entirely. */
async function enrichProcessing(rows: Track[]): Promise<void> {
  try {
    const db = await getDb();
    const extras = await db.select<
      Array<{ path: string; loudness_lufs: number | null; sections_json: string | null }>
    >(
      `SELECT path, loudness_lufs, sections_json FROM tracks
        WHERE loudness_lufs IS NOT NULL OR sections_json IS NOT NULL`,
    );
    if (extras.length === 0) return;
    const byPath = new Map(extras.map((e) => [e.path, e]));
    for (const t of rows) {
      const e = byPath.get(t.path);
      if (e) {
        t.loudness_lufs = e.loudness_lufs;
        t.sections_json = e.sections_json;
      }
    }
  } catch {
    /* columns absent on an old cache DB — detection falls back to filename
       + cue_count, which always exist. */
  }
}

async function loadCrateCounts(): Promise<Map<string, number>> {
  // Same logic as Python TagDeck's IN-CRATE filter:
  //   1. Find catch-all crates: crate_id whose membership >= 80% of total.
  //   2. Count, per track path, the number of NON-catch-all crates it
  //      belongs to. Returns Map<path, count>.
  // Defensive: if either Serato table is empty (e.g. user has the
  // backup drive selected but never imported Serato data), we return
  // an empty map and every track gets crate_count = 0.
  const db = await getDb();
  try {
    const totalRow = await db.select<{ n: number }[]>(
      "SELECT COUNT(*) AS n FROM tracks",
    );
    const total = totalRow[0]?.n ?? 0;
    if (!total) return new Map();
    const threshold = Math.floor(total * 0.8);
    const rows = await db.select<Array<{ path: string; cnt: number }>>(
      `WITH crate_sizes AS (
         SELECT crate_id, COUNT(*) AS n
         FROM serato_crate_membership
         GROUP BY crate_id
       )
       SELECT se.path AS path, COUNT(DISTINCT scm.crate_id) AS cnt
       FROM serato_enrichment se
       JOIN serato_crate_membership scm
         ON scm.asset_id = se.asset_id
       WHERE scm.crate_id NOT IN (
         SELECT crate_id FROM crate_sizes WHERE n >= ?
       )
       GROUP BY se.path`,
      [threshold],
    );
    const m = new Map<string, number>();
    for (const r of rows) {
      if (r.path && r.cnt > 0) m.set(r.path, r.cnt);
    }
    return m;
  } catch {
    // Serato tables not present on this drive — that's fine; crate counts
    // just stay 0 across the board.
    return new Map();
  }
}

/**
 * Wipe the library index — drops every row from `tracks` and
 * `scan_state` so the user can rescan from zero. By default also
 * removes the on-drive cover cache so a fresh scan rebuilds covers
 * cleanly (use `wipeCovers: false` to keep cached art).
 *
 * Returns the rough counts that were dropped so the caller can surface
 * a confirmation toast. Does NOT touch user-curated tables (tags,
 * ratings, edit_history, events) — those survive a reset.
 */
export async function resetLibrary(
  opts: { wipeCovers?: boolean } = {},
): Promise<{ tracksRemoved: number; coversRemoved: number }> {
  if (isInBrowser()) return { tracksRemoved: 0, coversRemoved: 0 };
  const wipeCovers = opts.wipeCovers !== false;

  const db = await getDb();
  // Count first so the caller can show how much was dropped.
  let tracksRemoved = 0;
  try {
    const row = await db.select<{ n: number }[]>(
      "SELECT COUNT(*) AS n FROM tracks",
    );
    tracksRemoved = row[0]?.n ?? 0;
  } catch {
    /* table missing — nothing to remove, leaves count at 0 */
  }
  await db.execute("DELETE FROM tracks");
  await db.execute("DELETE FROM scan_state");
  // VACUUM is cheap on a now-empty DB and reclaims the file size so
  // the next backup isn't carrying around dead pages.
  try {
    await db.execute("VACUUM");
  } catch {
    /* VACUUM can race with WAL checkpoints — non-fatal */
  }

  let coversRemoved = 0;
  if (wipeCovers) {
    try {
      const label = await getActiveDriveLabel();
      const coversDir = `/Volumes/${label}/_Groovix/covers`;
      const fs = await import("@tauri-apps/plugin-fs");
      if (await fs.exists(coversDir)) {
        // Count cached files so we can report "dropped N covers".
        try {
          const entries = await fs.readDir(coversDir);
          coversRemoved = entries.length;
        } catch {
          /* directory readable but listing failed — count stays 0 */
        }
        await fs.remove(coversDir, { recursive: true });
      }
    } catch {
      /* Drive ejected / covers dir missing / fs plugin error — non-fatal.
       * The DB reset already succeeded; cover cleanup is best-effort. */
    }
  }

  return { tracksRemoved, coversRemoved };
}

export async function getActiveDriveLabel(): Promise<string> {
  if (isInBrowser()) return "Browser (synthetic library)";
  // New-style drives: friendly label is the volume basename
  // (`/Volumes/My Music Drive` → `My Music Drive`). Legacy uuid-keyed
  // libraries read `meta.json` for the label, falling back to the
  // first 8 chars of the uuid.
  try {
    const { path, uuid } = await getActiveDrive();
    if (path) {
      const basename = path.split("/").filter(Boolean).pop() ?? path;
      return basename;
    }
    if (uuid) {
      const home = await homeDir();
      const metaPath = await join(
        home,
        "Library",
        "Application Support",
        "Groovix",
        "TagDeck",
        "drives",
        uuid,
        "meta.json",
      );
      const { exists, readTextFile } = await import("@tauri-apps/plugin-fs");
      if (await exists(metaPath)) {
        const text = await readTextFile(metaPath);
        const meta = JSON.parse(text) as { label?: string };
        if (meta.label) return meta.label;
      }
      return uuid.slice(0, 8);
    }
    return "TagDeck library";
  } catch {
    return "TagDeck library";
  }
}

// Browser-mode synthetic library — used by `pnpm dev` (Vite without
// Tauri) so we can render + smoke-test the UI without the Rust runtime.
const SYNTHETIC_LIBRARY: Track[] = [
  ["Drake", "One Dance", "8A", 104, 6, "/Volumes/X/Music/Drake - One Dance.mp3"],
  ["The Weeknd", "Blinding Lights", "11B", 171, 8, "/Volumes/X/Music/The Weeknd - Blinding Lights.mp3"],
  ["Beyoncé", "Halo", "12A", 80, 4, "/Volumes/X/Music/Beyonce - Halo.mp3"],
  ["SZA", "Snooze", "5A", 143, 5, "/Volumes/X/Music/SZA - Snooze.mp3"],
  ["Doja Cat", "Paint The Town Red", "9B", 100, 7, "/Volumes/X/Music/Doja Cat - Paint The Town Red.mp3"],
  ["Olivia Rodrigo", "Vampire", "3A", 138, 6, "/Volumes/X/Music/Olivia Rodrigo - Vampire.mp3"],
  ["Dua Lipa", "Houdini", "10B", 130, 8, "/Volumes/X/Music/Dua Lipa - Houdini.mp3"],
  ["Travis Scott", "FE!N", "4A", 150, 9, "/Volumes/X/Music/Travis Scott - FEIN.mp3"],
  ["Taylor Swift", "Cruel Summer", "7B", 170, 7, "/Volumes/X/Music/Taylor Swift - Cruel Summer.mp3"],
  ["Jack Harlow", "Lovin On Me", "1A", 105, 5, "/Volumes/X/Music/Jack Harlow - Lovin On Me.mp3"],
  ["Sabrina Carpenter", "Espresso", "6A", 104, 6, "/Volumes/X/Music/Sabrina Carpenter - Espresso.mp3"],
  ["Drake", "One Dance (Phase Edit)", "8A", 104, 7, "/Volumes/X/Music/Drake - One Dance (Phase Edit).mp3"],
].map(([artist, title, key, bpm, energy, path]) => ({
  path: path as string,
  filename: (path as string).split("/").pop() ?? "",
  source_folder: "Music Library",
  artist: artist as string,
  title: title as string,
  album: "",
  year: 2023,
  genre: "Pop",
  bpm: bpm as number,
  key: key as string,
  energy: energy as number,
  duration: 200,
  bitrate: 320,
  sample_rate: 44100,
  file_size: 8_000_000,
  comment: "",
  variant_edit: (title as string).toLowerCase().includes("edit") ? 1 : 0,
  variant_remix: 0,
  variant_clean: 0,
  variant_dirty: 0,
  variant_intro: 0,
  crate_count: 2,
  cover_hash: null,
  cue_count: null,
  loop_count: null,
  serato_color: null,
  norm_artist: null,
  norm_title: null,
}));

export function formatDuration(seconds: number | null): string {
  if (!seconds) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

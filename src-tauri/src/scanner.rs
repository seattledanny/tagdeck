// F2 · Library scanner.
//
// Walks a music root, reads tags via `lofty`, and UPSERTs into the
// per-drive `library.db`. Incremental: skips files whose on-disk
// mtime matches the row's `file_mtime`. Emits `scan-progress`
// events every BATCH_SIZE files. Tombstones any row whose path no
// longer exists on disk.
//
// Threading model:
//   • walkdir runs serially (cheap, IO-bound directory walk)
//   • tag reads run on a rayon pool (CPU/IO mix — Lofty parses
//     the whole tag header)
//   • SQLite writes are funneled through a single connection on
//     `spawn_blocking`; rayon hands results back via mpsc.
//
// macOS HFS+/APFS normalize filenames as NFD on disk, but Lofty
// and `std::fs` use the raw bytes so we just preserve whatever
// the walker hands us. `path` stays in the same form for both
// the disk-existence check and the DB lookup.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Instant;

/// Process-wide cancellation flag. The TS `cancel_scan` command flips
/// this true; the writer loop checks it between batches and breaks
/// early with whatever it's committed so far. Reset on every new
/// scan_drive() entry so a prior cancel never leaks into the next run.
static SCAN_CANCEL: AtomicBool = AtomicBool::new(false);

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::MimeType;
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};
use rayon::prelude::*;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

const BATCH_SIZE: usize = 100;
const TX_CHUNK_SIZE: usize = 500;
const MAX_REPORTED_ERRORS: usize = 50;
// Dev-only safety net for the dev machine when no active-drive.json
// exists and no new-style drive is mounted. TODO: remove before public
// release — in production "no active drive" should error out so the
// frontend can surface the Add Drive wizard.
const DEV_FALLBACK_DRIVE_UUID: &str = "00000000-0000-0000-0000-000000000000";

const AUDIO_EXTS: &[&str] = &[
    "mp3", "m4a", "flac", "wav", "aiff", "aif", "ogg", "opus", "wma", "alac",
];

/// Files below this size are almost certainly samples, loops, one-shots
/// or stems — not real songs a DJ wants in the library. 256 KiB is well
/// under a 1-minute MP3 at any usable bitrate (~64 KB/s + headers ≈
/// 60 KB minimum) but well above the multi-MB minimum for a real track.
const MIN_AUDIO_BYTES: u64 = 256 * 1024;

#[derive(Debug, Serialize, Clone)]
pub struct ScanProgress {
    pub scanned: u32,
    pub total: u32,
    pub current_path: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct ScanError {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Serialize, Default, Clone)]
pub struct ScanReport {
    pub files_seen: u32,
    pub files_added: u32,
    pub files_updated: u32,
    pub files_removed: u32,
    pub files_skipped: u32,
    pub files_errored: u32,
    pub elapsed_ms: u64,
    pub errors: Vec<ScanError>,
    /// Cover-art tally — newly cached this scan (post-dedup). Same
    /// album scanned twice only counts on the first run.
    #[serde(default)]
    pub covers_added: u32,
    /// Total bytes of cover art newly written to the per-drive cache
    /// during this scan. Powers the banner's "+47 MB cover art" delta.
    #[serde(default)]
    pub covers_bytes_added: u64,
}

/// Tauri command. Invoked from the TS layer.
///
/// `drive_uuid` resolution: arg → active-drive.json → FALLBACK.
/// `pull_covers` controls cover-art extraction (embedded APIC +
/// folder.jpg/cover.jpg/front.jpg fallback). When None we default to
/// true so existing callers stay working.
#[tauri::command]
pub async fn scan_drive(
    app: AppHandle,
    drive_path: Option<String>,
    drive_uuid: Option<String>,
    music_root: String,
    pull_covers: Option<bool>,
) -> Result<ScanReport, String> {
    let pull_covers = pull_covers.unwrap_or(true);
    // Reset cancellation per scan — a stale `true` from a previous run
    // (e.g. user cancelled then immediately re-scanned) would otherwise
    // short-circuit the new run instantly.
    SCAN_CANCEL.store(false, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        run_scan(app, drive_path, drive_uuid, music_root, pull_covers)
    })
    .await
    .map_err(|e| format!("scan task panicked: {e}"))?
}

/// Signal the running scan to bail out at the next safe point (between
/// SQLite transaction batches). Idempotent — flipping the flag twice
/// is the same as flipping it once. The next `scan_drive` call resets
/// it back to false.
#[tauri::command]
pub fn cancel_scan() {
    SCAN_CANCEL.store(true, Ordering::SeqCst);
}

/// Initialize a fresh `library.db` at `<drive_path>/_Groovix/library.db`.
///
/// Creates the `_Groovix/` directory if needed, opens (or creates) the
/// SQLite file, and runs every `CREATE TABLE IF NOT EXISTS` the rest
/// of TagDeck expects. Safe to call on an already-initialized drive —
/// every statement is idempotent.
///
/// This is the entry point for the new "library lives on the drive"
/// model: AddDriveWizard calls this before the first scan, the Serato
/// import + history import call it before they try to open the file.
#[tauri::command]
pub async fn init_drive_library(drive_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || init_drive_library_sync(&drive_path))
        .await
        .map_err(|e| format!("init_drive_library task panicked: {e}"))?
}

fn init_drive_library_sync(drive_path: &str) -> Result<String, String> {
    let drive = std::path::Path::new(drive_path);
    if !drive.is_dir() {
        return Err(format!("drive path is not a directory: {drive_path}"));
    }
    let groovix = drive.join("_Groovix");
    std::fs::create_dir_all(&groovix)
        .map_err(|e| format!("create _Groovix dir: {e}"))?;
    let db_path = groovix.join("library.db");

    let conn = Connection::open(&db_path)
        .map_err(|e| format!("open/create library.db: {e}"))?;
    conn.pragma_update(None, "journal_mode", "WAL").ok();
    conn.pragma_update(None, "synchronous", "NORMAL").ok();

    // Full schema bootstrap — every table the rest of TagDeck touches.
    // CREATE TABLE IF NOT EXISTS makes the whole batch a no-op on a
    // drive that's already been initialized once.
    conn.execute_batch(TRACKS_SCHEMA)
        .map_err(|e| format!("create tracks schema: {e}"))?;
    // Per-feature tables (plays, serato_*) are created lazily by their
    // owning modules on first use, but we go ahead and create them
    // here so a fresh library.db has the full surface from minute one.
    let _ = conn.execute_batch(SUPPORTING_SCHEMA);

    Ok(db_path.to_string_lossy().into_owned())
}

const TRACKS_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS tracks (
    path TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    source_folder TEXT,
    artist TEXT,
    title TEXT,
    album TEXT,
    year INTEGER,
    genre TEXT,
    bpm REAL,
    key TEXT,
    energy INTEGER,
    duration INTEGER,
    bitrate INTEGER,
    sample_rate INTEGER,
    file_size INTEGER,
    track_no INTEGER,
    disc_no INTEGER,
    comment TEXT,
    variant_edit INTEGER DEFAULT 0,
    variant_remix INTEGER DEFAULT 0,
    variant_clean INTEGER DEFAULT 0,
    variant_dirty INTEGER DEFAULT 0,
    variant_intro INTEGER DEFAULT 0,
    scanned_at INTEGER,
    first_seen_at INTEGER,
    last_modified_at INTEGER,
    norm_artist TEXT,
    norm_title TEXT,
    norm_combined TEXT,
    file_mtime INTEGER,
    cover_hash TEXT,
    cue_count INTEGER,
    loop_count INTEGER,
    serato_color INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title);
CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album);
CREATE INDEX IF NOT EXISTS idx_tracks_year ON tracks(year);
CREATE INDEX IF NOT EXISTS idx_tracks_genre ON tracks(genre);
CREATE INDEX IF NOT EXISTS idx_tracks_bpm ON tracks(bpm);
CREATE INDEX IF NOT EXISTS idx_tracks_key ON tracks(key);
CREATE INDEX IF NOT EXISTS idx_tracks_norm_artist ON tracks(norm_artist);
CREATE INDEX IF NOT EXISTS idx_tracks_norm_title ON tracks(norm_title);

CREATE TABLE IF NOT EXISTS scan_state (
    folder TEXT PRIMARY KEY,
    last_scanned_at INTEGER,
    track_count INTEGER
);

CREATE TABLE IF NOT EXISTS pending_tag_edits (
    path TEXT NOT NULL,
    field TEXT NOT NULL,
    new_value TEXT,
    original_value TEXT,
    queued_at INTEGER NOT NULL,
    PRIMARY KEY(path, field)
);
";

const SUPPORTING_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS serato_crate (
    id INTEGER PRIMARY KEY,
    name TEXT,
    parent_id INTEGER,
    path TEXT
);
CREATE TABLE IF NOT EXISTS serato_enrichment (
    asset_id INTEGER PRIMARY KEY,
    path TEXT
);
CREATE INDEX IF NOT EXISTS idx_serato_enrichment_path
    ON serato_enrichment(path);
CREATE TABLE IF NOT EXISTS serato_crate_membership (
    asset_id INTEGER NOT NULL,
    crate_id INTEGER NOT NULL,
    PRIMARY KEY(asset_id, crate_id)
);
CREATE INDEX IF NOT EXISTS idx_serato_crate_membership_crate
    ON serato_crate_membership(crate_id);
";

/// Delete every track whose absolute path lives under `music_root`, plus
/// the matching `scan_state` row. Files on disk are NOT touched — this
/// is a library-only operation. Returns the count of rows removed so
/// the UI can confirm the destructive action with a real number.
///
/// Drive resolution: pass `drive_path` (new-style `/Volumes/X`) or
/// `drive_uuid` (legacy) — falls through `resolve_library_db_path()`
/// to active-drive.json then the dev fallback, so both args are
/// optional.
#[tauri::command]
pub async fn remove_folder(
    drive_path: Option<String>,
    drive_uuid: Option<String>,
    music_root: String,
) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let db_path = resolve_library_db_path(drive_path, drive_uuid);
        if !db_path.exists() {
            return Err(format!("library.db not found at {}", db_path.display()));
        }
        let conn = Connection::open(&db_path).map_err(|e| format!("open db: {e}"))?;
        // Trailing-slash normalization mirrors the scanner's tombstone
        // logic so "/Music Library/Pop" doesn't accidentally match
        // "/Music Library/Pop Hits".
        let mut prefix = music_root.clone();
        if !prefix.ends_with('/') {
            prefix.push('/');
        }
        let like = format!("{}%", prefix);
        let removed = conn
            .execute(
                "DELETE FROM tracks WHERE path = ?1 OR path LIKE ?2",
                params![music_root, like],
            )
            .map_err(|e| format!("delete tracks: {e}"))? as u32;
        // scan_state is keyed by the music_root string itself — drop
        // the entry so a re-add scans fresh instead of pretending
        // there's a recent timestamp.
        let _ = conn.execute(
            "DELETE FROM scan_state WHERE folder = ?1",
            params![music_root],
        );
        Ok(removed)
    })
    .await
    .map_err(|e| format!("remove_folder task panicked: {e}"))?
}

// ─── core scan ─────────────────────────────────────────────────────────────

fn run_scan(
    app: AppHandle,
    drive_path: Option<String>,
    drive_uuid: Option<String>,
    music_root: String,
    pull_covers: bool,
) -> Result<ScanReport, String> {
    let started = Instant::now();
    let mut report = ScanReport::default();

    let db_path = resolve_library_db_path(drive_path.clone(), drive_uuid);
    if !db_path.exists() {
        // New world: when we resolved to a drive-side library.db that
        // doesn't exist yet (fresh drive, never initialized), create
        // it now so the user doesn't have to run a separate "init"
        // step before their first scan.
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                format!("create _Groovix dir at {}: {e}", parent.display())
            })?;
        }
        // Bootstrap the schema in the freshly-created file.
        let conn = Connection::open(&db_path).map_err(|e| {
            format!("open library.db at {}: {e}", db_path.display())
        })?;
        conn.execute_batch(TRACKS_SCHEMA)
            .map_err(|e| format!("init tracks schema: {e}"))?;
        let _ = conn.execute_batch(SUPPORTING_SCHEMA);
    }

    let root_path = PathBuf::from(&music_root);
    if !root_path.exists() {
        return Err(format!("music_root does not exist: {}", music_root));
    }

    // 1. Walk the disk. `follow_links(false)` avoids symlink cycles
    //    (e.g. user mounted a backup volume inside the library root).
    //    `filter_entry` prunes whole subtrees up front — never recursing
    //    into hidden / macOS / Serato dirs is the difference between
    //    indexing 31K songs and indexing 172K everything-files on a
    //    typical DJ drive that also holds samples + project bundles.
    let disk_files: Vec<DiskFile> = WalkDir::new(&root_path)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !should_skip_entry(e))
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter(|e| is_audio_file(e.path()))
        .filter_map(|e| {
            let md = e.metadata().ok()?;
            // Drop samples / loops / one-shots — they pass the
            // extension filter (.wav, .aif) but aren't real songs.
            if md.len() < MIN_AUDIO_BYTES {
                return None;
            }
            let mtime = md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            Some(DiskFile {
                path: e.path().to_string_lossy().into_owned(),
                size: md.len() as i64,
                mtime,
            })
        })
        .collect();

    let total = disk_files.len() as u32;
    report.files_seen = total;

    // 2. Load existing path → file_mtime map so we can skip
    //    unchanged files without touching the tag reader.
    let mut conn = Connection::open(&db_path).map_err(|e| format!("open db: {e}"))?;
    conn.pragma_update(None, "journal_mode", "WAL").ok();
    conn.pragma_update(None, "synchronous", "NORMAL").ok();
    // Idempotent migrations — these columns may already exist on
    // older libraries built before the cover / Markers2 pipelines
    // shipped. SQLite throws "duplicate column" which we swallow so
    // these stay one-line no-ops on rerun.
    let _ = conn.execute("ALTER TABLE tracks ADD COLUMN cover_hash TEXT", []);
    let _ = conn.execute("ALTER TABLE tracks ADD COLUMN cue_count INTEGER", []);
    let _ = conn.execute("ALTER TABLE tracks ADD COLUMN loop_count INTEGER", []);
    let _ = conn.execute("ALTER TABLE tracks ADD COLUMN serato_color INTEGER", []);

    let existing = load_existing(&conn).map_err(|e| format!("load existing: {e}"))?;

    // Partition into (skip vs needs-read).
    let mut to_read: Vec<DiskFile> = Vec::new();
    for df in &disk_files {
        match existing.get(&df.path) {
            Some(&prev_mtime) if prev_mtime == df.mtime => {
                report.files_skipped += 1;
            }
            _ => to_read.push(df.clone()),
        }
    }

    // Discovery event — fired BEFORE the tag-read loop so the banner
    // can show the total count + ETA immediately, even on a giant
    // library where the first 100-file batch won't land for a few
    // seconds. `scanned = files_skipped` reflects the unchanged files
    // we just decided to bypass.
    let _ = app.emit(
        "scan-progress",
        ScanProgress {
            scanned: report.files_skipped,
            total,
            current_path: String::new(),
        },
    );

    // 3. Read tags in parallel via rayon, stream results to the
    //    SQLite writer through an mpsc channel.
    let (tx, rx) = mpsc::channel::<TagResult>();
    let to_read_count = to_read.len();
    let app_for_progress = app.clone();
    let total_for_progress = total;
    let skipped_for_progress = report.files_skipped;
    let covers_dir = if pull_covers {
        covers_dir_for(&root_path)
    } else {
        None
    };
    // Best-effort: create the covers dir up front so workers don't race
    // mkdir attempts. Missing dir just means cover writes silently skip.
    if let Some(ref d) = covers_dir {
        let _ = std::fs::create_dir_all(d);
    }
    let covers_dir_for_writer = covers_dir.clone();

    // Spawn the writer first so the channel never backs up.
    let writer = std::thread::spawn(move || {
        write_results(
            &mut conn,
            rx,
            app_for_progress,
            total_for_progress,
            skipped_for_progress,
            covers_dir_for_writer,
        )
    });

    to_read.into_par_iter().for_each_with(tx, |tx, df| {
        let result = read_tags(&df, pull_covers);
        // Ignore send errors — only fires if the writer panicked,
        // in which case we'll surface the panic from the join.
        let _ = tx.send(result);
    });

    let write_outcome = writer
        .join()
        .map_err(|_| "sqlite writer thread panicked".to_string())?;
    let WriteOutcome {
        added,
        updated,
        errored,
        errors,
        covers_added,
        covers_bytes_added,
        ..
    } = write_outcome.map_err(|e| format!("sqlite writer: {e}"))?;
    report.files_added = added;
    report.files_updated = updated;
    report.files_errored = errored;
    report.errors = errors;
    report.covers_added = covers_added;
    report.covers_bytes_added = covers_bytes_added;
    let _ = to_read_count; // suppress unused warning in optimized build

    // 4. Tombstone — remove DB rows whose paths no longer exist
    //    on disk. We need a fresh connection because the writer
    //    moved the old one.
    let mut conn = Connection::open(&db_path).map_err(|e| format!("reopen db: {e}"))?;
    let disk_set: HashSet<&str> = disk_files.iter().map(|d| d.path.as_str()).collect();
    let removed = remove_missing(&mut conn, &disk_set, &root_path)
        .map_err(|e| format!("tombstone: {e}"))?;
    report.files_removed = removed;

    // 5. scan_state upsert.
    let now = now_unix();
    let final_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
        .unwrap_or(0);
    conn.execute(
        "INSERT INTO scan_state (folder, last_scanned_at, track_count)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(folder) DO UPDATE SET
           last_scanned_at = excluded.last_scanned_at,
           track_count = excluded.track_count",
        params![music_root, now, final_count],
    )
    .map_err(|e| format!("scan_state upsert: {e}"))?;

    report.elapsed_ms = started.elapsed().as_millis() as u64;
    let _ = app.emit(
        "scan-progress",
        ScanProgress {
            scanned: total,
            total,
            current_path: String::new(),
        },
    );
    Ok(report)
}

// ─── path + uuid helpers ───────────────────────────────────────────────────

/// Path-based library.db location — `<drive_path>/_Groovix/library.db`.
/// This is the new home for the per-drive catalog: lives on the drive,
/// travels with it, no UUID juggling. The UUID-based legacy path stays
/// reachable via `library_db_path_for_external` until we migrate.
pub(crate) fn library_db_path_for_drive(drive_path: &str) -> PathBuf {
    PathBuf::from(drive_path).join("_Groovix").join("library.db")
}

/// Resolution chain for "which library.db do we open?":
///   1. caller passes `drive_path` → use `<drive_path>/_Groovix/library.db`
///   2. caller passes `drive_uuid` → legacy `~/Library/.../drives/<uuid>/`
///   3. read `active-drive.json` → prefer `path` field, fall back to `uuid`
///   4. last resort: hardcoded DEV_FALLBACK_DRIVE_UUID under ~/Library
///
/// Returns the library.db path; callers should `.exists()` before
/// opening so they can surface a useful error.
pub(crate) fn resolve_library_db_path(
    drive_path: Option<String>,
    drive_uuid: Option<String>,
) -> PathBuf {
    if let Some(p) = drive_path.filter(|s| !s.trim().is_empty()) {
        return library_db_path_for_drive(&p);
    }
    if let Some(u) = drive_uuid.filter(|s| !s.trim().is_empty()) {
        return library_db_path(&u);
    }
    // Read active-drive.json — accepts both new `{"path": "..."}` and
    // legacy `{"uuid": "..."}` shapes during the transition.
    if let Some(home) = dirs_home() {
        let p = home
            .join("Library")
            .join("Application Support")
            .join("Groovix")
            .join("TagDeck")
            .join("active-drive.json");
        if let Ok(text) = std::fs::read_to_string(&p) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(path) = v.get("path").and_then(|x| x.as_str()) {
                    if !path.is_empty() {
                        return library_db_path_for_drive(path);
                    }
                }
                if let Some(uuid) = v.get("uuid").and_then(|x| x.as_str()) {
                    if !uuid.is_empty() {
                        return library_db_path(uuid);
                    }
                }
            }
        }
    }
    library_db_path(DEV_FALLBACK_DRIVE_UUID)
}

fn library_db_path(uuid: &str) -> PathBuf {
    let mut p = dirs_home().unwrap_or_else(|| PathBuf::from("/"));
    p.push("Library");
    p.push("Application Support");
    p.push("Groovix");
    p.push("TagDeck");
    p.push("drives");
    p.push(uuid);
    p.push("library.db");
    p
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn is_audio_file(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let lower = e.to_ascii_lowercase();
            AUDIO_EXTS.iter().any(|&a| a == lower.as_str())
        })
        .unwrap_or(false)
}

/// Predicate for `WalkDir::filter_entry` — returns true for entries
/// the scanner should NOT touch. Pruning at the dir level prevents the
/// walker from descending into junk subtrees at all (cheap), keeping
/// the file count honest:
///   • Hidden entries (`.DS_Store`, `.Trashes`, `.fseventsd`, `._Resource`)
///   • macOS resource-fork archives (`__MACOSX`)
///   • Serato internal data (`_Serato_`)
fn should_skip_entry(e: &walkdir::DirEntry) -> bool {
    // Never skip the walk root — even if the user pointed scan at
    // a directory whose own name is hidden (`.Music`), we should
    // still index its contents.
    if e.depth() == 0 {
        return false;
    }
    let name = match e.file_name().to_str() {
        Some(n) => n,
        None => return false,
    };
    if name.starts_with('.') {
        return true;
    }
    if e.file_type().is_dir() && (name == "__MACOSX" || name == "_Serato_") {
        return true;
    }
    false
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

// ─── existing-row lookup ──────────────────────────────────────────────────

fn load_existing(conn: &Connection) -> rusqlite::Result<std::collections::HashMap<String, i64>> {
    let mut stmt = conn.prepare("SELECT path, COALESCE(file_mtime, 0) FROM tracks")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
    let mut map = std::collections::HashMap::with_capacity(32_000);
    for row in rows {
        if let Ok((p, m)) = row {
            map.insert(p, m);
        }
    }
    Ok(map)
}

// ─── per-file model + tag reading ─────────────────────────────────────────

#[derive(Clone)]
struct DiskFile {
    path: String,
    size: i64,
    mtime: i64,
}

#[derive(Debug, Default)]
struct ParsedTags {
    artist: Option<String>,
    title: Option<String>,
    album: Option<String>,
    year: Option<i32>,
    genre: Option<String>,
    bpm: Option<f64>,
    musical_key: Option<String>,
    energy: Option<i32>,
    duration_secs: Option<i32>,
    bitrate: Option<i32>,
    sample_rate: Option<i32>,
    track_no: Option<i32>,
    disc_no: Option<i32>,
    comment: Option<String>,
}

enum TagOutcome {
    Ok(ParsedTags),
    Err(String),
}

struct TagResult {
    file: DiskFile,
    outcome: TagOutcome,
    /// Cover-art bytes + sha256 hash + extension. Present when the user
    /// asked for cover extraction and we found either an embedded APIC
    /// frame or a sibling folder.jpg/cover.jpg/front.jpg. The single-
    /// threaded writer dedupes by hash and writes to disk.
    cover: Option<CoverPayload>,
    /// Serato Markers2 summary — cue count + loop count + track color.
    /// Always populated (empty default when the file has no GEOB frame).
    markers: crate::serato_markers::Markers2Summary,
}

struct CoverPayload {
    bytes: Vec<u8>,
    hash: String,
    ext: String,
}

const COVER_FALLBACK_NAMES: &[&str] = &[
    "folder.jpg", "folder.jpeg", "folder.png",
    "cover.jpg",  "cover.jpeg",  "cover.png",
    "front.jpg",  "front.jpeg",  "front.png",
];
/// Skip covers larger than this — runaway 4K artwork eats the cache and
/// the inspector only renders at 320×320 anyway. 8 MiB is forgiving.
const COVER_MAX_BYTES: usize = 8 * 1024 * 1024;

fn read_tags(df: &DiskFile, pull_covers: bool) -> TagResult {
    let mut cover: Option<CoverPayload> = None;
    let outcome = match Probe::open(&df.path).and_then(|p| p.read()) {
        Ok(tagged) => {
            let mut t = ParsedTags::default();
            let props = tagged.properties();
            t.duration_secs = Some(props.duration().as_secs() as i32);
            t.bitrate = props.audio_bitrate().map(|b| b as i32);
            t.sample_rate = props.sample_rate().map(|r| r as i32);

            if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                t.artist = tag.artist().map(|s| s.into_owned()).filter(|s| !s.is_empty());
                t.title = tag.title().map(|s| s.into_owned()).filter(|s| !s.is_empty());
                t.album = tag.album().map(|s| s.into_owned()).filter(|s| !s.is_empty());
                t.genre = tag.genre().map(|s| s.into_owned()).filter(|s| !s.is_empty());
                t.year = tag.year().map(|y| y as i32);
                t.track_no = tag.track().map(|n| n as i32);
                t.disc_no = tag.disk().map(|n| n as i32);
                t.comment = tag.comment().map(|s| s.into_owned()).filter(|s| !s.is_empty());

                // BPM — try the standard tempo key, fall back to TBPM.
                if let Some(s) = tag.get_string(&ItemKey::Bpm) {
                    t.bpm = s.trim().parse::<f64>().ok();
                }
                if t.bpm.is_none() {
                    if let Some(s) = tag.get_string(&ItemKey::IntegerBpm) {
                        t.bpm = s.trim().parse::<f64>().ok();
                    }
                }

                // Initial key (TKEY or vendor equivalents).
                if let Some(s) = tag.get_string(&ItemKey::InitialKey) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        t.musical_key = Some(trimmed.to_string());
                    }
                }

                // Energy — TXXX:EnergyLevel (or "Energy"), as set by
                // Mixed In Key / Platinum Notes. Lofty 0.21 does not
                // expose a named ItemKey for this, so scan custom items.
                {
                    for item in tag.items() {
                        if let lofty::tag::ItemKey::Unknown(name) = item.key() {
                            let lower = name.to_ascii_lowercase();
                            if lower.contains("energy") {
                                if let Some(v) = item.value().text() {
                                    if let Ok(n) = v.trim().parse::<i32>() {
                                        t.energy = Some(n);
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }

                // Embedded cover — first picture (any type). Sibling
                // fallback is handled below if this didn't fire.
                if pull_covers && cover.is_none() {
                    if let Some(pic) = tag.pictures().first() {
                        let bytes = pic.data().to_vec();
                        if !bytes.is_empty() && bytes.len() <= COVER_MAX_BYTES {
                            let ext = mime_to_ext(pic.mime_type());
                            cover = Some(make_cover(bytes, ext));
                        }
                    }
                }
            }
            TagOutcome::Ok(t)
        }
        Err(e) => TagOutcome::Err(format!("{e}")),
    };

    // Sibling-file fallback — only when no embedded art was found.
    if pull_covers && cover.is_none() {
        cover = read_sibling_cover(&df.path);
    }

    // Serato Markers2 — best-effort cue/loop/color summary from the
    // GEOB frame. Empty default on FLAC/WAV (no ID3) or untagged
    // tracks. Runs in the same parallel worker as the tag read, and
    // the file is already in OS cache from lofty's pass.
    let markers = crate::serato_markers::extract(&df.path);

    TagResult {
        file: df.clone(),
        outcome,
        cover,
        markers,
    }
}

fn mime_to_ext(mime: Option<&MimeType>) -> String {
    match mime {
        Some(MimeType::Jpeg) => "jpg".into(),
        Some(MimeType::Png) => "png".into(),
        Some(MimeType::Gif) => "gif".into(),
        Some(MimeType::Bmp) => "bmp".into(),
        Some(MimeType::Tiff) => "tif".into(),
        _ => "jpg".into(), // safe default — most APIC payloads are JPEG
    }
}

fn make_cover(bytes: Vec<u8>, ext: String) -> CoverPayload {
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let hash = format!("{:x}", hasher.finalize());
    CoverPayload { bytes, hash, ext }
}

/// Walks the audio file's directory looking for the conventional
/// `folder.jpg` / `cover.jpg` / `front.jpg` (and their .jpeg / .png
/// variants, case-insensitive). Returns the first hit's bytes hashed.
fn read_sibling_cover(audio_path: &str) -> Option<CoverPayload> {
    let p = Path::new(audio_path);
    let dir = p.parent()?;
    let entries = std::fs::read_dir(dir).ok()?;
    let mut by_lower: std::collections::HashMap<String, PathBuf> =
        std::collections::HashMap::new();
    for e in entries.flatten() {
        if !e.file_type().ok().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        if let Some(name) = e.file_name().to_str() {
            by_lower.insert(name.to_ascii_lowercase(), e.path());
        }
    }
    for needle in COVER_FALLBACK_NAMES {
        if let Some(path) = by_lower.get(*needle) {
            if let Ok(md) = std::fs::metadata(path) {
                if (md.len() as usize) > COVER_MAX_BYTES {
                    continue;
                }
            }
            if let Ok(bytes) = std::fs::read(path) {
                if bytes.is_empty() {
                    continue;
                }
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_else(|| "jpg".into());
                return Some(make_cover(bytes, ext));
            }
        }
    }
    None
}

/// `/Volumes/<drive>/Music Library/sub/...` → `/Volumes/<drive>/_Groovix/covers`.
/// Returns None for non-`/Volumes/` roots so we never write outside an
/// external drive on accident.
fn covers_dir_for(music_root: &Path) -> Option<PathBuf> {
    let s = music_root.to_string_lossy();
    let rest = s.strip_prefix("/Volumes/")?;
    let drive = rest.split('/').next()?;
    if drive.is_empty() {
        return None;
    }
    Some(
        PathBuf::from("/Volumes")
            .join(drive)
            .join("_Groovix")
            .join("covers"),
    )
}

/// Idempotent: writes the cover to <covers_dir>/<hash>.<ext> when the
/// file isn't already on disk. Updates the running tally only on real
/// new writes (cross-scan dedup honored via the existence check).
fn write_cover_if_new(covers_dir: &Path, cover: &CoverPayload, outcome: &mut WriteOutcome) {
    // In-scan dedup short-circuit — many tracks on an album share a
    // cover and we don't want to re-hit the filesystem for every one.
    if outcome.seen_covers.contains(&cover.hash) {
        return;
    }
    let target = covers_dir.join(format!("{}.{}", cover.hash, cover.ext));
    if !target.exists() {
        // Best-effort: drive could be read-only / unmounted mid-scan.
        // Silently skip — the cover_hash column still gets set so a
        // later rescan can fill in the file.
        if std::fs::write(&target, &cover.bytes).is_ok() {
            outcome.covers_added += 1;
            outcome.covers_bytes_added += cover.bytes.len() as u64;
        }
    }
    outcome.seen_covers.insert(cover.hash.clone());
}

// ─── normalization + variant flags ────────────────────────────────────────

fn norm(s: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let nfkd: String = s.nfkd().collect();
    let mut out = String::with_capacity(nfkd.len());
    let mut prev_space = true;
    for ch in nfkd.chars() {
        // Drop combining marks (diacritics).
        if unicode_normalization::char::is_combining_mark(ch) {
            continue;
        }
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            out.push(lower);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

#[derive(Default)]
struct VariantFlags {
    edit: bool,
    remix: bool,
    clean: bool,
    dirty: bool,
    intro: bool,
}

fn detect_variants(filename: &str) -> VariantFlags {
    let lower = filename.to_ascii_lowercase();
    VariantFlags {
        edit: lower.contains("edit"),
        remix: lower.contains("remix"),
        clean: lower.contains("clean"),
        dirty: lower.contains("dirty"),
        intro: lower.contains("intro"),
    }
}

fn filename_of(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

fn source_folder_of(path: &str) -> Option<String> {
    Path::new(path)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
}

// ─── SQLite writer ────────────────────────────────────────────────────────

struct WriteOutcome {
    added: u32,
    updated: u32,
    errored: u32,
    errors: Vec<ScanError>,
    covers_added: u32,
    covers_bytes_added: u64,
    /// Hashes of covers we've already written this scan — avoids
    /// double-counting an album's shared cover. Persisted-across-scans
    /// dedup is handled by checking the file existence on disk.
    seen_covers: HashSet<String>,
}

fn write_results(
    conn: &mut Connection,
    rx: mpsc::Receiver<TagResult>,
    app: AppHandle,
    total: u32,
    skipped: u32,
    covers_dir: Option<PathBuf>,
) -> rusqlite::Result<WriteOutcome> {
    let mut outcome = WriteOutcome {
        added: 0,
        updated: 0,
        errored: 0,
        errors: Vec::new(),
        covers_added: 0,
        covers_bytes_added: 0,
        seen_covers: HashSet::new(),
    };
    let mut buffer: Vec<TagResult> = Vec::with_capacity(TX_CHUNK_SIZE);
    let mut processed: u32 = skipped;
    let mut last_emit_path = String::new();
    let mut since_emit: u32 = 0;

    loop {
        match rx.recv() {
            Ok(r) => {
                last_emit_path = r.file.path.clone();
                buffer.push(r);
                processed += 1;
                since_emit += 1;
                if buffer.len() >= TX_CHUNK_SIZE {
                    flush(conn, &mut buffer, &mut outcome, covers_dir.as_deref())?;
                    // Honor cancellation between commits — checking here
                    // means everything in the batch is already durable, so
                    // the cancelled run still produces a usable DB.
                    if SCAN_CANCEL.load(Ordering::SeqCst) {
                        break;
                    }
                }
                if since_emit >= BATCH_SIZE as u32 {
                    let _ = app.emit(
                        "scan-progress",
                        ScanProgress {
                            scanned: processed,
                            total,
                            current_path: last_emit_path.clone(),
                        },
                    );
                    since_emit = 0;
                }
            }
            Err(_) => break, // channel closed — all readers done
        }
    }
    if !buffer.is_empty() {
        flush(conn, &mut buffer, &mut outcome, covers_dir.as_deref())?;
    }
    let _ = app.emit(
        "scan-progress",
        ScanProgress {
            scanned: processed,
            total,
            current_path: last_emit_path,
        },
    );
    Ok(outcome)
}

fn flush(
    conn: &mut Connection,
    buffer: &mut Vec<TagResult>,
    outcome: &mut WriteOutcome,
    covers_dir: Option<&Path>,
) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    for r in buffer.drain(..) {
        // Persist any cover before the row write so the column write
        // can reference the on-disk file path with confidence.
        if let (Some(dir), Some(cover)) = (covers_dir, r.cover.as_ref()) {
            write_cover_if_new(dir, cover, outcome);
        }
        // We store the cached cover's *filename* in the cover_hash column
        // (e.g. "abc123...def.jpg") so the Inspector can resolve it to
        // `/Volumes/<drive>/_Groovix/covers/<filename>` without a second
        // lookup. Hash alone wouldn't carry the extension.
        let cover_file = r.cover.as_ref().map(|c| format!("{}.{}", c.hash, c.ext));
        let markers = r.markers;
        match r.outcome {
            TagOutcome::Ok(tags) => {
                let was_new = upsert_track(&tx, &r.file, &tags, cover_file.as_deref(), &markers)?;
                if was_new {
                    outcome.added += 1;
                } else {
                    outcome.updated += 1;
                }
            }
            TagOutcome::Err(msg) => {
                outcome.errored += 1;
                if outcome.errors.len() < MAX_REPORTED_ERRORS {
                    outcome.errors.push(ScanError {
                        path: r.file.path,
                        message: msg,
                    });
                }
            }
        }
    }
    tx.commit()?;
    Ok(())
}

/// Returns true when the row was newly inserted (not previously
/// present in the tracks table).
fn upsert_track(
    tx: &Transaction,
    df: &DiskFile,
    tags: &ParsedTags,
    cover_hash: Option<&str>,
    markers: &crate::serato_markers::Markers2Summary,
) -> rusqlite::Result<bool> {
    let now = now_unix();
    let filename = filename_of(&df.path);
    let source_folder = source_folder_of(&df.path);
    let variants = detect_variants(&filename);

    let norm_artist = tags.artist.as_deref().map(norm).filter(|s| !s.is_empty());
    let norm_title = tags.title.as_deref().map(norm).filter(|s| !s.is_empty());
    let norm_combined = match (norm_artist.as_deref(), norm_title.as_deref()) {
        (Some(a), Some(t)) => Some(format!("{a} {t}")),
        (Some(a), None) => Some(a.to_string()),
        (None, Some(t)) => Some(t.to_string()),
        (None, None) => None,
    };

    let prev_first_seen: Option<i64> = tx
        .query_row(
            "SELECT first_seen_at FROM tracks WHERE path = ?1",
            params![df.path],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()?
        .flatten();
    let was_new = prev_first_seen.is_none();
    let first_seen_at = prev_first_seen.unwrap_or(now);

    // Markers2 fields. cue_count / loop_count are stored as nullable
    // ints — None means "not analyzed" (FLAC / WAV / Markers2-free
    // file). The COALESCE in the UPDATE arm keeps the prior value
    // when a fresh scan can't read Markers2, so a track that lost its
    // ID3 tag for some other reason doesn't lose its Serato data.
    let cue_count: Option<i32> = if markers.cue_count > 0 {
        Some(markers.cue_count as i32)
    } else {
        None
    };
    let loop_count: Option<i32> = if markers.loop_count > 0 {
        Some(markers.loop_count as i32)
    } else {
        None
    };
    let serato_color: Option<i32> = markers.color;

    tx.execute(
        "INSERT INTO tracks (
            path, filename, source_folder, artist, title, album, year, genre,
            bpm, key, energy, duration, bitrate, sample_rate, file_size,
            track_no, disc_no, comment,
            variant_edit, variant_remix, variant_clean, variant_dirty, variant_intro,
            scanned_at, first_seen_at, last_modified_at,
            norm_artist, norm_title, norm_combined, file_mtime, cover_hash,
            cue_count, loop_count, serato_color
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
            ?9, ?10, ?11, ?12, ?13, ?14, ?15,
            ?16, ?17, ?18,
            ?19, ?20, ?21, ?22, ?23,
            ?24, ?25, ?26,
            ?27, ?28, ?29, ?30, ?31,
            ?32, ?33, ?34
         )
         ON CONFLICT(path) DO UPDATE SET
            filename = excluded.filename,
            source_folder = excluded.source_folder,
            artist = excluded.artist,
            title = excluded.title,
            album = excluded.album,
            year = excluded.year,
            genre = excluded.genre,
            bpm = excluded.bpm,
            key = excluded.key,
            energy = excluded.energy,
            duration = excluded.duration,
            bitrate = excluded.bitrate,
            sample_rate = excluded.sample_rate,
            file_size = excluded.file_size,
            track_no = excluded.track_no,
            disc_no = excluded.disc_no,
            comment = excluded.comment,
            variant_edit = excluded.variant_edit,
            variant_remix = excluded.variant_remix,
            variant_clean = excluded.variant_clean,
            variant_dirty = excluded.variant_dirty,
            variant_intro = excluded.variant_intro,
            scanned_at = excluded.scanned_at,
            last_modified_at = excluded.last_modified_at,
            norm_artist = excluded.norm_artist,
            norm_title = excluded.norm_title,
            norm_combined = excluded.norm_combined,
            file_mtime = excluded.file_mtime,
            cover_hash = COALESCE(excluded.cover_hash, tracks.cover_hash),
            cue_count = COALESCE(excluded.cue_count, tracks.cue_count),
            loop_count = COALESCE(excluded.loop_count, tracks.loop_count),
            serato_color = COALESCE(excluded.serato_color, tracks.serato_color)",
        params![
            df.path,
            filename,
            source_folder,
            tags.artist,
            tags.title,
            tags.album,
            tags.year,
            tags.genre,
            tags.bpm,
            tags.musical_key,
            tags.energy,
            tags.duration_secs,
            tags.bitrate,
            tags.sample_rate,
            df.size,
            tags.track_no,
            tags.disc_no,
            tags.comment,
            variants.edit as i32,
            variants.remix as i32,
            variants.clean as i32,
            variants.dirty as i32,
            variants.intro as i32,
            now,
            first_seen_at,
            df.mtime,
            norm_artist,
            norm_title,
            norm_combined,
            df.mtime,
            cover_hash,
            cue_count,
            loop_count,
            serato_color,
        ],
    )?;
    Ok(was_new)
}

// ─── tombstones ───────────────────────────────────────────────────────────

fn remove_missing(
    conn: &mut Connection,
    disk_set: &HashSet<&str>,
    root: &Path,
) -> rusqlite::Result<u32> {
    // We only want to tombstone rows that live UNDER the music_root
    // we just scanned — otherwise scanning one folder would clobber
    // every other folder's rows. Use a LIKE prefix match on the
    // canonicalized root path.
    let root_str = root.to_string_lossy().to_string();
    let mut like = root_str.clone();
    if !like.ends_with('/') {
        like.push('/');
    }
    like.push('%');

    let candidate_paths: Vec<String> = {
        let mut stmt = conn.prepare("SELECT path FROM tracks WHERE path LIKE ?1")?;
        let rows = stmt.query_map(params![like], |r| r.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let mut to_delete: Vec<String> = Vec::new();
    for p in &candidate_paths {
        if !disk_set.contains(p.as_str()) {
            to_delete.push(p.clone());
        }
    }

    if to_delete.is_empty() {
        return Ok(0);
    }

    let tx = conn.transaction()?;
    {
        let mut del = tx.prepare("DELETE FROM tracks WHERE path = ?1")?;
        for p in &to_delete {
            del.execute(params![p])?;
        }
    }
    tx.commit()?;
    Ok(to_delete.len() as u32)
}

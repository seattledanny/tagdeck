//! Legacy-to-path migration.
//!
//! Before this refactor, library.db lived under
//! `~/Library/Application Support/Groovix/TagDeck/drives/<uuid>/library.db`
//! on the Mac that scanned the drive — Mac-local, not portable. The new
//! layout keeps it at `<drive>/_Groovix/library.db` next to the music.
//!
//! Two commands here:
//!
//!  - `inspect_legacy_library` peeks at a legacy library.db and infers
//!    which physical drive it was scanned from (by reading
//!    `tracks.source_folder` and parsing the `/Volumes/<X>` prefix).
//!    Used by:
//!      * the drive picker, to hide a legacy entry when its target
//!        drive is currently mounted as a new-style entry
//!      * the migration banner, to decide whether to surface the
//!        "move onto drive" prompt at all
//!
//!  - `migrate_legacy_library` is the one-shot move: copy library.db
//!    (+ WAL/SHM siblings) onto the target drive's `_Groovix/`, then
//!    rename the legacy dir to `<uuid>.migrated-<ts>` so a future
//!    listDrives() forgets about it without losing the bytes if
//!    something went wrong.
//!
//! Both commands are blocking; we wrap them in `spawn_blocking` so a
//! slow SD card doesn't stall the Tauri event loop.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

fn home_dir() -> Result<PathBuf, String> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "HOME env var not set".to_string())
}

fn legacy_drive_dir(uuid: &str) -> Result<PathBuf, String> {
    Ok(home_dir()?
        .join("Library/Application Support/Groovix/TagDeck/drives")
        .join(uuid))
}

/// Read one `source_folder` from the legacy library and parse out its
/// `/Volumes/<X>` prefix. Returns `None` when the library is empty,
/// when its tracks live on the boot disk (no `/Volumes/...` prefix to
/// migrate onto), or when the file itself is missing.
#[tauri::command]
pub async fn inspect_legacy_library(
    legacy_uuid: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_sync(&legacy_uuid))
        .await
        .map_err(|e| format!("inspect task panicked: {e}"))?
}

fn inspect_sync(legacy_uuid: &str) -> Result<Option<String>, String> {
    let db_path = legacy_drive_dir(legacy_uuid)?.join("library.db");
    if !db_path.exists() {
        return Ok(None);
    }
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("open legacy library.db: {e}"))?;
    let folder: Option<String> = conn
        .query_row(
            "SELECT source_folder FROM tracks
              WHERE source_folder IS NOT NULL LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("query source_folder: {e}"))?;
    Ok(folder.and_then(parse_volumes_prefix))
}

/// `"/Volumes/X/foo/bar"` → `Some("/Volumes/X")`. Anything else → None.
fn parse_volumes_prefix(folder: String) -> Option<String> {
    let rest = folder.strip_prefix("/Volumes/")?;
    let drive = rest.split('/').next()?;
    if drive.is_empty() {
        return None;
    }
    Some(format!("/Volumes/{drive}"))
}

#[derive(Serialize)]
pub struct MigrationReport {
    pub source: String,
    pub dest: String,
    pub bytes_copied: u64,
    /// Where the old `<uuid>/` directory was renamed to. Kept on disk
    /// so a worried user can roll back manually.
    pub archived_to: String,
}

/// Copy `<home>/.../drives/<uuid>/library.db` onto
/// `<drive>/_Groovix/library.db` (plus WAL/SHM siblings if present),
/// then rename the legacy directory to `<uuid>.migrated-<ts>` so it
/// drops out of `listDrives()`. Refuses to clobber an existing
/// `_Groovix/library.db` on the target — user has to clear it first
/// or pick a different drive.
#[tauri::command]
pub async fn migrate_legacy_library(
    legacy_uuid: String,
    drive_path: String,
) -> Result<MigrationReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        migrate_sync(&legacy_uuid, &drive_path)
    })
    .await
    .map_err(|e| format!("migration task panicked: {e}"))?
}

fn migrate_sync(legacy_uuid: &str, drive_path: &str) -> Result<MigrationReport, String> {
    let legacy_dir = legacy_drive_dir(legacy_uuid)?;
    let legacy_db = legacy_dir.join("library.db");
    if !legacy_db.exists() {
        return Err(format!(
            "legacy library.db not found at {}",
            legacy_db.display()
        ));
    }

    let target_drive = Path::new(drive_path);
    if !target_drive.is_dir() {
        return Err(format!("target drive not mounted: {drive_path}"));
    }

    let target_groovix = target_drive.join("_Groovix");
    fs::create_dir_all(&target_groovix)
        .map_err(|e| format!("create _Groovix dir: {e}"))?;

    let target_db = target_groovix.join("library.db");
    if target_db.exists() {
        return Err(format!(
            "target already has a library at {} — clear it first or pick a different drive",
            target_db.display()
        ));
    }

    let bytes = fs::copy(&legacy_db, &target_db)
        .map_err(|e| format!("copy library.db: {e}"))?;

    // Best-effort copy of WAL + SHM siblings. SQLite can recover from
    // their absence (the main file is consistent at write-boundary),
    // but copying them keeps in-flight transactions intact.
    for ext in ["-wal", "-shm"] {
        let src = legacy_dir.join(format!("library.db{ext}"));
        if src.exists() {
            let _ = fs::copy(&src, target_groovix.join(format!("library.db{ext}")));
        }
    }

    // Rename the whole legacy directory aside. Keeps the bytes around
    // (the user can manually rollback by renaming it back) but hides
    // it from listDrives()'s legacy enumeration.
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let archived = legacy_dir
        .parent()
        .ok_or_else(|| "legacy dir has no parent".to_string())?
        .join(format!("{legacy_uuid}.migrated-{now}"));
    fs::rename(&legacy_dir, &archived)
        .map_err(|e| format!("archive legacy dir: {e}"))?;

    Ok(MigrationReport {
        source: legacy_db.to_string_lossy().into_owned(),
        dest: target_db.to_string_lossy().into_owned(),
        bytes_copied: bytes,
        archived_to: archived.to_string_lossy().into_owned(),
    })
}

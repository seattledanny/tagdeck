//! Read-only Mac mirror of an on-drive `library.db`.
//!
//! Lets the user browse + search a previously-indexed library when
//! the source drive is unplugged. Mutations still target the on-drive
//! DB (which is unreachable when offline) and will fail loudly via
//! the existing TS error handling — we intentionally don't try to
//! sync edits back into the cache, because that would diverge from
//! the on-drive source of truth.
//!
//! Layout:
//!   `~/Library/Application Support/Groovix/TagDeck/cache/<hash>/library.db`
//!
//! `<hash>` is a stable, filesystem-safe encoding of the drive's
//! absolute path so every drive has its own slot and re-plugging the
//! same drive uses the same cache.

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::scanner::library_db_path_for_drive;

fn home_dir() -> Result<PathBuf, String> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "HOME env var not set".to_string())
}

/// Hex-encoded SHA-256 of the drive path, truncated to 16 chars. Stable
/// across remounts (same path → same slot) and safe for filesystem use.
fn drive_slot(drive_path: &str) -> String {
    let mut h = Sha256::new();
    h.update(drive_path.as_bytes());
    let digest = h.finalize();
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn cache_dir_for_drive(drive_path: &str) -> Result<PathBuf, String> {
    Ok(home_dir()?
        .join("Library/Application Support/Groovix/TagDeck/cache")
        .join(drive_slot(drive_path)))
}

/// Where the cached copy of `<drive>/_Groovix/library.db` lives. Public
/// so `lib/db.ts` can read from it directly via the SQL plugin when
/// the on-drive file is unreachable.
pub fn cache_db_path(drive_path: &str) -> Result<PathBuf, String> {
    Ok(cache_dir_for_drive(drive_path)?.join("library.db"))
}

#[derive(Serialize)]
pub struct CacheReport {
    /// Absolute path the cache was written to.
    pub dest: String,
    /// Bytes copied (compressed sizes are not used yet — this is the
    /// raw DB file size).
    pub bytes: u64,
    /// Whether the source actually existed at copy time. False return
    /// means we skipped (e.g. user invoked the cache call but the
    /// drive is offline). Surfaced so TS can fall back gracefully.
    pub copied: bool,
}

/// Mirror the on-drive `library.db` (+ WAL/SHM) into the Mac cache
/// slot. Idempotent — safe to call after every successful drive load.
/// Skips when the source doesn't exist (drive unplugged) so callers
/// can fire-and-forget without worrying about race conditions.
#[tauri::command]
pub async fn cache_active_library_db(drive_path: String) -> Result<CacheReport, String> {
    tauri::async_runtime::spawn_blocking(move || cache_sync(&drive_path))
        .await
        .map_err(|e| format!("cache task panicked: {e}"))?
}

fn cache_sync(drive_path: &str) -> Result<CacheReport, String> {
    let source = library_db_path_for_drive(drive_path);
    let dest = cache_db_path(drive_path)?;
    if !source.exists() {
        return Ok(CacheReport {
            dest: dest.to_string_lossy().into_owned(),
            bytes: 0,
            copied: false,
        });
    }
    let cache_dir = cache_dir_for_drive(drive_path)?;
    fs::create_dir_all(&cache_dir).map_err(|e| format!("create cache dir: {e}"))?;
    let bytes = fs::copy(&source, &dest).map_err(|e| format!("copy library.db: {e}"))?;
    // WAL + SHM siblings — best effort. Without them SQLite recovers
    // from the journal at next open; their absence isn't fatal.
    for ext in ["-wal", "-shm"] {
        let src = source.with_file_name(format!("library.db{ext}"));
        if src.exists() {
            let _ = fs::copy(&src, dest.with_file_name(format!("library.db{ext}")));
        }
    }
    // Write a tiny metadata file so debugging is easier — last refresh
    // timestamp + source path for sanity checking.
    let _ = fs::write(
        cache_dir.join("cached-at.json"),
        format!(
            r#"{{ "source": "{}", "cached_at_unix": {} }}"#,
            drive_path.replace('"', "\\\""),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
        ),
    );
    Ok(CacheReport {
        dest: dest.to_string_lossy().into_owned(),
        bytes,
        copied: true,
    })
}

/// Return the cache path for a drive, regardless of whether a file
/// exists there yet. The TS fallback uses this when the on-drive
/// open fails so it can attempt the cache.
#[tauri::command]
pub fn cached_library_db_path(drive_path: String) -> Result<Option<String>, String> {
    let p = cache_db_path(&drive_path)?;
    if p.exists() {
        Ok(Some(p.to_string_lossy().into_owned()))
    } else {
        Ok(None)
    }
}

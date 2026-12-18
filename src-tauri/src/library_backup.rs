//! D4 · Library backup. Copies the active drive's `library.db` to a
//! versioned snapshot under `~/Library/Application Support/Groovix/
//! TagDeck/backups/<uuid>/library-<timestamp>.db`. Trivially
//! restorable by copying the file back over `library.db` while
//! TagDeck is closed.
//!
//! Backups are full SQLite file copies — not incremental — because
//! they're small (~30 MB for 30K tracks) and the simplicity beats a
//! pg_dump-style approach. Pruning to the N most recent backups
//! happens here so the user doesn't have to think about it.

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::scanner::resolve_library_db_path;

const DEFAULT_KEEP: usize = 10;

#[derive(Serialize)]
pub struct BackupReport {
    pub source: String,
    pub dest: String,
    pub bytes: u64,
    pub pruned: u32,
    pub kept: u32,
    pub elapsed_ms: u64,
}

fn home_dir() -> Result<PathBuf, String> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "HOME env var not set".to_string())
}

/// Where to put backups for a given library.db.
///
/// For new-style path-based drives the source is `<drive>/_Groovix/library.db`
/// and backups go in the sibling `backups/` dir on the same drive — they
/// travel with the catalog. For legacy uuid-keyed libraries
/// (`~/Library/.../drives/<uuid>/library.db`) we keep the old
/// `~/Library/.../backups/<uuid>/` location so existing snapshots stay
/// reachable.
fn backups_dir_for_source(source: &PathBuf) -> Result<PathBuf, String> {
    let parent = source
        .parent()
        .ok_or_else(|| format!("library.db has no parent dir: {source:?}"))?;
    // New-style: parent ends in `_Groovix`. Put backups beside it.
    if parent.file_name().and_then(|s| s.to_str()) == Some("_Groovix") {
        return Ok(parent.join("backups"));
    }
    // Legacy: parent is `~/Library/.../drives/<uuid>/`. Mirror old layout
    // at `~/Library/.../backups/<uuid>/`.
    let uuid = parent
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "legacy drive dir has no name".to_string())?;
    let home = home_dir()?;
    Ok(home
        .join("Library/Application Support/Groovix/TagDeck/backups")
        .join(uuid))
}

#[tauri::command]
pub async fn backup_library(
    drive_path: Option<String>,
    drive_uuid: Option<String>,
    keep: Option<usize>,
) -> Result<BackupReport, String> {
    let start = SystemTime::now();
    let source = resolve_library_db_path(drive_path, drive_uuid);
    if !source.exists() {
        return Err(format!("library.db not found at {source:?}"));
    }

    let backups_dir = backups_dir_for_source(&source)?;
    fs::create_dir_all(&backups_dir)
        .map_err(|e| format!("mkdir backups: {e}"))?;

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let ts = format_timestamp(now_secs);
    let dest = backups_dir.join(format!("library-{ts}.db"));

    fs::copy(&source, &dest).map_err(|e| format!("copy: {e}"))?;
    let bytes = fs::metadata(&dest)
        .map(|m| m.len())
        .unwrap_or(0);

    // Prune older backups, keeping the N most recent.
    let keep_n = keep.unwrap_or(DEFAULT_KEEP);
    let mut entries: Vec<_> = fs::read_dir(&backups_dir)
        .map_err(|e| format!("read backups dir: {e}"))?
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.path()
                .extension()
                .and_then(|x| x.to_str())
                .map(|ext| ext == "db")
                .unwrap_or(false)
        })
        .collect();
    entries.sort_by(|a, b| b.file_name().cmp(&a.file_name())); // newest first
    let mut pruned = 0u32;
    for (i, entry) in entries.iter().enumerate() {
        if i >= keep_n {
            let _ = fs::remove_file(entry.path());
            pruned += 1;
        }
    }
    let kept = (entries.len() as u32).saturating_sub(pruned);

    let elapsed_ms = SystemTime::now()
        .duration_since(start)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    Ok(BackupReport {
        source: source.to_string_lossy().to_string(),
        dest: dest.to_string_lossy().to_string(),
        bytes,
        pruned,
        kept,
        elapsed_ms,
    })
}

#[derive(Serialize)]
pub struct BackupEntry {
    pub filename: String,
    pub path: String,
    pub bytes: u64,
    pub created_unix: u64,
}

#[tauri::command]
pub async fn list_library_backups(
    drive_path: Option<String>,
    drive_uuid: Option<String>,
) -> Result<Vec<BackupEntry>, String> {
    let source = resolve_library_db_path(drive_path, drive_uuid);
    let backups_dir = backups_dir_for_source(&source)?;
    if !backups_dir.exists() {
        return Ok(vec![]);
    }
    let mut out: Vec<BackupEntry> = fs::read_dir(&backups_dir)
        .map_err(|e| format!("read backups dir: {e}"))?
        .filter_map(|e| e.ok())
        .filter_map(|entry| {
            let p = entry.path();
            if p.extension()? != "db" {
                return None;
            }
            let m = fs::metadata(&p).ok()?;
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some(BackupEntry {
                filename: p.file_name()?.to_string_lossy().to_string(),
                path: p.to_string_lossy().to_string(),
                bytes: m.len(),
                created_unix: mtime,
            })
        })
        .collect();
    out.sort_by(|a, b| b.created_unix.cmp(&a.created_unix));
    Ok(out)
}

fn format_timestamp(unix: u64) -> String {
    // YYYYMMDD-HHMMSS, UTC. Tiny standalone formatter to avoid pulling
    // chrono just for this — already a dep on the Rust side but no need
    // to drag it in if we can avoid it.
    let days_since_epoch = (unix / 86_400) as i64;
    let secs_today = unix % 86_400;
    let hours = (secs_today / 3600) as u32;
    let minutes = ((secs_today % 3600) / 60) as u32;
    let seconds = (secs_today % 60) as u32;
    let (year, month, day) = civil_from_days(days_since_epoch);
    format!("{year:04}{month:02}{day:02}-{hours:02}{minutes:02}{seconds:02}")
}

// Howard Hinnant's date algorithm — turns days-since-epoch (1970-01-01)
// into (year, month, day). Public domain.
fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = if m <= 2 { y + 1 } else { y } as i32;
    (y, m, d)
}

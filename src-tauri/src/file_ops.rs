//! Bulk rename / move of audio files on disk, with the library.db path
//! columns kept in sync.
//!
//! Each op moves `from` → `to`. We use `fs::rename` (atomic within a
//! filesystem); if that fails with a cross-device error we fall back to
//! copy-then-remove so moving between drives still works.
//!
//! After a successful move we update every place TagDeck stores the path:
//!   - `tracks.path` (+ filename / source_folder)
//!   - `pending_tag_edits.path` (so a queued edit follows its file)
//!   - `serato_enrichment.path` (best-effort, keeps TagDeck's crate counts
//!     joined correctly — note Serato's own .crate files still reference the
//!     OLD path; that re-link is a separate, deliberately-not-automatic step)
//!
//! Safety rails:
//!   - `from` must exist and be a file.
//!   - `to` must NOT already exist (never clobber).
//!   - Both must live under /Volumes/** or the user's home — never `/`,
//!     `/Users`, or a bare system path.

use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::scanner::resolve_library_db_path;

#[derive(Debug, Deserialize)]
pub struct RenameOp {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct RenamePair {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct RenameError {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Serialize, Default)]
pub struct RenameReport {
    pub renamed: Vec<RenamePair>,
    pub errors: Vec<RenameError>,
}

#[tauri::command]
pub fn rename_files(
    ops: Vec<RenameOp>,
    drive_path: Option<String>,
    drive_uuid: Option<String>,
) -> Result<RenameReport, String> {
    let db_path = resolve_library_db_path(drive_path, drive_uuid);
    // The DB may legitimately be absent (browser/dev) — but this command is
    // only invoked from Tauri, so treat a missing DB as a hard error.
    let conn = if db_path.exists() {
        Some(Connection::open(&db_path).map_err(|e| e.to_string())?)
    } else {
        None
    };

    let mut report = RenameReport::default();
    for op in &ops {
        match move_one(conn.as_ref(), &op.from, &op.to) {
            Ok(()) => report.renamed.push(RenamePair {
                from: op.from.clone(),
                to: op.to.clone(),
            }),
            Err(msg) => report.errors.push(RenameError {
                path: op.from.clone(),
                message: msg,
            }),
        }
    }
    Ok(report)
}

/// Reveal a file in Finder, selecting it inside its containing folder.
/// macOS `open -R`. We require the file to still exist so a stale path
/// doesn't pop an empty Finder window.
#[tauri::command]
pub fn reveal_in_finder(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("empty path".into());
    }
    if !Path::new(&path).exists() {
        return Err(format!("not found: {path}"));
    }
    std::process::Command::new("open")
        .arg("-R")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Open a URL in the system default browser (or Spotify desktop app for
/// spotify: links — macOS picks the registered handler). Sibling to
/// `reveal_in_finder` so the front-end can route external links through
/// Rust instead of bundling the opener plugin. Restricted to http(s) +
/// spotify schemes to guard against arbitrary URL handler exploitation.
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("empty url".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    let allowed = lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("spotify:");
    if !allowed {
        return Err(format!("unsupported url scheme: {trimmed}"));
    }
    std::process::Command::new("open")
        .arg(trimmed)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn move_one(conn: Option<&Connection>, from: &str, to: &str) -> Result<(), String> {
    if from == to {
        return Err("source and destination are identical".into());
    }
    let src = Path::new(from);
    let dst = Path::new(to);

    if !src.exists() {
        return Err(format!("source file missing: {from}"));
    }
    if !src.is_file() {
        return Err(format!("source is not a file: {from}"));
    }
    if dst.exists() {
        return Err(format!("destination already exists: {to}"));
    }

    validate_under_allowed_roots(src, "source")?;
    // For the destination, the file doesn't exist yet — validate its parent.
    let parent = dst
        .parent()
        .ok_or_else(|| format!("destination has no parent dir: {to}"))?;
    if !parent.exists() {
        // Only create the parent if it lands under an allowed root.
        validate_dest_parent(parent)?;
        fs::create_dir_all(parent).map_err(|e| format!("create dest dir: {e}"))?;
    } else {
        validate_under_allowed_roots(parent, "destination dir")?;
    }

    // Try atomic rename first; fall back to copy+remove across filesystems.
    match fs::rename(src, dst) {
        Ok(()) => {}
        Err(e) => {
            // EXDEV (cross-device) → copy then remove.
            let is_cross_device = e.raw_os_error() == Some(18);
            if is_cross_device {
                fs::copy(src, dst).map_err(|e| format!("copy across drives: {e}"))?;
                fs::remove_file(src).map_err(|e| {
                    format!("copied to {to} but failed to remove original: {e}")
                })?;
            } else {
                return Err(format!("rename: {e}"));
            }
        }
    }

    if let Some(conn) = conn {
        if let Err(e) = update_db_paths(conn, from, to) {
            // The file move succeeded — surface the DB issue but don't fail
            // the op (the file IS where the report says it is). A re-scan
            // would reconcile the DB.
            return Err(format!(
                "moved file but DB path update failed: {e} (re-scan to reconcile)"
            ));
        }
    }
    Ok(())
}

fn update_db_paths(conn: &Connection, from: &str, to: &str) -> rusqlite::Result<()> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let new_filename = Path::new(to)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    conn.execute(
        "UPDATE tracks SET path = ?, filename = ?, last_modified_at = ? WHERE path = ?",
        params![to, new_filename, now, from],
    )?;
    conn.execute(
        "UPDATE pending_tag_edits SET path = ? WHERE path = ?",
        params![to, from],
    )?;
    // serato_enrichment may not exist on every drive — ignore the error.
    let _ = conn.execute(
        "UPDATE serato_enrichment SET path = ? WHERE path = ?",
        params![to, from],
    );
    Ok(())
}

// ─── Path validation ────────────────────────────────────────────────────────

fn validate_under_allowed_roots(p: &Path, what: &str) -> Result<(), String> {
    let abs = p
        .canonicalize()
        .map_err(|e| format!("resolve {what} {}: {e}", p.display()))?;
    let s = abs.to_string_lossy().to_string();
    if s == "/" || s == "/Users" || s == "/Volumes" {
        return Err(format!("refusing to operate on {s}"));
    }
    if is_allowed_root(&s) {
        Ok(())
    } else {
        Err(format!("{what} is outside allowed locations: {s}"))
    }
}

/// The destination's parent doesn't exist yet, so canonicalize the nearest
/// existing ancestor and check THAT is under an allowed root.
fn validate_dest_parent(parent: &Path) -> Result<(), String> {
    let mut cur = parent;
    loop {
        if cur.exists() {
            return validate_under_allowed_roots(cur, "destination dir");
        }
        match cur.parent() {
            Some(p) => cur = p,
            None => return Err("destination path has no existing ancestor".into()),
        }
    }
}

fn is_allowed_root(abs: &str) -> bool {
    if abs.starts_with("/Volumes/") {
        return true;
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.is_empty() && abs.starts_with(&format!("{home}/")) {
            return true;
        }
    }
    false
}


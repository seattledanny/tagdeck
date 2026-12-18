//! `inspect_directory` — surface what TagDeck would find on a drive
//! before any scan runs.
//!
//! The "Add Drive" wizard calls this right after the folder picker:
//!   1. Detects Serato presence (`_Serato_/Library/location.sqlite`)
//!   2. Lists immediate subdirectories the user can opt into as
//!      music folders (skipping hidden, macOS metadata, our own
//!      `_Groovix/`, and Serato's `_Serato_/`)
//!
//! Per-folder audio counts are intentionally NOT computed here — on a
//! drive with 100K+ files that'd add seconds to the wizard. We let
//! the actual scan stream the count via the existing pinball banner.

use std::path::Path;

use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct FolderEntry {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Serialize)]
pub struct DirectoryInspection {
    /// True when `<path>/_Serato_/Library/location.sqlite` exists.
    /// The frontend uses this to badge the wizard with "Serato library
    /// detected — N crates will be imported".
    pub has_serato: bool,
    /// Absolute path of the Serato library SQLite, when present. The
    /// loader on the frontend opens this directly.
    pub serato_path: Option<String>,
    /// Immediate subdirectories of `path`, filtered for the obvious
    /// junk so the wizard's checklist isn't 90% `.fseventsd` /
    /// `__MACOSX` noise.
    pub folders: Vec<FolderEntry>,
}

#[tauri::command]
pub async fn inspect_directory(path: String) -> Result<DirectoryInspection, String> {
    tauri::async_runtime::spawn_blocking(move || run_inspect(&path))
        .await
        .map_err(|e| format!("inspect task panicked: {e}"))?
}

fn run_inspect(path: &str) -> Result<DirectoryInspection, String> {
    let root = Path::new(path);
    if !root.exists() {
        return Err(format!("path does not exist: {path}"));
    }
    if !root.is_dir() {
        return Err(format!("not a directory: {path}"));
    }

    // Serato detection — only the location.sqlite path matters; the
    // _Serato_ directory itself often exists on backup drives without
    // a real library inside.
    let serato_sqlite = root.join("_Serato_").join("Library").join("location.sqlite");
    let has_serato = serato_sqlite.exists();
    let serato_path = if has_serato {
        Some(serato_sqlite.to_string_lossy().into_owned())
    } else {
        None
    };

    // Top-level subdirs. We do NOT recurse — the user picks the
    // folders they want; the scanner handles the deep walk later.
    let mut folders: Vec<FolderEntry> = Vec::new();
    let entries = std::fs::read_dir(root).map_err(|e| format!("read_dir: {e}"))?;
    for entry in entries.flatten() {
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if !file_type.is_dir() {
            continue;
        }
        let name = match entry.file_name().to_str() {
            Some(n) => n.to_string(),
            None => continue,
        };
        if should_skip(&name) {
            continue;
        }
        let p = entry.path().to_string_lossy().into_owned();
        folders.push(FolderEntry { name, path: p });
    }
    // Stable, case-insensitive alphabetical sort so the wizard reads
    // the same way every time the user opens it.
    folders.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
    });

    Ok(DirectoryInspection {
        has_serato,
        serato_path,
        folders,
    })
}

/// Skip directory names that are obviously not music folders.
/// Hidden dirs are gone via the `.` check; Serato + macOS metadata +
/// our own `_Groovix/` are explicit so the wizard never offers them
/// as scan targets.
fn should_skip(name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    matches!(
        name,
        "_Serato_" | "_Groovix" | "__MACOSX" | "System Volume Information"
    )
}

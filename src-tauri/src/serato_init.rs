//! D3 · Blank-drive Serato initialization. Creates the `_Serato_/`
//! scaffolding on a target drive so it's plug-and-play in Serato
//! immediately. Idempotent — re-running on an already-init'd drive
//! reports `already_exists` for the dirs that were there.

use std::fs;
use std::path::PathBuf;

use serde::Serialize;

const SERATO_DIRS: &[&str] = &[
    "_Serato_",
    "_Serato_/Subcrates",
    "_Serato_/History",
    "_Serato_/History/Sessions",
    "_Serato_/Recordings",
    "_Serato_/Backup",
];

const LIBRARY_DIRS: &[&str] = &["Music Library"];

#[derive(Serialize)]
pub struct InitReport {
    pub drive_path: String,
    pub created: Vec<String>,
    pub already_existed: Vec<String>,
    pub errors: Vec<String>,
}

#[tauri::command]
pub async fn init_serato_drive(drive_path: String) -> Result<InitReport, String> {
    let root = PathBuf::from(&drive_path);
    if !root.exists() {
        return Err(format!("drive path not found: {drive_path}"));
    }
    if !root.is_dir() {
        return Err(format!("not a directory: {drive_path}"));
    }
    // Sanity guard — never operate on the root volume / home dir.
    let abs = root
        .canonicalize()
        .map_err(|e| format!("resolve {drive_path}: {e}"))?;
    let abs_str = abs.to_string_lossy();
    if abs_str == "/" || abs_str == "/Users" {
        return Err(
            "refusing to operate on / or /Users — pick a real drive path".into(),
        );
    }

    let mut created = vec![];
    let mut already = vec![];
    let mut errors = vec![];

    for dir in SERATO_DIRS.iter().chain(LIBRARY_DIRS.iter()) {
        let p = root.join(dir);
        if p.exists() {
            already.push(dir.to_string());
        } else {
            match fs::create_dir_all(&p) {
                Ok(_) => created.push(dir.to_string()),
                Err(e) => errors.push(format!("{dir}: {e}")),
            }
        }
    }

    // Drop a marker so future inits know this drive went through us.
    let marker = root.join("_Serato_/.tagdeck-init.json");
    if !marker.exists() {
        let body = format!(
            "{{\"initialized_by\":\"tagdeck\",\"unix\":{},\"version\":1}}\n",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0)
        );
        let _ = fs::write(&marker, body);
    }

    Ok(InitReport {
        drive_path: abs_str.to_string(),
        created,
        already_existed: already,
        errors,
    })
}

//! D1 + D2 · Drive clone + sync via rsync.
//!
//! Both commands shell out to the system `rsync` binary (macOS ships
//! with one, all DJ Macs we care about have it). We stream stdout
//! lines back to the JS side via Tauri events so the UI can show
//! progress.
//!
//! Clone (D1):  rsync -a            source/ dest/       (additive copy)
//! Sync  (D2):  rsync -a --delete   source/ dest/       (mirror, deletes
//!                                                       extras at dest)
//!
//! Safety rails:
//!   - Both source and dest must exist as directories on disk.
//!   - Never operate on `/` or `/Users`.
//!   - Dry-run mode passes `-n` so the user can preview without touching
//!     anything.
//!   - `--itemize-changes` so we get one line per file action; the JS
//!     side can count + render.
//!   - `--exclude=.DS_Store --exclude=._*` so macOS metadata doesn't
//!     pollute drives.

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::io::{BufRead, BufReader};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Clone)]
pub struct DriveOpReport {
    pub mode: String,             // "clone" | "sync"
    pub source: String,
    pub dest: String,
    pub dry_run: bool,
    pub files_changed: u32,
    pub deletes: u32,
    pub elapsed_ms: u64,
    pub exit_code: i32,
    pub stderr_tail: Vec<String>, // last few stderr lines on failure
}

#[derive(Serialize, Clone)]
struct DriveOpProgress {
    line: String,
    files_so_far: u32,
}

fn validate_path(p: &str, what: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(p);
    if !path.exists() {
        return Err(format!("{what} not found: {p}"));
    }
    if !path.is_dir() {
        return Err(format!("{what} is not a directory: {p}"));
    }
    let abs = path.canonicalize().map_err(|e| format!("resolve {p}: {e}"))?;
    let abs_str = abs.to_string_lossy().to_string();
    if abs_str == "/" || abs_str == "/Users" {
        return Err(format!("refusing to operate on {abs_str}"));
    }
    Ok(abs)
}

fn run_rsync(
    app: &AppHandle,
    mode: &str,
    source: PathBuf,
    dest: PathBuf,
    extra_flags: &[&str],
    dry_run: bool,
    event_name: &str,
) -> Result<DriveOpReport, String> {
    let started = std::time::Instant::now();

    // Make sure paths end in `/` so rsync syncs the *contents* of source
    // into dest, not the source dir itself into dest.
    let src_arg = format!("{}/", source.to_string_lossy());
    let dst_arg = format!("{}/", dest.to_string_lossy());

    let mut cmd = Command::new("rsync");
    cmd.arg("-a")
        .arg("--itemize-changes")
        .arg("--exclude=.DS_Store")
        .arg("--exclude=._*")
        .arg("--exclude=.Spotlight-V100")
        .arg("--exclude=.Trashes")
        .arg("--exclude=.fseventsd");
    for f in extra_flags {
        cmd.arg(f);
    }
    if dry_run {
        cmd.arg("-n");
    }
    cmd.arg(&src_arg)
        .arg(&dst_arg)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("spawn rsync: {e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "no rsync stdout".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "no rsync stderr".to_string())?;

    // Read stdout in this thread (we want it sequential w/ event emit)
    // and stderr concurrently on a separate thread (buffered into a
    // tail).
    let app_clone = app.clone();
    let evt_name_owned = event_name.to_string();
    let stdout_thread = std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut files_changed = 0u32;
        let mut deletes = 0u32;
        for line in reader.lines().flatten() {
            // rsync --itemize-changes emits lines like:
            //   >f+++++++++ Music/foo.mp3
            //   *deleting   Music/bar.mp3
            //   cd+++++++++ Music/Subfolder/
            // First char: action (>, <, c, *, .). We only count file
            // operations (not skipped attrs '.').
            if let Some(first) = line.chars().next() {
                if first == '*' {
                    deletes += 1;
                    files_changed += 1;
                } else if first != '.' && first != ' ' && !line.is_empty() {
                    files_changed += 1;
                }
            }
            // Emit every N to avoid IPC flood.
            if files_changed % 25 == 0 || files_changed < 50 {
                let _ = app_clone.emit(
                    &evt_name_owned,
                    DriveOpProgress {
                        line: line.clone(),
                        files_so_far: files_changed,
                    },
                );
            }
        }
        (files_changed, deletes)
    });

    let stderr_thread = std::thread::spawn(move || {
        let reader = BufReader::new(stderr);
        let mut tail: Vec<String> = Vec::with_capacity(20);
        for line in reader.lines().flatten() {
            tail.push(line);
            if tail.len() > 20 {
                tail.remove(0);
            }
        }
        tail
    });

    let status = child
        .wait()
        .map_err(|e| format!("wait rsync: {e}"))?;
    let (files_changed, deletes) = stdout_thread
        .join()
        .map_err(|_| "stdout thread panicked".to_string())?;
    let stderr_tail = stderr_thread
        .join()
        .map_err(|_| "stderr thread panicked".to_string())?;
    let elapsed_ms = started.elapsed().as_millis() as u64;

    let exit_code = status.code().unwrap_or(-1);
    Ok(DriveOpReport {
        mode: mode.to_string(),
        source: source.to_string_lossy().to_string(),
        dest: dest.to_string_lossy().to_string(),
        dry_run,
        files_changed,
        deletes,
        elapsed_ms,
        exit_code,
        stderr_tail,
    })
}

#[tauri::command]
pub async fn clone_drive(
    app: AppHandle,
    source: String,
    dest: String,
    dry_run: Option<bool>,
) -> Result<DriveOpReport, String> {
    let src = validate_path(&source, "source")?;
    let dst = validate_path(&dest, "dest")?;
    if src == dst {
        return Err("source and dest are the same path".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        run_rsync(
            &app,
            "clone",
            src,
            dst,
            // Clone = additive copy. NO --delete; leave anything extra
            // at dest alone (in case the dest drive has its own files).
            &[],
            dry_run.unwrap_or(false),
            "drive-clone-progress",
        )
    })
    .await
    .map_err(|e| format!("join: {e}"))?
}

#[tauri::command]
pub async fn sync_drives(
    app: AppHandle,
    source: String,
    dest: String,
    dry_run: Option<bool>,
) -> Result<DriveOpReport, String> {
    let src = validate_path(&source, "source")?;
    let dst = validate_path(&dest, "dest")?;
    if src == dst {
        return Err("source and dest are the same path".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        run_rsync(
            &app,
            "sync",
            src,
            dst,
            // Sync = mirror. --delete strips files at dest that aren't
            // at source. Risky — only use after a successful dry-run.
            &["--delete"],
            dry_run.unwrap_or(false),
            "drive-sync-progress",
        )
    })
    .await
    .map_err(|e| format!("join: {e}"))?
}

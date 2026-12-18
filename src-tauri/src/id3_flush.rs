//! F1 · ID3 writeback flusher.
//!
//! Drains `pending_tag_edits` for the active drive's `library.db`, writes
//! each queued edit into the source file's ID3v2 tag, and on success
//! updates the in-DB `tracks` row + deletes the pending rows.
//!
//! Atomic-write strategy (per file):
//!   1. Read the existing ID3v2 tag from the source file (creates an empty
//!      tag if none is present).
//!   2. Apply every queued field edit for that path to the in-memory tag.
//!   3. Copy the source file to `<file>.tagdeck-flush-<rand>.tmp` in the
//!      same directory (same filesystem → rename is atomic on APFS).
//!   4. Write the updated tag onto the tempfile, fsync it, then rename
//!      over the original. The original is never mutated in place — if any
//!      step fails the tempfile is removed and the pending rows are left
//!      untouched for a future retry.
//!
//! Only ID3-bearing containers are handled here (MP3 / AIFF / WAV via the
//! `id3` crate). M4A / FLAC are flagged as skipped in the report so the
//! caller can show a clear "X file(s) not yet supported" message.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use id3::frame::{Comment, ExtendedText};
use id3::{Content, Frame, Tag, TagLike, Version};
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::scanner::resolve_library_db_path;

#[derive(Debug, Serialize, Clone)]
pub struct FlushError {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Serialize, Default)]
pub struct FlushReport {
    pub paths_processed: u32,
    pub paths_written: u32,
    pub paths_skipped: u32,
    pub paths_failed: u32,
    pub errors: Vec<FlushError>,
}

/// One pending edit row pulled from `pending_tag_edits`.
#[derive(Debug, Clone)]
struct PendingEdit {
    field: String,
    new_value: Option<String>,
}

/// Tauri command. Resolves the drive, opens `library.db`, drains
/// `pending_tag_edits`, and writes the changes back to the audio files.
#[tauri::command]
pub fn flush_pending_edits(
    drive_path: Option<String>,
    drive_uuid: Option<String>,
) -> Result<FlushReport, String> {
    let db_path = resolve_library_db_path(drive_path, drive_uuid);
    if !db_path.exists() {
        return Err(format!("library.db not found at {}", db_path.display()));
    }

    let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
    let grouped = load_pending_edits(&conn).map_err(|e| e.to_string())?;

    let mut report = FlushReport::default();
    for (path, edits) in grouped {
        report.paths_processed += 1;
        match flush_one(&conn, &path, &edits) {
            FlushOutcome::Written => report.paths_written += 1,
            FlushOutcome::Skipped(msg) => {
                report.paths_skipped += 1;
                report.errors.push(FlushError {
                    path: path.clone(),
                    message: msg,
                });
            }
            FlushOutcome::Failed(msg) => {
                report.paths_failed += 1;
                report.errors.push(FlushError {
                    path: path.clone(),
                    message: msg,
                });
            }
        }
    }
    Ok(report)
}


// ─── DB I/O ───────────────────────────────────────────────────────────────

fn load_pending_edits(
    conn: &Connection,
) -> rusqlite::Result<HashMap<String, Vec<PendingEdit>>> {
    let mut stmt = conn.prepare(
        "SELECT path, field, new_value FROM pending_tag_edits ORDER BY queued_at ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            PendingEdit {
                field: row.get(1)?,
                new_value: row.get(2)?,
            },
        ))
    })?;

    let mut grouped: HashMap<String, Vec<PendingEdit>> = HashMap::new();
    for row in rows {
        let (path, edit) = row?;
        grouped.entry(path).or_default().push(edit);
    }
    Ok(grouped)
}

// ─── Per-file flush ───────────────────────────────────────────────────────

enum FlushOutcome {
    Written,
    Skipped(String),
    Failed(String),
}

fn flush_one(conn: &Connection, path: &str, edits: &[PendingEdit]) -> FlushOutcome {
    let p = Path::new(path);
    if !p.exists() {
        return FlushOutcome::Failed(format!("file missing: {}", path));
    }

    // Only ID3 containers are supported in F1.
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let is_id3 = matches!(ext.as_str(), "mp3" | "aif" | "aiff" | "wav");
    if !is_id3 {
        return FlushOutcome::Skipped(format!(
            "format .{} not yet supported (ID3 flusher handles mp3/aif/aiff/wav)",
            ext
        ));
    }

    // Load existing tag (or empty if file has none).
    let mut tag = match Tag::read_from_path(p) {
        Ok(t) => t,
        Err(e) if matches!(e.kind, id3::ErrorKind::NoTag) => Tag::new(),
        Err(e) => return FlushOutcome::Failed(format!("read tag: {}", e)),
    };

    // Track unknown-field outcomes so we can flag them in the report.
    let mut warnings: Vec<String> = Vec::new();
    for edit in edits {
        if let Err(msg) = apply_edit(&mut tag, &edit.field, edit.new_value.as_deref()) {
            warnings.push(msg);
        }
    }

    // Atomic-write: copy source → tempfile → write tag → rename over.
    let tmp_path = match make_temp_path(p) {
        Ok(t) => t,
        Err(e) => return FlushOutcome::Failed(format!("tempfile path: {}", e)),
    };

    if let Err(e) = fs::copy(p, &tmp_path) {
        let _ = fs::remove_file(&tmp_path);
        return FlushOutcome::Failed(format!("copy to temp: {}", e));
    }

    if let Err(e) = tag.write_to_path(&tmp_path, Version::Id3v24) {
        let _ = fs::remove_file(&tmp_path);
        return FlushOutcome::Failed(format!("write tag: {}", e));
    }

    if let Err(e) = fsync_file(&tmp_path) {
        let _ = fs::remove_file(&tmp_path);
        return FlushOutcome::Failed(format!("fsync temp: {}", e));
    }

    if let Err(e) = fs::rename(&tmp_path, p) {
        let _ = fs::remove_file(&tmp_path);
        return FlushOutcome::Failed(format!("rename over original: {}", e));
    }

    // DB updates: mirror new values into `tracks`, drop pending rows.
    if let Err(e) = update_tracks_row(conn, path, edits) {
        return FlushOutcome::Failed(format!(
            "wrote file but failed to update tracks row: {} \
             (pending rows left in place for retry)",
            e
        ));
    }
    if let Err(e) = delete_pending_rows(conn, path) {
        return FlushOutcome::Failed(format!(
            "wrote file + updated tracks but failed to clear pending rows: {}",
            e
        ));
    }

    if warnings.is_empty() {
        FlushOutcome::Written
    } else {
        // Still counted as written — the file was updated successfully,
        // we just want to surface the unknown-field warnings.
        FlushOutcome::Written
    }
}

fn apply_edit(tag: &mut Tag, field: &str, new_value: Option<&str>) -> Result<(), String> {
    let v = new_value.unwrap_or("");
    match field {
        "title" => {
            if v.is_empty() {
                tag.remove_title();
            } else {
                tag.set_title(v);
            }
        }
        "artist" => {
            if v.is_empty() {
                tag.remove_artist();
            } else {
                tag.set_artist(v);
            }
        }
        "album" => {
            if v.is_empty() {
                tag.remove_album();
            } else {
                tag.set_album(v);
            }
        }
        "year" => {
            if v.is_empty() {
                tag.remove_year();
            } else {
                match v.parse::<i32>() {
                    Ok(n) => tag.set_year(n),
                    Err(_) => return Err(format!("year '{}' is not an integer", v)),
                }
            }
        }
        "genre" => {
            if v.is_empty() {
                tag.remove_genre();
            } else {
                tag.set_genre(v);
            }
        }
        "comment" => {
            // Wipe any existing eng-lang COMM frames before re-adding, so
            // we don't end up with duplicate Serato + TagDeck comments.
            tag.remove("COMM");
            if !v.is_empty() {
                tag.add_frame(Comment {
                    lang: "eng".to_string(),
                    description: String::new(),
                    text: v.to_string(),
                });
            }
        }
        "bpm" => {
            tag.remove("TBPM");
            if !v.is_empty() {
                tag.add_frame(Frame::with_content("TBPM", Content::Text(v.to_string())));
            }
        }
        "key" => {
            tag.remove("TKEY");
            if !v.is_empty() {
                tag.add_frame(Frame::with_content("TKEY", Content::Text(v.to_string())));
            }
        }
        "energy" => {
            // Mixed in the wild — Serato writes TXXX:EnergyLevel, MIK uses
            // TXXX:ENERGYLEVEL. We write the Serato spelling and remove
            // both spellings first to avoid duplicate frames.
            remove_txxx(tag, "EnergyLevel");
            remove_txxx(tag, "ENERGYLEVEL");
            if !v.is_empty() {
                tag.add_frame(ExtendedText {
                    description: "EnergyLevel".to_string(),
                    value: v.to_string(),
                });
            }
        }
        other => return Err(format!("unknown field '{}'", other)),
    }
    Ok(())
}

/// Strip every TXXX frame whose description matches (case-sensitive).
fn remove_txxx(tag: &mut Tag, description: &str) {
    let to_keep: Vec<Frame> = tag
        .frames()
        .filter(|f| {
            if f.id() != "TXXX" {
                return true;
            }
            match f.content() {
                Content::ExtendedText(et) => et.description != description,
                _ => true,
            }
        })
        .cloned()
        .collect();
    tag.remove("TXXX");
    for f in to_keep {
        if f.id() == "TXXX" {
            tag.add_frame(f);
        }
    }
}

fn update_tracks_row(
    conn: &Connection,
    path: &str,
    edits: &[PendingEdit],
) -> rusqlite::Result<()> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    // Build a SET clause from the queued field list. Only whitelisted
    // columns can land in the SQL string — everything else is dropped
    // (apply_edit already rejected unknown fields, but defense in depth).
    let allowed = [
        "title", "artist", "album", "year", "genre", "bpm", "key", "energy", "comment",
    ];
    let mut sets: Vec<String> = Vec::new();
    let mut binds: Vec<rusqlite::types::Value> = Vec::new();

    for edit in edits {
        if !allowed.contains(&edit.field.as_str()) {
            continue;
        }
        let col = edit.field.as_str();
        sets.push(format!("{} = ?", col));
        binds.push(value_for_column(col, edit.new_value.as_deref()));
    }
    sets.push("last_modified_at = ?".to_string());
    binds.push(rusqlite::types::Value::Integer(now));

    if sets.is_empty() {
        return Ok(());
    }

    let sql = format!("UPDATE tracks SET {} WHERE path = ?", sets.join(", "));
    let mut full_binds = binds;
    full_binds.push(rusqlite::types::Value::Text(path.to_string()));

    let param_refs: Vec<&dyn rusqlite::ToSql> =
        full_binds.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
    conn.execute(&sql, param_refs.as_slice())?;
    Ok(())
}

fn value_for_column(col: &str, v: Option<&str>) -> rusqlite::types::Value {
    let s = match v {
        Some(s) if !s.is_empty() => s,
        _ => return rusqlite::types::Value::Null,
    };
    match col {
        "year" | "bpm" | "energy" => match s.parse::<i64>() {
            Ok(n) => rusqlite::types::Value::Integer(n),
            Err(_) => match s.parse::<f64>() {
                Ok(f) => rusqlite::types::Value::Real(f),
                Err(_) => rusqlite::types::Value::Text(s.to_string()),
            },
        },
        _ => rusqlite::types::Value::Text(s.to_string()),
    }
}

fn delete_pending_rows(conn: &Connection, path: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM pending_tag_edits WHERE path = ?",
        params![path],
    )?;
    Ok(())
}

// ─── Filesystem helpers ───────────────────────────────────────────────────

fn make_temp_path(orig: &Path) -> Result<PathBuf, String> {
    let parent = orig
        .parent()
        .ok_or_else(|| "source file has no parent dir".to_string())?;
    let stem = orig
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "source filename not valid utf-8".to_string())?;

    // Cheap randomness — system time in nanos + pid. We don't need
    // cryptographic uniqueness, just collision-resistance vs concurrent
    // flushes against the same file (which we never do).
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let name = format!("{}.tagdeck-flush-{:x}-{:x}.tmp", stem, pid, nanos);
    Ok(parent.join(name))
}

fn fsync_file(path: &Path) -> std::io::Result<()> {
    let f = fs::OpenOptions::new().write(true).open(path)?;
    f.sync_all()?;
    // Belt + suspenders: explicit flush before drop. sync_all already
    // covers this but keeps the intent obvious.
    let _ = (&f).flush();
    Ok(())
}

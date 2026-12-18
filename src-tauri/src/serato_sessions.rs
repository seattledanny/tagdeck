//! Live Serato `History/Sessions/*.session` reader.
//!
//! Each session file is the binary record of one Serato performance:
//! every track that played, on which deck, when it started, when it
//! ended. The format is a stream of typed chunks:
//!
//!   <4-ASCII id> <u32 BE length> <payload>
//!
//! Top-level chunks we care about:
//!   `vrsn` — Serato version string (UTF-16BE); skipped.
//!   `oent` — "one entry" — one played track. Payload contains an
//!            `adat` sub-chunk with TLV-encoded fields.
//!
//! Inside `adat`, each field is `<u32 BE field_id> <u32 BE len>
//! <payload>`. Known field IDs (the ones we use):
//!
//!   2  → file path                (UTF-16BE)
//!   6  → title                    (UTF-16BE)
//!   7  → artist                   (UTF-16BE)
//!   8  → album                    (UTF-16BE)
//!   9  → genre                    (UTF-16BE)
//!   11 → bpm                      (UTF-16BE string)
//!   15 → start-time (epoch seconds, u32 BE)
//!   16 → end-time   (epoch seconds, u32 BE)
//!   17 → played-duration (seconds, u32 BE)
//!
//! On import we match each entry to an existing tracks row via
//! `(norm_artist, norm_title)` and store everything in the same
//! `plays` table the CSV importer uses.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use chrono::{DateTime, Local};
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::AppHandle;

#[derive(Debug, Serialize, Default, Clone)]
pub struct SessionsImportReport {
    pub session_files_seen: u32,
    pub session_files_imported: u32,
    pub entries_seen: u32,
    pub entries_imported: u32,
    pub entries_matched: u32,
    pub errors: Vec<String>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Default, Clone)]
struct SessionEntry {
    path: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    genre: Option<String>,
    bpm: Option<String>,
    started_at_unix: Option<i64>,
    play_seconds: Option<i64>,
}

/// Tauri command — walk `<drive>/_Serato_/History/Sessions/*.session`
/// and stuff every entry into the active drive's `plays` table.
///
/// `drive_uuid` resolution follows the same arg → active-drive.json
/// → fallback chain as `scan_drive`. `drive_root` is the absolute
/// path to the volume that holds `_Serato_/` (the wizard passes the
/// path the user picked).
#[tauri::command]
pub async fn import_serato_sessions(
    app: AppHandle,
    drive_path: Option<String>,
    drive_uuid: Option<String>,
    drive_root: String,
) -> Result<SessionsImportReport, String> {
    let _ = app; // (no progress events for now — sessions are fast)
    tauri::async_runtime::spawn_blocking(move || {
        run_import(drive_path, drive_uuid, &drive_root)
    })
    .await
    .map_err(|e| format!("sessions import task panicked: {e}"))?
}

fn run_import(
    drive_path: Option<String>,
    drive_uuid: Option<String>,
    drive_root: &str,
) -> Result<SessionsImportReport, String> {
    let started = Instant::now();
    let mut report = SessionsImportReport::default();

    let sessions_dir = Path::new(drive_root).join("_Serato_").join("History").join("Sessions");
    if !sessions_dir.is_dir() {
        // Soft no-op — drives often have a `_Serato_/` folder without
        // History/Sessions (backup drives, drives where Serato has
        // never played live). Return an empty report so the wizard
        // surfaces "no sessions to import" rather than a red error.
        report.elapsed_ms = started.elapsed().as_millis() as u64;
        return Ok(report);
    }

    let db_path =
        crate::scanner::resolve_library_db_path(drive_path, drive_uuid);
    if !db_path.exists() {
        return Err(format!(
            "library.db not found at {} — run the Add Drive wizard first",
            db_path.display()
        ));
    }
    let mut conn = Connection::open(&db_path).map_err(|e| format!("open db: {e}"))?;
    // Reuse the CSV importer's schema — same `plays` shape.
    crate::history_import::ensure_plays_table_external(&conn)?;

    // Collect session files first so we can sort them deterministically
    // — most filenames are numeric so a natural sort matches Serato's
    // chronological order.
    let mut files: Vec<PathBuf> = fs::read_dir(&sessions_dir)
        .map_err(|e| format!("read_dir Sessions: {e}"))?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("session"))
        .collect();
    files.sort_by(|a, b| natural_cmp(&filename_stem(a), &filename_stem(b)));

    let imported_at = chrono::Utc::now().timestamp();
    let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;

    for file in &files {
        report.session_files_seen += 1;
        let session_part: i64 = filename_stem(file).parse().unwrap_or(0);
        let bytes = match fs::read(file) {
            Ok(b) => b,
            Err(e) => {
                report
                    .errors
                    .push(format!("read {}: {e}", file.display()));
                continue;
            }
        };
        let entries = parse_session(&bytes);
        if entries.is_empty() {
            continue;
        }

        for (idx, entry) in entries.iter().enumerate() {
            report.entries_seen += 1;
            let track_order = idx as i64 + 1;
            let title = entry.title.clone().unwrap_or_default();
            let artist = entry.artist.clone().unwrap_or_default();
            if title.is_empty() && artist.is_empty() {
                continue; // skip empty entries
            }
            let norm_artist = norm_text(&artist);
            let norm_title = norm_text(&title);

            // Date is derived from the entry's own start_time. Sessions
            // can span midnight, so per-entry is more accurate than a
            // single per-file date.
            let played_at_unix = entry.started_at_unix;
            let (gig_date, start_time_text) = match played_at_unix {
                Some(ts) => {
                    let dt = DateTime::<Local>::from(
                        std::time::UNIX_EPOCH + std::time::Duration::from_secs(ts as u64),
                    );
                    (
                        dt.format("%Y-%m-%d").to_string(),
                        Some(dt.format("%H:%M:%S").to_string()),
                    )
                }
                None => {
                    // No timestamp — use the file's mtime as a coarse
                    // fallback so we still get a gig_date for grouping.
                    let mtime = fs::metadata(file)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(imported_at);
                    let dt = DateTime::<Local>::from(
                        std::time::UNIX_EPOCH + std::time::Duration::from_secs(mtime as u64),
                    );
                    (dt.format("%Y-%m-%d").to_string(), None)
                }
            };

            let matched_path = lookup_track_path(&tx, &norm_artist, &norm_title)
                .unwrap_or(None);
            if matched_path.is_some() {
                report.entries_matched += 1;
            }

            let bpm = entry
                .bpm
                .as_deref()
                .and_then(|s| s.trim().parse::<f64>().ok())
                .map(|b| b.round() as i64);

            let result = tx.execute(
                "INSERT OR REPLACE INTO plays (
                    gig_date, session_part, track_order, start_time_text,
                    played_at_unix, artist, title, title_clean, bpm,
                    play_seconds, release_year, role_tag, edit_pack,
                    norm_artist, norm_title, matched_path, imported_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                params![
                    gig_date,
                    session_part,
                    track_order,
                    start_time_text,
                    played_at_unix,
                    if artist.is_empty() { None } else { Some(&artist) },
                    if title.is_empty() { None } else { Some(&title) },
                    None::<&str>,
                    bpm,
                    entry.play_seconds,
                    None::<i64>,
                    None::<&str>,
                    None::<&str>,
                    norm_artist,
                    norm_title,
                    matched_path,
                    imported_at,
                ],
            );
            match result {
                Ok(_) => report.entries_imported += 1,
                Err(e) => {
                    report.errors.push(format!(
                        "insert plays (session {session_part} #{track_order}): {e}"
                    ));
                }
            }
        }
        report.session_files_imported += 1;
    }

    tx.commit().map_err(|e| format!("commit tx: {e}"))?;
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

// ─── Binary parser ─────────────────────────────────────────────────────────

/// Read a top-level chunk: 4-ASCII id + u32 BE length + payload.
fn read_chunk<'a>(bytes: &'a [u8], cursor: &mut usize) -> Option<(String, &'a [u8])> {
    if *cursor + 8 > bytes.len() {
        return None;
    }
    let id = std::str::from_utf8(&bytes[*cursor..*cursor + 4]).ok()?.to_string();
    let len = u32::from_be_bytes([
        bytes[*cursor + 4],
        bytes[*cursor + 5],
        bytes[*cursor + 6],
        bytes[*cursor + 7],
    ]) as usize;
    *cursor += 8;
    let end = (*cursor).saturating_add(len);
    if end > bytes.len() {
        return None;
    }
    let payload = &bytes[*cursor..end];
    *cursor = end;
    Some((id, payload))
}

fn parse_session(bytes: &[u8]) -> Vec<SessionEntry> {
    let mut entries = Vec::new();
    let mut cursor = 0;
    while let Some((id, payload)) = read_chunk(bytes, &mut cursor) {
        if id == "oent" {
            if let Some(entry) = parse_oent(payload) {
                entries.push(entry);
            }
        }
    }
    entries
}

fn parse_oent(payload: &[u8]) -> Option<SessionEntry> {
    let mut cursor = 0;
    let mut adat: Option<&[u8]> = None;
    while let Some((id, sub)) = read_chunk(payload, &mut cursor) {
        if id == "adat" {
            adat = Some(sub);
            break;
        }
    }
    adat.map(parse_adat_fields)
}

fn parse_adat_fields(payload: &[u8]) -> SessionEntry {
    let mut entry = SessionEntry::default();
    let mut cursor = 0;
    while cursor + 8 <= payload.len() {
        let field_id = u32::from_be_bytes([
            payload[cursor],
            payload[cursor + 1],
            payload[cursor + 2],
            payload[cursor + 3],
        ]);
        let len = u32::from_be_bytes([
            payload[cursor + 4],
            payload[cursor + 5],
            payload[cursor + 6],
            payload[cursor + 7],
        ]) as usize;
        cursor += 8;
        let end = cursor.saturating_add(len);
        if end > payload.len() {
            break;
        }
        let data = &payload[cursor..end];
        match field_id {
            2 => entry.path = Some(decode_utf16be(data)),
            6 => entry.title = Some(decode_utf16be(data)),
            7 => entry.artist = Some(decode_utf16be(data)),
            8 => entry.album = Some(decode_utf16be(data)),
            9 => entry.genre = Some(decode_utf16be(data)),
            11 => entry.bpm = Some(decode_utf16be(data)),
            15 => entry.started_at_unix = read_u32_be(data).map(|n| n as i64),
            17 => entry.play_seconds = read_u32_be(data).map(|n| n as i64),
            _ => {}
        }
        cursor = end;
    }
    entry
}

fn read_u32_be(data: &[u8]) -> Option<u32> {
    if data.len() >= 4 {
        Some(u32::from_be_bytes([data[0], data[1], data[2], data[3]]))
    } else {
        None
    }
}

fn decode_utf16be(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i + 2 <= bytes.len() {
        let u = u16::from_be_bytes([bytes[i], bytes[i + 1]]);
        if u == 0 {
            i += 2;
            continue;
        }
        if let Some(c) = char::from_u32(u as u32) {
            out.push(c);
        }
        i += 2;
    }
    out.trim().to_string()
}

// ─── Helpers ───────────────────────────────────────────────────────────────

fn filename_stem(p: &Path) -> String {
    p.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}

/// Natural compare for filenames like "1", "2", "10" — sorts numeric
/// prefixes by value, not lexicographically.
fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let an: Option<u64> = a.parse().ok();
    let bn: Option<u64> = b.parse().ok();
    match (an, bn) {
        (Some(x), Some(y)) => x.cmp(&y),
        _ => a.cmp(b),
    }
}

fn norm_text(s: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let nfkd: String = s.nfkd().collect();
    let mut out = String::with_capacity(nfkd.len());
    let mut prev_space = true;
    for ch in nfkd.chars() {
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

fn lookup_track_path(
    conn: &Connection,
    norm_artist: &str,
    norm_title: &str,
) -> rusqlite::Result<Option<String>> {
    if norm_artist.is_empty() && norm_title.is_empty() {
        return Ok(None);
    }
    let mut stmt = conn.prepare(
        "SELECT path FROM tracks
           WHERE norm_artist = ?1 AND norm_title = ?2
           LIMIT 1",
    )?;
    let mut rows = stmt.query(params![norm_artist, norm_title])?;
    if let Some(row) = rows.next()? {
        let p: String = row.get(0)?;
        return Ok(Some(p));
    }
    Ok(None)
}

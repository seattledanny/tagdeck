//! Parse Serato DJ Pro's `History Export/*.txt` files into the
//! per-drive `plays` table.
//!
//! Replaces the pre-generated `history.csv` workflow — new users with
//! no derived CSV but a populated `_Serato_/History Export/` folder
//! get the same play data automatically during the wizard.
//!
//! Faithful port of `parse_history.py` in the vault. Behaviors:
//!
//! - Filenames look like `M-D-YY.txt` (single session) or `M-D-YY 2.txt`
//!   (continued session). Anything else is skipped.
//! - The header line carries six columns whose char-positions are
//!   located by fuzzy substring search: name, bpm, artist, playtime,
//!   start time, year. Subsequent rows are sliced at those positions
//!   (fixed-width — Serato right-pads each column to a fixed
//!   character width).
//! - Empty lines and pure-dash separator lines are skipped.
//! - A row is dropped when both title and artist are blank.
//! - Roles are pulled from a leading `(...)` prefix on the title:
//!   `(first dance) Beyond` → role="first dance", title_clean="Beyond".
//! - Edit packs are pulled from ANY `(... Edit|Remix|Mix|ReDrum|Acapella|Phase|Mashup ...)`
//!   group anywhere in the title.
//! - Playtime parses both `H:MM:SS` and `M:SS`.
//! - Release year keeps only the first 4-digit run.
//!
//! Same `plays` schema as the CSV importer in `history_import.rs` so
//! Analytics / Reputation see one consistent table.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use chrono::Utc;
use regex::Regex;
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::history_import::normalize_for_match;
use crate::scanner::resolve_library_db_path;

const MAX_ERRORS: usize = 50;

#[derive(Debug, Serialize)]
pub struct ExportImportReport {
    pub files_seen: u32,
    pub files_imported: u32,
    pub rows_seen: u32,
    pub rows_imported: u32,
    pub rows_skipped: u32,
    pub rows_matched: u32,
    pub errors: Vec<String>,
    pub elapsed_ms: u64,
}

#[tauri::command]
pub async fn import_serato_history_export(
    source_dir: String,
    drive_path: Option<String>,
    drive_uuid: Option<String>,
) -> Result<ExportImportReport, String> {
    tauri::async_runtime::spawn_blocking(move || run_import(&source_dir, drive_path, drive_uuid))
        .await
        .map_err(|e| format!("export-import task panicked: {e}"))?
}

/// Probe the standard locations for a Serato History Export folder.
/// Returns the first directory found, ordered by likelihood:
///   1. `<drive_root>/_Serato_/History Export`
///   2. `~/Music/_Serato_/History Export` (Serato DJ Pro default)
#[tauri::command]
pub async fn discover_serato_history_export(
    drive_root: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(root) = drive_root {
            let p = PathBuf::from(&root).join("_Serato_").join("History Export");
            if p.is_dir() {
                return Some(p.to_string_lossy().into_owned());
            }
        }
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        let p = home
            .join("Music")
            .join("_Serato_")
            .join("History Export");
        if p.is_dir() {
            Some(p.to_string_lossy().into_owned())
        } else {
            None
        }
    })
    .await
    .map_err(|e| format!("discover task panicked: {e}"))
}

#[derive(Debug)]
struct ParsedRow {
    gig_date: String,
    session_part: i64,
    track_order: i64,
    start_time_text: Option<String>,
    artist: String,
    title: String,
    title_clean: Option<String>,
    bpm: Option<i64>,
    play_seconds: Option<i64>,
    release_year: Option<i64>,
    role_tag: Option<String>,
    edit_pack: Option<String>,
}

fn run_import(
    source_dir: &str,
    drive_path: Option<String>,
    drive_uuid: Option<String>,
) -> Result<ExportImportReport, String> {
    let started = Instant::now();
    let db_path = resolve_library_db_path(drive_path, drive_uuid);
    if !db_path.exists() {
        return Err(format!("library.db not found at {}", db_path.display()));
    }
    let src = Path::new(source_dir);
    if !src.is_dir() {
        return Err(format!("source dir is not a directory: {source_dir}"));
    }

    // Find every *.txt file in the directory, sorted by name so the
    // session_part disambiguator stays deterministic across runs.
    let mut files: Vec<PathBuf> = fs::read_dir(src)
        .map_err(|e| format!("read source dir: {e}"))?
        .filter_map(|r| r.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("txt"))
        .collect();
    files.sort();

    let mut conn =
        Connection::open(&db_path).map_err(|e| format!("open library.db: {e}"))?;
    crate::history_import::ensure_plays_table_external(&conn).map_err(|e| e.to_string())?;

    let imported_at = Utc::now().timestamp();
    let mut report = ExportImportReport {
        files_seen: files.len() as u32,
        files_imported: 0,
        rows_seen: 0,
        rows_imported: 0,
        rows_skipped: 0,
        rows_matched: 0,
        errors: Vec::new(),
        elapsed_ms: 0,
    };

    let tx = conn
        .transaction()
        .map_err(|e| format!("begin transaction: {e}"))?;

    let mut insert = tx
        .prepare(
            "INSERT OR REPLACE INTO plays (
                gig_date, session_part, track_order, start_time_text,
                played_at_unix, artist, title, title_clean, bpm,
                play_seconds, release_year, role_tag, edit_pack,
                norm_artist, norm_title, matched_path, imported_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .map_err(|e| format!("prepare insert: {e}"))?;

    for f in &files {
        let rows = match parse_file(f) {
            Ok(rs) => rs,
            Err(e) => {
                push_err(&mut report.errors, format!("{}: {e}", f.display()));
                continue;
            }
        };
        if rows.is_empty() {
            continue;
        }
        report.files_imported += 1;

        for row in rows {
            report.rows_seen += 1;
            let norm_artist = normalize_for_match(&row.artist);
            let norm_title = normalize_for_match(&row.title);
            let matched_path = crate::history_import::lookup_track_path(
                &tx,
                &norm_artist,
                &norm_title,
            )
            .unwrap_or(None);
            if matched_path.is_some() {
                report.rows_matched += 1;
            }

            match insert.execute(params![
                row.gig_date,
                row.session_part,
                row.track_order,
                row.start_time_text,
                Option::<i64>::None, // played_at_unix — exports lack a date+time fusion
                row.artist,
                row.title,
                row.title_clean,
                row.bpm,
                row.play_seconds,
                row.release_year,
                row.role_tag,
                row.edit_pack,
                norm_artist,
                norm_title,
                matched_path,
                imported_at,
            ]) {
                Ok(_) => report.rows_imported += 1,
                Err(e) => {
                    report.rows_skipped += 1;
                    push_err(
                        &mut report.errors,
                        format!("insert {}/{}: {e}", row.gig_date, row.track_order),
                    );
                }
            }
        }
    }

    drop(insert);
    tx.commit().map_err(|e| format!("commit: {e}"))?;

    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

fn push_err(errs: &mut Vec<String>, msg: String) {
    if errs.len() < MAX_ERRORS {
        errs.push(msg);
    }
}

/// Filename → (gig_date as YYYY-MM-DD, session_part). Returns None
/// for any filename that doesn't match the `M-D-YY[ N].txt` pattern.
fn parse_filename(name: &str) -> Option<(String, i64)> {
    let re = Regex::new(r"^(\d{1,2})-(\d{1,2})-(\d{2})(?:\s+(\d+))?\.txt$").ok()?;
    let caps = re.captures(name)?;
    let mo: u32 = caps.get(1)?.as_str().parse().ok()?;
    let da: u32 = caps.get(2)?.as_str().parse().ok()?;
    let yr: i32 = caps.get(3)?.as_str().parse().ok()?;
    let part: i64 = caps
        .get(4)
        .and_then(|m| m.as_str().parse().ok())
        .unwrap_or(1);
    let year = 2000 + yr;
    let date = chrono::NaiveDate::from_ymd_opt(year, mo, da)?;
    Some((date.format("%Y-%m-%d").to_string(), part))
}

fn parse_file(path: &Path) -> Result<Vec<ParsedRow>, String> {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "unreadable filename".to_string())?;
    let (gig_date, session_part) = match parse_filename(name) {
        Some(t) => t,
        None => return Ok(Vec::new()),
    };

    // Serato exports tend to be UTF-8 BOM-prefixed; strip it.
    let bytes = fs::read(path).map_err(|e| format!("read: {e}"))?;
    let text = strip_utf8_bom(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() < 5 {
        return Ok(Vec::new());
    }

    let header = lines[0];
    let bounds = match find_columns(header) {
        Some(b) => b,
        None => return Ok(Vec::new()),
    };

    let role_re = Regex::new(r"^\(([^)]+)\)\s*").map_err(|e| e.to_string())?;
    let edit_re = Regex::new(
        r"(?i)\(([^()]*(?:Edit|Remix|Mix|ReDrum|Redrum|Acapella|Phase|Mashup)[^()]*)\)",
    )
    .map_err(|e| e.to_string())?;
    let bracket_re = Regex::new(r"\s*\[[^\]]+\]\s*").map_err(|e| e.to_string())?;
    let paren_re = Regex::new(r"\s*\([^)]*\)\s*").map_err(|e| e.to_string())?;
    let ws_re = Regex::new(r"\s+").map_err(|e| e.to_string())?;

    let mut rows = Vec::new();
    let mut track_idx: i64 = 0;
    for line in lines.iter().skip(4) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Pure-dash separator lines.
        if trimmed.chars().all(|c| c == '-') {
            continue;
        }

        let title_raw = slice_field(line, &bounds, "name").to_string();
        let artist = slice_field(line, &bounds, "artist").to_string();
        if title_raw.is_empty() && artist.is_empty() {
            continue;
        }

        let (title_clean, role_tag, edit_pack) = extract_role_and_edit(
            &title_raw,
            &role_re,
            &edit_re,
            &bracket_re,
            &paren_re,
            &ws_re,
        );

        track_idx += 1;
        rows.push(ParsedRow {
            gig_date: gig_date.clone(),
            session_part,
            track_order: track_idx,
            start_time_text: empty_to_none(slice_field(line, &bounds, "start time").trim()),
            artist,
            title: title_raw,
            title_clean: empty_to_none(&title_clean),
            bpm: parse_int(slice_field(line, &bounds, "bpm")),
            play_seconds: parse_playtime(slice_field(line, &bounds, "playtime")),
            release_year: parse_year(slice_field(line, &bounds, "year")),
            role_tag: empty_to_none(&role_tag),
            edit_pack: empty_to_none(&edit_pack),
        });
    }

    Ok(rows)
}

fn strip_utf8_bom(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(&bytes[3..]).into_owned()
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// (column name, start char index, end char index) for fixed-width
/// slicing. End is the next column's start (or end of header line).
fn find_columns(header: &str) -> Option<Vec<(String, usize, usize)>> {
    let cols = ["name", "bpm", "artist", "playtime", "start time", "year"];
    let mut positions = Vec::new();
    for col in &cols {
        let idx = header.find(col)?;
        positions.push((col.to_string(), idx));
    }
    let mut bounds = Vec::new();
    for i in 0..positions.len() {
        let start = positions[i].1;
        let end = if i + 1 < positions.len() {
            positions[i + 1].1
        } else {
            header.len()
        };
        bounds.push((positions[i].0.clone(), start, end));
    }
    Some(bounds)
}

fn slice_field<'a>(line: &'a str, bounds: &[(String, usize, usize)], col: &str) -> &'a str {
    for (name, start, end) in bounds {
        if name == col {
            if *start >= line.len() {
                return "";
            }
            let real_end = (*end).min(line.len());
            return line[*start..real_end].trim();
        }
    }
    ""
}

fn empty_to_none(s: &str) -> Option<String> {
    let t = s.trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

fn parse_int(s: &str) -> Option<i64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    t.parse().ok()
}

fn parse_playtime(s: &str) -> Option<i64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    let parts: Vec<&str> = t.split(':').collect();
    match parts.len() {
        3 => {
            let h: i64 = parts[0].parse().ok()?;
            let m: i64 = parts[1].parse().ok()?;
            let s: i64 = parts[2].parse().ok()?;
            Some(h * 3600 + m * 60 + s)
        }
        2 => {
            let m: i64 = parts[0].parse().ok()?;
            let s: i64 = parts[1].parse().ok()?;
            Some(m * 60 + s)
        }
        _ => None,
    }
}

fn parse_year(s: &str) -> Option<i64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    let re = Regex::new(r"^(\d{4})").ok()?;
    let caps = re.captures(t)?;
    caps.get(1)?.as_str().parse().ok()
}

fn extract_role_and_edit(
    title: &str,
    role_re: &Regex,
    edit_re: &Regex,
    bracket_re: &Regex,
    paren_re: &Regex,
    ws_re: &Regex,
) -> (String, String, String) {
    let mut role = String::new();
    let mut edit_pack = String::new();
    let mut title_clean = title.to_string();
    if let Some(caps) = role_re.captures(title) {
        role = caps[1].trim().to_string();
        title_clean = role_re.replace(title, "").trim().to_string();
    }
    if let Some(caps) = edit_re.captures(&title_clean) {
        edit_pack = caps[1].trim().to_string();
    }
    title_clean = bracket_re.replace_all(&title_clean, " ").into_owned();
    title_clean = paren_re.replace_all(&title_clean, " ").into_owned();
    title_clean = ws_re.replace_all(&title_clean, " ").trim().to_string();
    (title_clean, role, edit_pack)
}

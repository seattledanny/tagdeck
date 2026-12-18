//! F4 · Serato history CSV importer.
//!
//! Reads the 5-year Serato gig-history CSV (one row per played track,
//! 9K rows on the dev machine) into the per-drive `library.db` so the
//! Analytics view can surface play counts, transition pairs, forgotten
//! weapons, etc.
//!
//! ## Lifecycle
//! 1. Resolve the active drive UUID (caller can override; otherwise
//!    read `~/Library/Application Support/Groovix/TagDeck/active-drive.json`,
//!    then fall back to the dev-machine UUID).
//! 2. Open `library.db` at the drive root.
//! 3. `CREATE TABLE IF NOT EXISTS plays` + indexes — idempotent.
//! 4. Stream the CSV with the `csv` crate, parse each row, normalize
//!    artist/title, best-effort parse the wall-clock start time, look
//!    up the track in `tracks` by (norm_artist, norm_title) to grab
//!    `matched_path`.
//! 5. `INSERT OR REPLACE` each row inside a single transaction —
//!    `UNIQUE(gig_date, session_part, track_order)` makes re-imports
//!    idempotent without exploding row counts.
//!
//! ## Normalization (must match F2's tracks-side convention)
//! The spec for this task is:
//!   lowercase → NFKD diacritic strip → keep [a-z0-9 ] → collapse spaces.
//! Deliberately simpler than the TS `normalizeText` in `lib/normalize.ts`
//! which also drops parens / feat. tails / key+BPM tags — those are for
//! the fuzzy-match scorer, not for stable equality lookups.
//!
//! ## Start-time parsing
//! The CSV `start_time_clock` column looks like `"12:35:42 PM PST"`. We
//! handle:
//!   - `H:MM:SS AM/PM TZ`  (most common Serato export)
//!   - `H:MM AM/PM TZ`
//!   - bare `HH:MM:SS` / `HH:MM` (24-hour)
//! The trailing timezone abbreviation is *interpreted* — we recognize a
//! short list of US zones (PST/PDT/MST/MDT/CST/CDT/EST/EDT/UTC/GMT) so
//! the unix timestamp lands in real wall-clock time. Anything else we
//! treat as local time and just compose `gig_date + HH:MM:SS` without a
//! TZ offset, then store the local-time unix. Total failure → NULL.

use std::fs::File;
use std::time::Instant;

use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc, FixedOffset};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::scanner::resolve_library_db_path;

/// Cap on the number of per-row error strings we ship back to the UI.
/// 9K rows could explode this trivially otherwise.
const MAX_ERRORS: usize = 50;

#[derive(Debug, Serialize)]
pub struct ImportReport {
    pub rows_seen: u32,
    pub rows_imported: u32,
    pub rows_skipped: u32,
    pub rows_matched: u32,
    pub errors: Vec<String>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Deserialize)]
struct CsvRow {
    gig_date: String,
    #[serde(default)]
    session_part: String,
    #[serde(default)]
    track_order: String,
    #[serde(default)]
    start_time_clock: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    title_clean: String,
    #[serde(default)]
    bpm: String,
    #[serde(default)]
    play_seconds: String,
    #[serde(default)]
    release_year: String,
    #[serde(default)]
    role_tag: String,
    #[serde(default)]
    edit_pack: String,
}

// ─── Public Tauri command ───────────────────────────────────────────────────

#[tauri::command]
pub async fn import_serato_history_csv(
    csv_path: String,
    drive_path: Option<String>,
    drive_uuid: Option<String>,
) -> Result<ImportReport, String> {
    // Defer to a blocking thread — rusqlite + csv parse are blocking,
    // and a 9K-row import shouldn't stall the Tauri event loop.
    tauri::async_runtime::spawn_blocking(move || {
        run_import(&csv_path, drive_path, drive_uuid)
    })
    .await
    .map_err(|e| format!("import task panicked: {e}"))?
}

fn run_import(
    csv_path: &str,
    drive_path: Option<String>,
    drive_uuid: Option<String>,
) -> Result<ImportReport, String> {
    let started = Instant::now();
    let db_path = resolve_library_db_path(drive_path, drive_uuid);
    if !db_path.exists() {
        return Err(format!(
            "library.db not found at {}",
            db_path.display()
        ));
    }

    let mut conn = Connection::open(&db_path)
        .map_err(|e| format!("open library.db: {e}"))?;
    ensure_plays_table(&conn)?;

    let csv_file = File::open(csv_path)
        .map_err(|e| format!("open CSV {csv_path}: {e}"))?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(csv_file);

    let mut report = ImportReport {
        rows_seen: 0,
        rows_imported: 0,
        rows_skipped: 0,
        rows_matched: 0,
        errors: Vec::new(),
        elapsed_ms: 0,
    };
    let imported_at = Utc::now().timestamp();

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

    // We do the match lookup with a separate prepared stmt that we
    // re-prepare each row — cheap enough at 9K rows and keeps the
    // borrow-checker out of our hair (sharing the transaction's prepare
    // arena between two long-lived stmts requires juggling).
    for (idx, result) in reader.deserialize::<CsvRow>().enumerate() {
        report.rows_seen += 1;
        let row: CsvRow = match result {
            Ok(r) => r,
            Err(e) => {
                report.rows_skipped += 1;
                push_err(&mut report.errors, format!("row {idx}: parse error: {e}"));
                continue;
            }
        };

        let gig_date = row.gig_date.trim();
        let artist = row.artist.trim();
        let title = row.title.trim();
        let track_order_raw = row.track_order.trim();

        if gig_date.is_empty() || artist.is_empty() || title.is_empty() || track_order_raw.is_empty() {
            report.rows_skipped += 1;
            continue;
        }

        let track_order: i64 = match track_order_raw.parse() {
            Ok(n) => n,
            Err(_) => {
                report.rows_skipped += 1;
                push_err(
                    &mut report.errors,
                    format!("row {idx}: bad track_order '{track_order_raw}'"),
                );
                continue;
            }
        };

        let session_part: i64 = row.session_part.trim().parse().unwrap_or(1);
        let bpm = parse_opt_int(&row.bpm);
        let play_seconds = parse_opt_int(&row.play_seconds);
        let release_year = parse_opt_int(&row.release_year);
        let start_time_text = empty_to_none(row.start_time_clock.trim());
        let played_at_unix = start_time_text
            .as_deref()
            .and_then(|t| parse_played_at(gig_date, t));

        let norm_artist = normalize_for_match(artist);
        let norm_title = normalize_for_match(title);

        let matched_path = lookup_track_path(&tx, &norm_artist, &norm_title)
            .unwrap_or(None);
        if matched_path.is_some() {
            report.rows_matched += 1;
        }

        let role_tag = empty_to_none(row.role_tag.trim());
        let edit_pack = empty_to_none(row.edit_pack.trim());
        let title_clean = empty_to_none(row.title_clean.trim());

        match insert.execute(params![
            gig_date,
            session_part,
            track_order,
            start_time_text,
            played_at_unix,
            artist,
            title,
            title_clean,
            bpm,
            play_seconds,
            release_year,
            role_tag,
            edit_pack,
            norm_artist,
            norm_title,
            matched_path,
            imported_at,
        ]) {
            Ok(_) => report.rows_imported += 1,
            Err(e) => {
                report.rows_skipped += 1;
                push_err(&mut report.errors, format!("row {idx}: insert: {e}"));
            }
        }
    }

    drop(insert);
    tx.commit().map_err(|e| format!("commit: {e}"))?;

    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

// ─── Schema ─────────────────────────────────────────────────────────────────

// Public re-export so sibling modules (Serato sessions reader) can
// guarantee the plays table exists without duplicating the schema.
pub(crate) fn ensure_plays_table_external(conn: &Connection) -> Result<(), String> {
    ensure_plays_table(conn)
}

fn ensure_plays_table(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS plays (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            gig_date TEXT NOT NULL,
            session_part INTEGER NOT NULL,
            track_order INTEGER NOT NULL,
            start_time_text TEXT,
            played_at_unix INTEGER,
            artist TEXT,
            title TEXT,
            title_clean TEXT,
            bpm INTEGER,
            play_seconds INTEGER,
            release_year INTEGER,
            role_tag TEXT,
            edit_pack TEXT,
            norm_artist TEXT,
            norm_title TEXT,
            matched_path TEXT,
            imported_at INTEGER NOT NULL,
            UNIQUE(gig_date, session_part, track_order)
         );
         CREATE INDEX IF NOT EXISTS idx_plays_gig_date ON plays(gig_date);
         CREATE INDEX IF NOT EXISTS idx_plays_matched_path ON plays(matched_path);
         CREATE INDEX IF NOT EXISTS idx_plays_norm_artist ON plays(norm_artist);
         CREATE INDEX IF NOT EXISTS idx_plays_norm_title ON plays(norm_title);",
    )
    .map_err(|e| format!("ensure plays table: {e}"))
}


// ─── Track lookup ───────────────────────────────────────────────────────────
//
// We do the normalization in SQLite using LOWER() + a TS-side cleanup
// pass would require an indexed column we don't own yet — so we pull
// candidate rows that match the leading-token of the artist and filter
// in Rust. For a one-shot import on 9K rows this is fine; F2's scanner
// will eventually populate a `norm_artist`/`norm_title` column on
// `tracks` itself + we can switch to a direct equality JOIN.

pub(crate) fn lookup_track_path(
    conn: &Connection,
    norm_artist: &str,
    norm_title: &str,
) -> Result<Option<String>, rusqlite::Error> {
    if norm_artist.is_empty() || norm_title.is_empty() {
        return Ok(None);
    }
    // Cheap candidate filter: require the artist's first token to appear
    // somewhere in the artist field (case-insensitive LIKE). This cuts
    // 30K rows down to a handful per lookup. Then we normalize the
    // candidates in Rust + compare for exact equality.
    let first_token = norm_artist.split(' ').next().unwrap_or("");
    if first_token.is_empty() {
        return Ok(None);
    }
    let like_pattern = format!("%{first_token}%");
    let mut stmt = conn.prepare_cached(
        "SELECT path, artist, title FROM tracks
         WHERE LOWER(artist) LIKE ?1
         LIMIT 200",
    )?;
    let mut rows = stmt.query(params![like_pattern])?;
    while let Some(row) = rows.next()? {
        let path: String = row.get(0)?;
        let artist: String = row.get(1).unwrap_or_default();
        let title: String = row.get(2).unwrap_or_default();
        if normalize_for_match(&artist) == norm_artist
            && normalize_for_match(&title) == norm_title
        {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

// ─── Normalization ──────────────────────────────────────────────────────────

/// Stable normalization for (norm_artist, norm_title) matching keys.
///
/// Rules (coordinated with F2's tracks-side scanner):
///   1. Lowercase.
///   2. NFKD-decompose, drop combining marks (diacritics).
///   3. Keep ASCII letters, digits, and spaces; everything else → space.
///   4. Collapse runs of whitespace into a single space, trim ends.
///
/// Intentionally *less* aggressive than `lib/normalize.ts`'s
/// `normalizeText` (which drops parens, feat.-tails, key/BPM stamps).
/// That heavier normalization is for fuzzy scoring; here we want a
/// stable equality key that both sides of the join can compute the
/// same way.
pub fn normalize_for_match(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    // 1 + 2: lowercase + NFKD + drop combining marks.
    let decomposed: String = s
        .to_lowercase()
        .nfkd()
        .filter(|c| !is_combining_mark(*c))
        .collect();

    // 3: keep [a-z0-9 ], everything else becomes a space.
    let mut buf = String::with_capacity(decomposed.len());
    for ch in decomposed.chars() {
        if ch.is_ascii_alphanumeric() || ch == ' ' {
            buf.push(ch);
        } else {
            buf.push(' ');
        }
    }

    // 4: collapse whitespace runs + trim.
    buf.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_combining_mark(c: char) -> bool {
    // Unicode general category M* — combining marks. We don't pull in
    // the unicode-general-category crate just for this; the relevant
    // ranges from NFKD output cover the common cases (Latin / Greek /
    // Cyrillic accents). This matches Python's
    // `unicodedata.combining(c) != 0` for the script ranges we care
    // about.
    matches!(c as u32,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF |
        0x20D0..=0x20FF | 0xFE20..=0xFE2F
    )
}

// ─── Misc parsing ───────────────────────────────────────────────────────────

fn parse_opt_int(s: &str) -> Option<i64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    // Some Serato exports use "120.0" — strip trailing .0 before parse.
    if let Ok(n) = t.parse::<i64>() {
        return Some(n);
    }
    if let Ok(f) = t.parse::<f64>() {
        if f.is_finite() {
            return Some(f.round() as i64);
        }
    }
    None
}

fn empty_to_none(s: &str) -> Option<String> {
    if s.is_empty() { None } else { Some(s.to_string()) }
}

fn push_err(errors: &mut Vec<String>, msg: String) {
    if errors.len() < MAX_ERRORS {
        errors.push(msg);
    }
}

/// Map a short US/UTC tz abbreviation to a fixed offset.
fn tz_offset_seconds(abbrev: &str) -> Option<i32> {
    match abbrev {
        "UTC" | "GMT" => Some(0),
        "EST" => Some(-5 * 3600),
        "EDT" => Some(-4 * 3600),
        "CST" => Some(-6 * 3600),
        "CDT" => Some(-5 * 3600),
        "MST" => Some(-7 * 3600),
        "MDT" => Some(-6 * 3600),
        "PST" => Some(-8 * 3600),
        "PDT" => Some(-7 * 3600),
        _ => None,
    }
}

/// Best-effort `gig_date` + wall-clock → unix epoch seconds.
fn parse_played_at(gig_date: &str, start_time_text: &str) -> Option<i64> {
    let date = NaiveDate::parse_from_str(gig_date, "%Y-%m-%d").ok()?;

    let raw = start_time_text.trim();
    if raw.is_empty() {
        return None;
    }

    // Pull off the trailing TZ abbreviation if any. We accept letters
    // only — Serato uses things like "PST", "PDT", "EST".
    let mut parts: Vec<&str> = raw.split_whitespace().collect();
    let mut tz_seconds: Option<i32> = None;
    if let Some(last) = parts.last().copied() {
        if last.chars().all(|c| c.is_ascii_alphabetic()) && last.len() >= 2 && last.len() <= 5 {
            // Treat AM/PM as not-a-tz.
            let upper = last.to_ascii_uppercase();
            if upper != "AM" && upper != "PM" {
                tz_seconds = tz_offset_seconds(&upper);
                // Drop the tz token regardless of whether we recognized
                // it — leaving a junk token in the time string breaks
                // chrono parsing.
                parts.pop();
            }
        }
    }
    let time_str = parts.join(" ");

    // Try each format in turn — first match wins.
    let formats: &[&str] = &[
        "%I:%M:%S %p", // 12:35:42 PM
        "%I:%M %p",    // 12:35 PM
        "%H:%M:%S",    // 23:05:42
        "%H:%M",       // 23:05
    ];
    let time: NaiveTime = formats
        .iter()
        .find_map(|fmt| NaiveTime::parse_from_str(&time_str, fmt).ok())?;

    let naive = NaiveDateTime::new(date, time);
    match tz_seconds {
        Some(offset) => {
            let tz = FixedOffset::east_opt(offset)?;
            Some(tz.from_local_datetime(&naive).single()?.timestamp())
        }
        None => {
            // No usable TZ — treat as UTC. The play_seconds field is
            // what downstream features care about; played_at_unix is
            // mostly used for ordering within a gig, where the offset
            // is irrelevant.
            Some(Utc.from_utc_datetime(&naive).timestamp())
        }
    }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_lowercases_and_strips_diacritics() {
        assert_eq!(normalize_for_match("Beyoncé"), "beyonce");
        assert_eq!(normalize_for_match("Sébastien Tellier"), "sebastien tellier");
    }

    #[test]
    fn normalize_keeps_digits_drops_punctuation() {
        assert_eq!(normalize_for_match("FE!N"), "fe n");
        assert_eq!(normalize_for_match("U2 - One"), "u2 one");
        assert_eq!(normalize_for_match("Hello,,, World!!!"), "hello world");
    }

    #[test]
    fn normalize_handles_empty() {
        assert_eq!(normalize_for_match(""), "");
        assert_eq!(normalize_for_match("   "), "");
    }

    #[test]
    fn parse_opt_int_handles_blank_and_float() {
        assert_eq!(parse_opt_int(""), None);
        assert_eq!(parse_opt_int("  "), None);
        assert_eq!(parse_opt_int("120"), Some(120));
        assert_eq!(parse_opt_int("120.0"), Some(120));
        assert_eq!(parse_opt_int("garbage"), None);
    }

    #[test]
    fn parse_played_at_with_pst_suffix() {
        let ts = parse_played_at("2024-08-17", "12:35:42 PM PST").expect("should parse");
        // 2024-08-17 12:35:42 PST = 2024-08-17 20:35:42 UTC = 1723926942
        assert_eq!(ts, 1723926942);
    }

    #[test]
    fn parse_played_at_24h_no_tz_falls_back_to_utc() {
        let ts = parse_played_at("2024-01-01", "00:00:00").expect("should parse");
        assert_eq!(ts, 1704067200);
    }

    #[test]
    fn parse_played_at_garbage_returns_none() {
        assert!(parse_played_at("2024-08-17", "not-a-time").is_none());
        assert!(parse_played_at("not-a-date", "12:00:00 PM").is_none());
    }
}

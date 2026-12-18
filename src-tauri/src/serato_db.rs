//! `populate_serato_sql` — mirror a Serato 4.0 library into per-drive
//! `library.db` so the crate-count column survives restarts (without
//! re-reading `_Serato_/Library/location.sqlite` on every drive open)
//! AND works when Serato data lives on a different drive than the
//! music files (very common — Serato on `~/Music`, music on an
//! external).
//!
//! Three tables get populated on the destination:
//!
//!   serato_crate
//!     id INTEGER PRIMARY KEY    -- Serato container.id
//!     name TEXT
//!     parent_id INTEGER
//!     path TEXT                 -- "Weddings/Must Play"
//!
//!   serato_enrichment
//!     asset_id INTEGER PRIMARY KEY
//!     path TEXT                 -- absolute path on disk
//!
//!   serato_crate_membership
//!     asset_id INTEGER
//!     crate_id INTEGER
//!     PRIMARY KEY(asset_id, crate_id)
//!
//! These are the exact tables the existing `loadCrateCounts` JOIN in
//! `db.ts` reads from — so once they're populated, the Crates column
//! lights up automatically with no other code changes needed.
//!
//! Path resolution: Serato stores `portable_id`s relative to the drive
//! root they live on. We try three strategies in order:
//!   1. `<serato_root>/<portable_id>` — works when Serato + music are
//!      on the same drive.
//!   2. exact filename match against the active library's `tracks`
//!      table — works when music has been copied/moved to a different
//!      drive but kept the same basenames.
//!   3. fall back to the Serato-rooted absolute path (preserves the
//!      data even when it can't be joined today; a future "remap
//!      paths" feature could recover these).

use std::collections::HashMap;
use std::path::Path;
use std::time::Instant;

use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Debug, Serialize, Default, Clone)]
pub struct PopulateReport {
    pub crates_imported: u32,
    pub assets_imported: u32,
    pub memberships_imported: u32,
    /// Of the assets imported, how many resolved to a real on-disk
    /// path in the active drive's tracks table. The remainder are
    /// stored but won't show crate counts until the user remaps.
    pub assets_resolved: u32,
    pub elapsed_ms: u64,
}

#[tauri::command]
pub async fn populate_serato_sql(
    drive_path: Option<String>,
    drive_uuid: Option<String>,
    serato_library_path: String,
) -> Result<PopulateReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_populate(drive_path, drive_uuid, &serato_library_path)
    })
    .await
    .map_err(|e| format!("populate_serato_sql task panicked: {e}"))?
}

fn run_populate(
    drive_path: Option<String>,
    drive_uuid: Option<String>,
    serato_library_path: &str,
) -> Result<PopulateReport, String> {
    let started = Instant::now();
    let mut report = PopulateReport::default();

    // Resolve the Serato library path. The caller may pass either a
    // drive root (we look for `_Serato_/Library/location.sqlite`
    // inside) OR the full path to `location.sqlite` directly.
    let serato_root = Path::new(serato_library_path);
    let (serato_sqlite, serato_drive_root) = if serato_library_path
        .ends_with("location.sqlite")
    {
        let parent = serato_root
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .ok_or_else(|| {
                "serato library path has no drive root parent".to_string()
            })?;
        (serato_root.to_path_buf(), parent.to_path_buf())
    } else {
        let candidate = serato_root.join("_Serato_/Library/location.sqlite");
        if !candidate.exists() {
            return Err(format!(
                "no Serato location.sqlite at {}",
                candidate.display()
            ));
        }
        (candidate, serato_root.to_path_buf())
    };

    // Destination — the active drive's per-drive library.db. Prefers
    // the new drive-side path (`<drive>/_Groovix/library.db`) when the
    // caller knows it; falls back to the legacy ~/Library/.../drives
    // tree otherwise.
    let dest_path =
        crate::scanner::resolve_library_db_path(drive_path, drive_uuid);
    if !dest_path.exists() {
        return Err(format!(
            "destination library.db not found at {} — run the Add Drive wizard first",
            dest_path.display()
        ));
    }

    // Read-only open on Serato's SQLite — read it via the `mode=ro`
    // URI param so SQLite doesn't try to take a write lock on a file
    // that may be open in Serato.app right now.
    let src = Connection::open_with_flags(
        &serato_sqlite,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(|e| format!("open Serato sqlite: {e}"))?;

    // ── Pull Serato's container (crate) hierarchy ─────────────────
    let mut crate_stmt = src
        .prepare("SELECT id, name, parent_id FROM container WHERE type = 1")
        .map_err(|e| format!("prepare container query: {e}"))?;
    let crate_rows = crate_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                row.get::<_, Option<i64>>(2)?,
            ))
        })
        .map_err(|e| format!("query containers: {e}"))?;
    let mut crates: Vec<(i64, String, Option<i64>)> = Vec::new();
    for r in crate_rows {
        match r {
            Ok(t) => crates.push(t),
            Err(e) => return Err(format!("decode container row: {e}")),
        }
    }
    let crate_meta: HashMap<i64, (String, Option<i64>)> = crates
        .iter()
        .map(|(id, n, p)| (*id, (n.clone(), *p)))
        .collect();
    let path_for = |cid: i64| -> String {
        let mut parts: Vec<String> = Vec::new();
        let mut cur = Some(cid);
        let mut seen = std::collections::HashSet::new();
        while let Some(c) = cur {
            if !seen.insert(c) {
                break;
            }
            let Some((name, parent)) = crate_meta.get(&c) else {
                break;
            };
            parts.push(name.clone());
            cur = *parent;
        }
        parts.reverse();
        parts.join("/")
    };

    // ── Pull Serato's asset table ─────────────────────────────────
    let mut asset_stmt = src
        .prepare("SELECT id, portable_id FROM asset WHERE portable_id <> ''")
        .map_err(|e| format!("prepare asset query: {e}"))?;
    let asset_rows = asset_stmt
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("query assets: {e}"))?;
    let mut assets: Vec<(i64, String)> = Vec::new();
    for r in asset_rows {
        match r {
            Ok(t) => assets.push(t),
            Err(e) => return Err(format!("decode asset row: {e}")),
        }
    }

    // ── Pull membership pairs ─────────────────────────────────────
    let mut mem_stmt = src
        .prepare(
            "SELECT c.id, sa.asset_id
               FROM container c
               JOIN container_asset ca ON ca.container_id = c.id
               JOIN space_asset sa     ON sa.id = ca.space_asset_id
              WHERE c.type = 1",
        )
        .map_err(|e| format!("prepare membership query: {e}"))?;
    let mem_rows = mem_stmt
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| format!("query memberships: {e}"))?;
    let mut memberships: Vec<(i64, i64)> = Vec::new();
    for r in mem_rows {
        match r {
            Ok(t) => memberships.push(t),
            Err(e) => return Err(format!("decode membership row: {e}")),
        }
    }

    drop(asset_stmt);
    drop(crate_stmt);
    drop(mem_stmt);

    // ── Open destination + ensure schema ──────────────────────────
    let mut dest = Connection::open(&dest_path)
        .map_err(|e| format!("open dest library.db: {e}"))?;
    ensure_schema(&dest)?;

    // ── Build basename index for fallback path resolution ─────────
    // Strategy (2): if the Serato-rooted absolute path doesn't exist
    // on disk, try matching by filename against the active library's
    // `tracks` table. Most basenames are unique inside a DJ library.
    let mut basename_to_path: HashMap<String, String> = HashMap::new();
    {
        let mut q = dest
            .prepare("SELECT path, filename FROM tracks")
            .map_err(|e| format!("prepare tracks filename query: {e}"))?;
        let rows = q
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("query tracks filenames: {e}"))?;
        // Collect; resolve collisions by clearing the entry so we
        // don't bind every duplicate to one path.
        let mut collisions: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        for r in rows.flatten() {
            let (path, fname) = r;
            if collisions.contains(&fname) {
                continue;
            }
            if basename_to_path.insert(fname.clone(), path).is_some() {
                basename_to_path.remove(&fname);
                collisions.insert(fname);
            }
        }
    }

    // ── Wipe + repopulate. Transaction-wrapped so a half-import
    //    doesn't corrupt the destination on cancel.
    let tx = dest
        .transaction()
        .map_err(|e| format!("begin tx: {e}"))?;
    tx.execute("DELETE FROM serato_crate", [])
        .map_err(|e| format!("clear serato_crate: {e}"))?;
    tx.execute("DELETE FROM serato_enrichment", [])
        .map_err(|e| format!("clear serato_enrichment: {e}"))?;
    tx.execute("DELETE FROM serato_crate_membership", [])
        .map_err(|e| format!("clear serato_crate_membership: {e}"))?;

    {
        let mut insert_crate = tx
            .prepare(
                "INSERT INTO serato_crate (id, name, parent_id, path)
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(|e| format!("prepare insert crate: {e}"))?;
        for (id, name, parent) in &crates {
            let p = path_for(*id);
            insert_crate
                .execute(params![id, name, parent, p])
                .map_err(|e| format!("insert serato_crate {id}: {e}"))?;
            report.crates_imported += 1;
        }
    }

    {
        let serato_drive = serato_drive_root.to_string_lossy().into_owned();
        let mut insert_asset = tx
            .prepare(
                "INSERT INTO serato_enrichment (asset_id, path)
                 VALUES (?1, ?2)",
            )
            .map_err(|e| format!("prepare insert enrichment: {e}"))?;
        for (asset_id, portable) in &assets {
            // Drop a leading "/" from portable_id so the join with
            // serato_drive doesn't produce `//`.
            let trimmed = portable.trim_start_matches('/');
            let absolute = format!("{serato_drive}/{trimmed}");
            // Strategy 1: serato-rooted absolute path. If the user's
            // music IS on the Serato drive, this is the right path.
            let mut resolved = absolute.clone();
            let mut hit = false;
            if path_in_tracks(&tx, &absolute)
                .map_err(|e| format!("lookup tracks for {absolute}: {e}"))?
            {
                hit = true;
            } else {
                // Strategy 2: basename fallback. Bridges the gap when
                // music has been moved to a different drive.
                let basename = Path::new(&absolute)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                if let Some(p) = basename_to_path.get(basename) {
                    resolved = p.clone();
                    hit = true;
                }
            }
            insert_asset
                .execute(params![asset_id, resolved])
                .map_err(|e| format!("insert enrichment {asset_id}: {e}"))?;
            report.assets_imported += 1;
            if hit {
                report.assets_resolved += 1;
            }
        }
    }

    {
        let mut insert_mem = tx
            .prepare(
                "INSERT OR IGNORE INTO serato_crate_membership (
                    asset_id, crate_id
                 ) VALUES (?1, ?2)",
            )
            .map_err(|e| format!("prepare insert membership: {e}"))?;
        for (crate_id, asset_id) in &memberships {
            insert_mem
                .execute(params![asset_id, crate_id])
                .map_err(|e| {
                    format!("insert membership ({asset_id},{crate_id}): {e}")
                })?;
            report.memberships_imported += 1;
        }
    }

    tx.commit().map_err(|e| format!("commit tx: {e}"))?;
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

fn path_in_tracks(conn: &Connection, path: &str) -> rusqlite::Result<bool> {
    let mut s =
        conn.prepare_cached("SELECT 1 FROM tracks WHERE path = ?1 LIMIT 1")?;
    let mut rows = s.query(params![path])?;
    Ok(rows.next()?.is_some())
}

fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS serato_crate (
            id INTEGER PRIMARY KEY,
            name TEXT,
            parent_id INTEGER,
            path TEXT
         );
         CREATE TABLE IF NOT EXISTS serato_enrichment (
            asset_id INTEGER PRIMARY KEY,
            path TEXT
         );
         CREATE INDEX IF NOT EXISTS idx_serato_enrichment_path
             ON serato_enrichment(path);
         CREATE TABLE IF NOT EXISTS serato_crate_membership (
            asset_id INTEGER NOT NULL,
            crate_id INTEGER NOT NULL,
            PRIMARY KEY(asset_id, crate_id)
         );
         CREATE INDEX IF NOT EXISTS idx_serato_crate_membership_crate
             ON serato_crate_membership(crate_id);",
    )
    .map_err(|e| format!("ensure serato schema: {e}"))
}

/// Scan well-known Serato library locations so the wizard can show a
/// list to pick from instead of forcing the user into the folder
/// picker. Returns `(label, root_path, location_sqlite_size_bytes)`.
#[tauri::command]
pub async fn discover_serato_libraries() -> Result<Vec<SeratoLibraryHit>, String> {
    tauri::async_runtime::spawn_blocking(scan_serato_locations)
        .await
        .map_err(|e| format!("discover task panicked: {e}"))?
}

#[derive(Debug, Serialize, Clone)]
pub struct SeratoLibraryHit {
    pub label: String,
    pub root: String,
    pub sqlite_path: String,
    pub sqlite_bytes: u64,
    pub crate_files: u32,
    pub has_history: bool,
}

fn scan_serato_locations() -> Result<Vec<SeratoLibraryHit>, String> {
    let mut hits: Vec<SeratoLibraryHit> = Vec::new();
    // Home directory Serato library (Mac default).
    if let Some(home) = std::env::var_os("HOME") {
        let home = std::path::PathBuf::from(home);
        push_hit(&mut hits, &home.join("Music"), "Macintosh HD · ~/Music");
    }
    // Every mounted external drive.
    if let Ok(entries) = std::fs::read_dir("/Volumes") {
        for e in entries.flatten() {
            let p = e.path();
            if !p.is_dir() {
                continue;
            }
            let label = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("Volume")
                .to_string();
            push_hit(&mut hits, &p, &label);
        }
    }
    Ok(hits)
}

fn push_hit(into: &mut Vec<SeratoLibraryHit>, root: &Path, label: &str) {
    let sqlite = root.join("_Serato_/Library/location.sqlite");
    if !sqlite.exists() {
        return;
    }
    let sqlite_bytes = std::fs::metadata(&sqlite)
        .map(|m| m.len())
        .unwrap_or(0);
    let crate_files = std::fs::read_dir(root.join("_Serato_/Subcrates"))
        .map(|d| d.flatten().count() as u32)
        .unwrap_or(0);
    let has_history = root.join("_Serato_/History/Sessions").is_dir();
    into.push(SeratoLibraryHit {
        label: label.to_string(),
        root: root.to_string_lossy().into_owned(),
        sqlite_path: sqlite.to_string_lossy().into_owned(),
        sqlite_bytes,
        crate_files,
        has_history,
    });
}

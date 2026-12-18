/**
 * Auto-parse Serato's raw `_Serato_/History Export/*.txt` files into
 * the active drive's `plays` table — same destination as
 * `import_serato_history_csv` but the source is the raw export.
 *
 * Pairs with `src-tauri/src/serato_history_export.rs`. Used by the
 * AddDriveWizard so a new user with a populated Serato library gets
 * historical play data without ever having to generate a CSV.
 */
import { invoke } from "@tauri-apps/api/core";
import { exists } from "@tauri-apps/plugin-fs";
import { isInBrowser } from "./browser";
import { getActiveDrive } from "./drives";
import { loadSettings } from "./settings";

export type ExportImportReport = {
  files_seen: number;
  files_imported: number;
  rows_seen: number;
  rows_imported: number;
  rows_skipped: number;
  rows_matched: number;
  errors: string[];
  elapsed_ms: number;
};

/**
 * Try to locate a Serato History Export folder. Returns the absolute
 * path, or `null` when nothing was found. Probes (in order):
 *   1. `settings.seratoHistoryExportPath` (user-configured override —
 *      used to point at a legacy / migrated Serato install whose
 *      History Export folder isn't in the default location)
 *   2. `<driveRoot>/_Serato_/History Export`
 *   3. `~/Music/_Serato_/History Export` (Serato DJ Pro default)
 */
export async function discoverHistoryExport(
  driveRoot: string | null,
): Promise<string | null> {
  if (isInBrowser()) return null;
  try {
    const s = await loadSettings();
    const override = s.seratoHistoryExportPath?.trim();
    if (override) {
      try {
        if (await exists(override)) return override;
      } catch {
        /* fall through to Rust discovery */
      }
    }
    return await invoke<string | null>("discover_serato_history_export", {
      driveRoot,
    });
  } catch {
    return null;
  }
}

/**
 * Combined pipeline result — used by the boot-time re-import and the
 * Drives view's "Re-import now" button to summarize both passes
 * (live sessions + History Export) in a single toast.
 */
export type SeratoSyncReport = {
  /** Sessions imported via `import_serato_sessions` (binary .session). */
  sessionsImported: number;
  /** Plays found inside those sessions. Some may already exist (the
   *  importer is INSERT OR REPLACE — re-runs are idempotent). */
  sessionPlays: number;
  /** Rows imported from History Export `.txt` files. */
  exportRows: number;
  /** Combined matched-to-library count for the toast. */
  matched: number;
  /** Where History Export was found (or null when not present). */
  exportPath: string | null;
};

/**
 * Run the full Serato sync pipeline against the currently-active drive:
 * sessions first, then the History Export folder (using the configured
 * override path when set, otherwise the default probes). Returns a
 * single summary so the caller can render one toast.
 *
 * `driveRoot` should be the active drive's path or `null` for
 * boot-disk-only setups; the sessions importer requires it to find
 * `_Serato_/History/Sessions/`.
 */
export async function runFullSeratoSync(
  driveRoot: string | null,
): Promise<SeratoSyncReport> {
  const out: SeratoSyncReport = {
    sessionsImported: 0,
    sessionPlays: 0,
    exportRows: 0,
    matched: 0,
    exportPath: null,
  };
  if (isInBrowser()) return out;

  // Sessions live on the drive only — skip when no path-based drive
  // is active. Wrapped so a sessions failure can't block the export.
  if (driveRoot) {
    try {
      const { importSeratoSessions } = await import("./scanner");
      const r = await importSeratoSessions(driveRoot);
      out.sessionsImported = r.session_files_imported;
      out.sessionPlays = r.entries_imported;
      out.matched += r.entries_matched;
    } catch {
      /* sessions failed — keep going to History Export */
    }
  }

  const exportDir = await discoverHistoryExport(driveRoot);
  if (exportDir) {
    try {
      const r = await importSeratoHistoryExport(exportDir);
      out.exportRows = r.rows_imported;
      out.matched += r.rows_matched;
      out.exportPath = exportDir;
    } catch {
      /* swallow — toast will reflect whatever did land */
    }
  }
  return out;
}

/**
 * Parse every `*.txt` in `sourceDir` (filenames matching `M-D-YY[ N].txt`)
 * and INSERT-OR-REPLACE the rows into the active drive's `plays` table.
 * Idempotent across runs: a re-import overwrites the same rows on the
 * (gig_date, session_part, track_order) UNIQUE key.
 */
export async function importSeratoHistoryExport(
  sourceDir: string,
): Promise<ExportImportReport> {
  if (isInBrowser()) {
    return {
      files_seen: 0,
      files_imported: 0,
      rows_seen: 0,
      rows_imported: 0,
      rows_skipped: 0,
      rows_matched: 0,
      errors: [],
      elapsed_ms: 0,
    };
  }
  const { path: drivePath, uuid: driveUuid } = await getActiveDrive();
  return await invoke<ExportImportReport>("import_serato_history_export", {
    sourceDir,
    drivePath,
    driveUuid,
  });
}

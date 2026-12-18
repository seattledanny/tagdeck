/**
 * F4 · Serato history CSV import — TS binding.
 *
 * Thin wrapper around the `import_serato_history_csv` Tauri command in
 * `src-tauri/src/history_import.rs`. The Rust side reads the CSV at
 * `csvPath`, parses each row, normalizes the artist+title for matching
 * against the per-drive `tracks` table, and writes everything to a new
 * `plays` table on `library.db` (idempotent — re-runs replace existing
 * rows via the (gig_date, session_part, track_order) UNIQUE key).
 *
 * In browser/Vite dev mode we short-circuit to a zero-value report so
 * the UI can render the "Import history" button without exploding.
 */
import { invoke } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";
import { getActiveDrive } from "./drives";

export type ImportReport = {
  /** Total rows the CSV reader produced (including ones we skipped). */
  rows_seen: number;
  /** Rows successfully INSERT OR REPLACEd into `plays`. */
  rows_imported: number;
  /** Rows dropped for missing keys (no gig_date / artist / title /
   * track_order) or a parse error. */
  rows_skipped: number;
  /** Subset of imported rows that resolved to a `tracks.path` via
   * (norm_artist, norm_title) lookup. */
  rows_matched: number;
  /** Per-row error messages, capped at 50 on the Rust side. */
  errors: string[];
  /** Wall-clock time of the entire import call. */
  elapsed_ms: number;
};

const EMPTY_REPORT: ImportReport = {
  rows_seen: 0,
  rows_imported: 0,
  rows_skipped: 0,
  rows_matched: 0,
  errors: [],
  elapsed_ms: 0,
};

/**
 * Import a Serato history CSV into the active drive's `library.db`.
 *
 * @param csvPath Absolute path to the CSV on disk.
 * @param driveUuid Optional override — pass to import into a specific
 *   drive without touching the active-drive.json default.
 */
export async function importSeratoHistoryCsv(
  csvPath: string,
  driveUuid?: string,
): Promise<ImportReport> {
  if (isInBrowser()) return { ...EMPTY_REPORT };
  // Auto-resolve drive when caller didn't specify. Pre-refactor sites
  // still pass `driveUuid` directly; the Rust side accepts either.
  let drivePath: string | undefined;
  if (!driveUuid) {
    const active = await getActiveDrive();
    drivePath = active.path ?? undefined;
    driveUuid = active.uuid ?? undefined;
  }
  return await invoke<ImportReport>("import_serato_history_csv", {
    csvPath,
    drivePath,
    driveUuid,
  });
}

/**
 * Tauri binding for the Rust `scan_drive` command (F2).
 *
 * Walks `musicRoot` on disk, reads tags, and UPSERTs into the
 * active drive's library.db. Incremental — files whose mtime
 * matches the DB row are skipped.
 *
 * The Rust side emits `scan-progress` events every ~100 files
 * with the running count + the path it's currently writing.
 * Pass `onProgress` to wire that into a status pill.
 *
 * In browser/Vite dev mode (`isInBrowser()`) the function returns
 * an empty zero-count report so the UI can hand-wire the button
 * without exploding.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isInBrowser } from "./browser";
import { getActiveDrive } from "./drives";

export type ScanProgress = {
  scanned: number;
  total: number;
  current_path: string;
};

export type ScanReportError = {
  path: string;
  message: string;
};

export type ScanReport = {
  files_seen: number;
  files_added: number;
  files_updated: number;
  files_removed: number;
  files_skipped: number;
  files_errored: number;
  elapsed_ms: number;
  errors: ScanReportError[];
  /** Covers newly cached this scan (post-dedup). */
  covers_added: number;
  /** Bytes of cover art newly written to the per-drive cache. */
  covers_bytes_added: number;
};

const EMPTY_REPORT: ScanReport = {
  files_seen: 0,
  files_added: 0,
  files_updated: 0,
  files_removed: 0,
  files_skipped: 0,
  files_errored: 0,
  elapsed_ms: 0,
  errors: [],
  covers_added: 0,
  covers_bytes_added: 0,
};

export type ScanOptions = {
  /** Explicit drive root path (`/Volumes/X`). Preferred. Defaults to
   *  the active drive's path. The catalog lives at
   *  `<drivePath>/_Groovix/library.db`. */
  drivePath?: string;
  /** Legacy uuid override — used only when the active drive is a
   *  pre-refactor `~/Library/.../drives/<uuid>/` library. New code
   *  should pass `drivePath` instead. */
  driveUuid?: string;
  /** Streamed every ~100 files. The `current_path` is the most
   * recently committed file, not necessarily the one being read. */
  onProgress?: (p: ScanProgress) => void;
  /** Extract embedded APIC + folder.jpg/cover.jpg/front.jpg fallback
   *  and cache to `/Volumes/<drive>/_Groovix/covers/<hash>.<ext>`.
   *  Default true. Set false for a tags-only fast scan. */
  pullCovers?: boolean;
};

/**
 * Scan one music root into the active drive's library.db. Returns
 * the final report. Errors thrown from the Rust side bubble up as
 * a regular promise rejection.
 *
 * Note: `tracks` rows whose `path` starts with `musicRoot/` but
 * are missing on disk are tombstoned. Other roots are untouched.
 */
export async function scanDrive(
  musicRoot: string,
  opts: ScanOptions = {},
): Promise<ScanReport> {
  if (isInBrowser()) return { ...EMPTY_REPORT };

  let unlisten: (() => void) | null = null;
  if (opts.onProgress) {
    const handler = opts.onProgress;
    unlisten = await listen<ScanProgress>("scan-progress", (e) => {
      handler(e.payload);
    });
  }
  // Resolve the active drive once so the caller doesn't have to
  // thread drivePath/driveUuid through every site.
  let drivePath = opts.drivePath;
  let driveUuid = opts.driveUuid;
  if (!drivePath && !driveUuid) {
    const active = await getActiveDrive();
    drivePath = active.path ?? undefined;
    driveUuid = active.uuid ?? undefined;
  }
  try {
    return await invoke<ScanReport>("scan_drive", {
      drivePath,
      driveUuid,
      musicRoot,
      pullCovers: opts.pullCovers ?? true,
    });
  } finally {
    if (unlisten) unlisten();
  }
}

/** Signal the running scan to bail at the next batch boundary. Safe
 *  to call when no scan is running — it's a no-op until the next
 *  scan_drive() resets the flag. Returns a partial report. */
export async function cancelScan(): Promise<void> {
  if (isInBrowser()) return;
  await invoke("cancel_scan");
}

/** Delete every track row whose path lives under `musicRoot`, plus the
 *  matching `scan_state` entry. Files on disk are untouched. Returns
 *  the count of rows removed so the caller can surface "Removed N tracks".
 *  Caller is responsible for confirming with the user — this command
 *  does not prompt. */
export async function removeFolder(musicRoot: string): Promise<number> {
  if (isInBrowser()) return 0;
  const { path: drivePath, uuid: driveUuid } = await getActiveDrive();
  return await invoke<number>("remove_folder", {
    drivePath,
    driveUuid,
    musicRoot,
  });
}

/** Wizard support — what would TagDeck see on this drive root? */
export type DirectoryInspection = {
  has_serato: boolean;
  serato_path: string | null;
  folders: Array<{ name: string; path: string }>;
};

export type SessionsImportReport = {
  session_files_seen: number;
  session_files_imported: number;
  entries_seen: number;
  entries_imported: number;
  entries_matched: number;
  errors: string[];
  elapsed_ms: number;
};

/** Walk `<driveRoot>/_Serato_/History/Sessions/*.session` and insert
 *  every entry into the active drive's `plays` table. Returns an
 *  empty report when the drive has no sessions directory. */
export async function importSeratoSessions(
  driveRoot: string,
): Promise<SessionsImportReport> {
  if (isInBrowser()) {
    return {
      session_files_seen: 0,
      session_files_imported: 0,
      entries_seen: 0,
      entries_imported: 0,
      entries_matched: 0,
      errors: [],
      elapsed_ms: 0,
    };
  }
  const { path: drivePath, uuid: driveUuid } = await getActiveDrive();
  return await invoke<SessionsImportReport>("import_serato_sessions", {
    drivePath,
    driveUuid,
    driveRoot,
  });
}

/** Auto-discover Serato libraries: walks `~/Music` + every mounted
 *  `/Volumes/*` looking for `_Serato_/Library/location.sqlite`. */
export type SeratoLibraryHit = {
  label: string;
  root: string;
  sqlite_path: string;
  sqlite_bytes: number;
  crate_files: number;
  has_history: boolean;
};
export async function discoverSeratoLibraries(): Promise<SeratoLibraryHit[]> {
  if (isInBrowser()) return [];
  return await invoke<SeratoLibraryHit[]>("discover_serato_libraries");
}

export type PopulateReport = {
  crates_imported: number;
  assets_imported: number;
  memberships_imported: number;
  assets_resolved: number;
  elapsed_ms: number;
};

/** Mirror a Serato library into the active drive's library.db. After
 *  this returns successfully, the Crates column populates from the
 *  existing `loadCrateCounts()` JOIN — no other code changes needed. */
export async function populateSeratoSql(
  seratoLibraryPath: string,
): Promise<PopulateReport> {
  if (isInBrowser()) {
    return {
      crates_imported: 0,
      assets_imported: 0,
      memberships_imported: 0,
      assets_resolved: 0,
      elapsed_ms: 0,
    };
  }
  const { path: drivePath, uuid: driveUuid } = await getActiveDrive();
  return await invoke<PopulateReport>("populate_serato_sql", {
    drivePath,
    driveUuid,
    seratoLibraryPath,
  });
}

/** Inspect a drive root before any scan runs:
 *   • detects `_Serato_/Library/location.sqlite` (the "yes, this drive
 *     has a Serato library" signal)
 *   • lists immediate subdirectories (minus hidden / Serato / macOS
 *     metadata / our own `_Groovix/`) for the user to pick from in
 *     the Add Drive wizard.
 *  Cheap — no recursive walk, no audio counts. The scan handles those.
 */
export async function inspectDirectory(
  path: string,
): Promise<DirectoryInspection> {
  if (isInBrowser()) {
    return { has_serato: false, serato_path: null, folders: [] };
  }
  return await invoke<DirectoryInspection>("inspect_directory", { path });
}

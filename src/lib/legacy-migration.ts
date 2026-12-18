/**
 * TS bindings for the legacy → path-based migration commands.
 *
 * Pairs with `src-tauri/src/legacy_migration.rs`. Used by the
 * `<MigrationBanner>` in App.tsx and by `listDrives()` to hide a
 * legacy entry whose target drive is currently mounted as a new-style
 * entry.
 */
import { invoke } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";

export type MigrationReport = {
  source: string;
  dest: string;
  bytes_copied: number;
  archived_to: string;
};

/**
 * Peek at a legacy library.db and return the `/Volumes/<X>` prefix
 * that its tracks were scanned from. Returns null when the library is
 * empty, when its tracks live on the boot disk, or when the file is
 * missing — all "no migration target available" signals.
 */
export async function inspectLegacyLibrary(
  legacyUuid: string,
): Promise<string | null> {
  if (isInBrowser()) return null;
  return await invoke<string | null>("inspect_legacy_library", { legacyUuid });
}

/**
 * Copy a legacy library onto the target drive's `_Groovix/` and
 * archive the legacy directory. After this returns, callers should
 * `switchActiveDrive(drivePath)` + drop cached SQLite handles +
 * reload tracks.
 */
export async function migrateLegacyLibrary(
  legacyUuid: string,
  drivePath: string,
): Promise<MigrationReport> {
  return await invoke<MigrationReport>("migrate_legacy_library", {
    legacyUuid,
    drivePath,
  });
}

/**
 * D4 · Tauri binding for the library_backup Rust commands.
 * Copies the active drive's library.db to a timestamped snapshot and
 * prunes older backups to the N most recent.
 */
import { invoke } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";
import { getActiveDrive } from "./drives";

export type BackupReport = {
  source: string;
  dest: string;
  bytes: number;
  pruned: number;
  kept: number;
  elapsed_ms: number;
};

export type BackupEntry = {
  filename: string;
  path: string;
  bytes: number;
  created_unix: number;
};

type DriveSelector = { drivePath?: string; driveUuid?: string };

async function resolveDriveArgs(
  opts?: DriveSelector,
): Promise<{ drivePath: string | undefined; driveUuid: string | undefined }> {
  if (opts?.drivePath || opts?.driveUuid) {
    return { drivePath: opts.drivePath, driveUuid: opts.driveUuid };
  }
  const active = await getActiveDrive();
  return {
    drivePath: active.path ?? undefined,
    driveUuid: active.uuid ?? undefined,
  };
}

export async function backupLibrary(opts?: DriveSelector & {
  keep?: number;
}): Promise<BackupReport> {
  if (isInBrowser()) {
    return {
      source: "(browser stub)",
      dest: "(browser stub)",
      bytes: 0,
      pruned: 0,
      kept: 0,
      elapsed_ms: 0,
    };
  }
  const { drivePath, driveUuid } = await resolveDriveArgs(opts);
  return await invoke("backup_library", {
    drivePath,
    driveUuid,
    keep: opts?.keep,
  });
}

export async function listLibraryBackups(
  opts?: DriveSelector,
): Promise<BackupEntry[]> {
  if (isInBrowser()) return [];
  const { drivePath, driveUuid } = await resolveDriveArgs(opts);
  return await invoke("list_library_backups", { drivePath, driveUuid });
}

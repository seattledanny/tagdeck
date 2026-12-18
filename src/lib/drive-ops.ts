/**
 * D1 + D2 · TS bindings for the rsync-backed clone + sync commands.
 * Both shell out to the system rsync — works without elevated perms,
 * survives across drive types (HFS+, APFS, exFAT, NTFS).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isInBrowser } from "./browser";

export type DriveOpReport = {
  mode: "clone" | "sync";
  source: string;
  dest: string;
  dry_run: boolean;
  files_changed: number;
  deletes: number;
  elapsed_ms: number;
  exit_code: number;
  stderr_tail: string[];
};

export type DriveOpProgress = {
  line: string;
  files_so_far: number;
};

const EMPTY_REPORT: DriveOpReport = {
  mode: "clone",
  source: "",
  dest: "",
  dry_run: false,
  files_changed: 0,
  deletes: 0,
  elapsed_ms: 0,
  exit_code: 0,
  stderr_tail: [],
};

type DriveOpOpts = {
  dryRun?: boolean;
  onProgress?: (p: DriveOpProgress) => void;
};

async function runWithProgress(
  cmd: "clone_drive" | "sync_drives",
  eventName: string,
  source: string,
  dest: string,
  opts: DriveOpOpts,
): Promise<DriveOpReport> {
  if (isInBrowser()) {
    return {
      ...EMPTY_REPORT,
      source,
      dest,
      dry_run: !!opts.dryRun,
      mode: cmd === "clone_drive" ? "clone" : "sync",
      stderr_tail: ["(browser stub — no real rsync ran)"],
    };
  }
  let unlisten: (() => void) | null = null;
  if (opts.onProgress) {
    const handler = opts.onProgress;
    unlisten = await listen<DriveOpProgress>(eventName, (e) => handler(e.payload));
  }
  try {
    return await invoke<DriveOpReport>(cmd, {
      source,
      dest,
      dryRun: opts.dryRun ?? false,
    });
  } finally {
    if (unlisten) unlisten();
  }
}

export async function cloneDrive(
  source: string,
  dest: string,
  opts: DriveOpOpts = {},
): Promise<DriveOpReport> {
  return runWithProgress("clone_drive", "drive-clone-progress", source, dest, opts);
}

export async function syncDrives(
  source: string,
  dest: string,
  opts: DriveOpOpts = {},
): Promise<DriveOpReport> {
  return runWithProgress("sync_drives", "drive-sync-progress", source, dest, opts);
}

/**
 * D3 · Tauri binding for the Rust `init_serato_drive` command.
 * Creates `_Serato_/Subcrates/`, `_Serato_/History/Sessions/`,
 * `_Serato_/Recordings/`, `_Serato_/Backup/`, and `Music Library/` on
 * the given drive path so Serato sees it as a ready drive on first
 * mount.
 */
import { invoke } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";

export type InitReport = {
  drive_path: string;
  created: string[];
  already_existed: string[];
  errors: string[];
};

export async function initSeratoDrive(drivePath: string): Promise<InitReport> {
  if (isInBrowser()) {
    return {
      drive_path: drivePath,
      created: ["(browser stub — nothing actually created)"],
      already_existed: [],
      errors: [],
    };
  }
  return await invoke("init_serato_drive", { drivePath });
}

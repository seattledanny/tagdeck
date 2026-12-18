/**
 * F1 · ID3 writeback flusher — frontend binding.
 *
 * Calls the Rust `flush_pending_edits` Tauri command, which drains
 * `pending_tag_edits` for the active drive and writes the queued edits
 * back into the audio files' ID3v2 tags (MP3 / AIFF / WAV).
 *
 * In browser/Vite-dev mode the Tauri runtime isn't loaded, so we
 * short-circuit to an empty report — keeps the dev surface working
 * without forcing every caller to branch on `isInBrowser()`.
 */
import { invoke } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";
import { getActiveDrive } from "./drives";

export type FlushReport = {
  paths_processed: number;
  paths_written: number;
  paths_skipped: number;
  paths_failed: number;
  errors: { path: string; message: string }[];
};

/**
 * Drain `pending_tag_edits` and write each queued field into the source
 * file's ID3 tag.
 *
 * @param driveUuid Optional legacy-drive override. When omitted we
 *   resolve the active drive via `getActiveDrive()` and pass both
 *   `drivePath` (new-style) and `driveUuid` (legacy) — the Rust side
 *   prefers `drivePath`, falls back to `driveUuid`, then to
 *   active-drive.json, then to the dev-machine fallback.
 * @returns Per-file outcome counts + a per-path error list. Files in
 *   non-ID3 containers (M4A, FLAC, …) land in `paths_skipped` with a
 *   "not yet supported" message and their pending rows are left in
 *   place for a future flusher.
 */
export async function flushPendingEdits(
  driveUuid?: string,
): Promise<FlushReport> {
  if (isInBrowser()) {
    return {
      paths_processed: 0,
      paths_written: 0,
      paths_skipped: 0,
      paths_failed: 0,
      errors: [],
    };
  }
  // Auto-resolve the active drive when the caller didn't pass anything.
  // New-style path-based drives win; uuid is the legacy fallback.
  if (!driveUuid) {
    const active = await getActiveDrive();
    return await invoke<FlushReport>("flush_pending_edits", {
      drivePath: active.path ?? undefined,
      driveUuid: active.uuid ?? undefined,
    });
  }
  return await invoke<FlushReport>("flush_pending_edits", { driveUuid });
}

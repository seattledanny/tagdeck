/**
 * Mac-side cache of the on-drive `library.db`. Lets the user browse
 * + search a previously-indexed library while the drive is unplugged.
 *
 * Two parts:
 *   - {@link refreshCache} — fire-and-forget after every successful
 *     on-drive open. Copies `<drive>/_Groovix/library.db` (+ WAL/SHM)
 *     into `~/Library/.../TagDeck/cache/<slot>/library.db`.
 *   - {@link cachedDbPath} — read-only fallback path the TS `getDb`
 *     falls through to when the on-drive file can't be opened.
 */
import { invoke } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";

export type CacheReport = {
  dest: string;
  bytes: number;
  copied: boolean;
};

/**
 * Mirror the on-drive `library.db` into the Mac cache slot for this
 * drive. Idempotent and quick (file copy of ~30 MB takes ~1s on SSD).
 * Skips silently when the source doesn't exist (drive unplugged), so
 * callers can `void refreshCache(...)` without awaiting.
 */
export async function refreshCache(drivePath: string): Promise<CacheReport | null> {
  if (isInBrowser()) return null;
  try {
    return await invoke<CacheReport>("cache_active_library_db", { drivePath });
  } catch {
    return null;
  }
}

/**
 * Path of the cached library.db for a given drive — or `null` when
 * the cache has never been populated. TS `getDb` calls this when the
 * on-drive open fails so it can attempt to read from cache instead.
 */
export async function cachedDbPath(drivePath: string): Promise<string | null> {
  if (isInBrowser()) return null;
  try {
    return await invoke<string | null>("cached_library_db_path", { drivePath });
  } catch {
    return null;
  }
}

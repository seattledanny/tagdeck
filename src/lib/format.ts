/**
 * Small shared formatting helpers. Previously these were copy-pasted (with
 * diverging behavior) across DrivesView / LibraryHeader / HistoryModal /
 * DuplicatesView — consolidated here so there's one source of truth.
 *
 * `formatDuration` lives in lib/db.ts (the canonical one, used widely) — keep
 * importing it from there.
 */

/** Relative time from a UNIX timestamp in **seconds**. Handles the full
 *  ladder (just now → minutes → hours → days → weeks → months) and a
 *  null/undefined → "never". */
export function relativeTime(tsSeconds: number | null | undefined): string {
  if (!tsSeconds) return "never";
  const now = Date.now() / 1000;
  const diff = Math.max(0, now - tsSeconds);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 14) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 86400 * 90) return `${Math.floor(diff / (86400 * 7))} weeks ago`;
  return `${Math.floor(diff / (86400 * 30))} months ago`;
}

/** Human byte size. null / ≤0 → "—". */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Last path segment (handles both / and \\ separators). */
export function basename(p: string): string {
  if (!p) return "";
  const lastSlash = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return lastSlash >= 0 ? p.slice(lastSlash + 1) : p;
}

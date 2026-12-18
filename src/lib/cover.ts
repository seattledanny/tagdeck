/**
 * Cover-art URL helper.
 *
 * The scanner caches album art to `/Volumes/<drive>/_Groovix/covers/<hash>.<ext>`
 * and stores the basename (`<hash>.<ext>`) in `tracks.cover_hash`. To render
 * it in the webview we have to go through Tauri's asset protocol —
 * `convertFileSrc()` rewrites an absolute path to `asset://` so the
 * WKWebView is allowed to load it (fs:scope already permits `/Volumes/**`).
 *
 * `drivePath` is the volume root (e.g. `/Volumes/My Music Drive`). The
 * Inspector derives it from the active drive label.
 */
import { convertFileSrc } from "@tauri-apps/api/core";

export function coverUrl(
  coverHash: string | null | undefined,
  drivePath: string | null | undefined,
): string | null {
  if (!coverHash || !drivePath) return null;
  // `cover_hash` already carries the extension (e.g. "abc...def.jpg").
  return convertFileSrc(`${drivePath}/_Groovix/covers/${coverHash}`);
}

/** Pull the `/Volumes/<drive>` root from a track's absolute path so the
 *  caller doesn't have to thread the active drive label down to every
 *  component that wants to render artwork. Returns null for non-`/Volumes/`
 *  paths (browser-mode synthetic library). */
export function driveRootFromPath(p: string | null | undefined): string | null {
  if (!p) return null;
  const rest = p.startsWith("/Volumes/") ? p.slice("/Volumes/".length) : "";
  if (!rest) return null;
  const drive = rest.split("/")[0];
  return drive ? `/Volumes/${drive}` : null;
}

/** One-shot helper: track → cover URL (or null). */
export function coverUrlForTrack(track: {
  path: string;
  cover_hash: string | null;
}): string | null {
  return coverUrl(track.cover_hash, driveRootFromPath(track.path));
}

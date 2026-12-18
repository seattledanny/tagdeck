/**
 * Reveal a track's file in Finder (macOS `open -R` via the Rust side).
 * No-ops in browser dev where there's no filesystem.
 */
import { invoke } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";

export async function revealInFinder(path: string): Promise<void> {
  if (!path || isInBrowser()) return;
  await invoke("reveal_in_finder", { path });
}

/** Open a URL in the system default browser (or registered handler for
 *  the scheme — e.g., `spotify:` lands in the Spotify app). Restricted
 *  Rust-side to http(s) + spotify to keep arbitrary URL handlers from
 *  being triggered. */
export async function openUrl(url: string): Promise<void> {
  if (!url || isInBrowser()) return;
  await invoke("open_url", { url });
}

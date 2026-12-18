/**
 * Inspector pop-out — spawns a real macOS window that shows the inspector
 * content and stays in sync with the main window's selected track.
 *
 * Architecture:
 *   - Main window calls `openPopoutWindow()` → creates a Tauri secondary
 *     WebviewWindow pointing at the same dist URL with `#inspector` in the
 *     hash. The app entry detects that hash on mount and renders only the
 *     inspector body (no library table, no chrome).
 *   - Track + edit-trigger sync uses BroadcastChannel — both windows are
 *     same-origin, so a single channel is the simplest cross-window bus
 *     (no Tauri events plumbing needed).
 *   - The popout's "re-dock" button + window-close both broadcast
 *     `redock-bottom` / `redock-right` so the main window can clear its
 *     "popout" state and bring its own inspector back.
 */
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { isInBrowser } from "./browser";

export const POPOUT_LABEL = "tagdeck-inspector-popout";
export const POPOUT_HASH = "#inspector";
export const POPOUT_CHANNEL = "tagdeck:inspector-popout";

// The popout broadcasts `popout-ready` on mount; main responds with `track`
// (a full serialized Track or null). On edit, popout sends `edited` so main
// can reload + re-broadcast. On re-dock or window-close, popout sends
// `redock` or `popout-closed` so main can re-attach its bottom dock.
import type { Track } from "./db";
export type PopoutMessage =
  | { kind: "popout-ready" }
  | { kind: "track"; track: Track | null }
  | { kind: "edited" }
  | { kind: "redock" }
  | { kind: "popout-closed" };

const _channels: BroadcastChannel[] = [];

/** One channel per caller — pass `onMessage` to receive incoming. The
 *  channel stays open until you call its `.close()`. */
export function openPopoutChannel(
  onMessage?: (msg: PopoutMessage) => void,
): BroadcastChannel {
  const ch = new BroadcastChannel(POPOUT_CHANNEL);
  if (onMessage) {
    ch.onmessage = (e) => onMessage(e.data as PopoutMessage);
  }
  _channels.push(ch);
  return ch;
}

export function broadcastPopout(msg: PopoutMessage): void {
  try {
    const ch = new BroadcastChannel(POPOUT_CHANNEL);
    ch.postMessage(msg);
    ch.close();
  } catch {
    /* no-op in browsers without BroadcastChannel */
  }
}

export function isPopoutWindow(): boolean {
  return (
    typeof window !== "undefined" && window.location.hash === POPOUT_HASH
  );
}

/** Spawn (or refocus) the inspector popout window. Returns true if the
 *  window was created/focused, false if Tauri isn't available. */
export async function openPopoutWindow(): Promise<boolean> {
  if (isInBrowser()) return false;
  try {
    const existing = await WebviewWindow.getByLabel(POPOUT_LABEL);
    if (existing) {
      await existing.setFocus();
      return true;
    }
    const url = `${window.location.origin}/${POPOUT_HASH}`;
    const win = new WebviewWindow(POPOUT_LABEL, {
      url,
      title: "TagDeck — Inspector",
      width: 400,
      height: 700,
      minWidth: 320,
      minHeight: 400,
      resizable: true,
      alwaysOnTop: false,
      // No system chrome — our Inspector header is the whole UI. Tauri's
      // `data-tauri-drag-region="deep"` on the header moves the window,
      // and macOS still honors `resizable: true` for edge-drag resize on
      // undecorated windows.
      decorations: false,
    });
    // Wait for it to finish creating — fire-and-forget is fine if creation
    // fails, the caller doesn't care about the return value beyond bool.
    await new Promise<void>((resolve) => {
      const off = win.once("tauri://created", () => {
        off.then((u) => u());
        resolve();
      });
      // Safety timeout — Tauri's `tauri://created` is reliable but defend
      // against silent hangs.
      setTimeout(resolve, 800);
    });
    return true;
  } catch {
    return false;
  }
}

/** Close the popout window if it exists. Safe to call when nothing's
 *  open. */
export async function closePopoutWindow(): Promise<void> {
  if (isInBrowser()) return;
  try {
    const existing = await WebviewWindow.getByLabel(POPOUT_LABEL);
    if (existing) await existing.close();
  } catch {
    /* ignore */
  }
}

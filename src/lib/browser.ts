/**
 * Browser/Vite-dev fallbacks. When TagDeck runs under plain `pnpm dev`
 * (no Rust runtime), Tauri's `invoke` is undefined and any fs/sql call
 * throws. These helpers detect that and let FS-backed modules fall
 * back to localStorage so the UI stays functional for visual testing.
 *
 * In production (Tauri webview), `isInBrowser()` returns false and
 * none of this code paths fire.
 */

export function isInBrowser(): boolean {
  // @ts-expect-error — runtime probe for Tauri's injected globals.
  return typeof window !== "undefined" && !window.__TAURI_INTERNALS__;
}

const PREFIX = "groovix-tagdeck:";

export function lsGet<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(PREFIX + key);
    if (v == null) return fallback;
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

export function lsSet<T>(key: string, value: T): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* quota, private mode, etc — drop silently */
  }
}

export function lsRemove(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

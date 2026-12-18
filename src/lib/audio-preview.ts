/**
 * Global single-track audio playback.
 *
 * One module-private HTMLAudioElement plays whichever track the user
 * most recently clicked Play on. Clicking play on a second row pauses
 * the first and starts the new one. Clicking play on the *same* row
 * pauses. Playback runs to the end of the file (the NowPlayingBar
 * lifted the original 30-second preview cap so the bar is a real
 * playback surface, not just a preview window).
 *
 * Subscribers (the per-row play buttons) get the current
 * `{ path, isPlaying }` state via {@link subscribe}. The bar reads
 * playback position via {@link subscribeTime} and scrubs via
 * {@link seekBy} / {@link seekTo}.
 *
 * In browser-mode (`pnpm dev` with no Tauri runtime), every action is a
 * silent no-op — Vite-dev users still see the UI, they just can't
 * actually hear file:// audio.
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";

export const PREVIEW_VOLUME = 0.8;

export type PreviewState = {
  path: string | null;
  isPlaying: boolean;
};

// ─── Module-private state ───────────────────────────────────────────────────

let audioEl: HTMLAudioElement | null = null;
let state: PreviewState = { path: null, isPlaying: false };
/** Live playback position + total duration, in seconds. Tracked
 *  separately from `state` because it fires every ~250ms via the
 *  audio element's `timeupdate` event — co-emitting through the
 *  general listeners would force every per-row Play button to
 *  re-render four times a second. */
let currentTime = 0;
let duration = 0;

const listeners = new Set<(s: PreviewState) => void>();
const timeListeners = new Set<(currentTime: number, duration: number) => void>();

function emit() {
  // Snapshot so subscribers can't mutate.
  const snap: PreviewState = { path: state.path, isPlaying: state.isPlaying };
  for (const fn of listeners) {
    try {
      fn(snap);
    } catch {
      /* a single bad listener shouldn't kill the rest */
    }
  }
}

function emitTime() {
  for (const fn of timeListeners) {
    try {
      fn(currentTime, duration);
    } catch {
      /* ignore */
    }
  }
}

function setState(next: Partial<PreviewState>) {
  const merged = { ...state, ...next };
  if (merged.path === state.path && merged.isPlaying === state.isPlaying) return;
  state = merged;
  emit();
}

function ensureAudioEl(): HTMLAudioElement | null {
  if (typeof window === "undefined" || typeof Audio === "undefined") return null;
  if (audioEl) return audioEl;
  const el = new Audio();
  el.preload = "auto";
  el.volume = PREVIEW_VOLUME;
  el.addEventListener("ended", () => {
    setState({ path: null, isPlaying: false });
  });
  el.addEventListener("pause", () => {
    // Only flip isPlaying off if we're not in the middle of swapping src
    // (the play() path calls pause() internally; we handle that there).
    if (state.isPlaying && el.src && el.paused) {
      setState({ isPlaying: false });
    }
  });
  el.addEventListener("error", () => {
    setState({ path: null, isPlaying: false });
  });
  el.addEventListener("timeupdate", () => {
    currentTime = el.currentTime;
    emitTime();
  });
  el.addEventListener("durationchange", () => {
    duration = Number.isFinite(el.duration) ? el.duration : 0;
    emitTime();
  });
  audioEl = el;
  return el;
}

// ─── Public API ─────────────────────────────────────────────────────────────

export function getState(): PreviewState {
  return { path: state.path, isPlaying: state.isPlaying };
}

export function subscribe(fn: (s: PreviewState) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Subscribe to playback-position updates only. Fires on every
 *  `timeupdate` (~4 Hz) — kept separate from {@link subscribe} so
 *  per-row Play buttons don't re-render four times a second.
 *  Calls back synchronously once with the current value so consumers
 *  don't have to seed their own state. */
export function subscribeTime(
  fn: (currentTime: number, duration: number) => void,
): () => void {
  timeListeners.add(fn);
  fn(currentTime, duration);
  return () => {
    timeListeners.delete(fn);
  };
}

/**
 * Move the audio element's playhead. Prefers `fastSeek()` when
 * available (WebKit + Firefox) — that's a sub-keyframe-accurate seek
 * that skips frame-aligned decode, slashing the ~100ms audible gap
 * the regular `currentTime` setter produces during playback. Falls
 * back to `currentTime` everywhere else.
 *
 * Visually accurate enough for ±10s arrow-scrub; if someone needs
 * frame-perfect (e.g. video sync), this would be the wrong knob.
 */
function performSeek(el: HTMLAudioElement, t: number): void {
  // The DOM types don't include fastSeek yet — runtime probe with a
  // tight cast keeps strict TS happy.
  const fastSeek = (el as unknown as { fastSeek?: (s: number) => void })
    .fastSeek;
  if (typeof fastSeek === "function") {
    fastSeek.call(el, t);
  } else {
    el.currentTime = t;
  }
}

/** Seek by ±N seconds, clamped to [0, duration]. No-op when nothing
 *  is currently loaded (e.g. browser-dev mode or pre-first-play). */
export function seekBy(deltaSeconds: number): void {
  if (isInBrowser()) return;
  const el = audioEl;
  if (!el || !el.src) return;
  const cap = Number.isFinite(el.duration) && el.duration > 0
    ? el.duration
    : Number.POSITIVE_INFINITY;
  const next = Math.max(0, Math.min(cap, el.currentTime + deltaSeconds));
  performSeek(el, next);
  currentTime = next;
  emitTime();
}

/** Seek to an absolute position in seconds, clamped to [0, duration]. */
export function seekTo(seconds: number): void {
  if (isInBrowser()) return;
  const el = audioEl;
  if (!el || !el.src) return;
  const cap = Number.isFinite(el.duration) && el.duration > 0
    ? el.duration
    : Number.POSITIVE_INFINITY;
  const next = Math.max(0, Math.min(cap, seconds));
  performSeek(el, next);
  currentTime = next;
  emitTime();
}

export async function playTrack(path: string): Promise<void> {
  if (isInBrowser()) return;
  const el = ensureAudioEl();
  if (!el) return;

  // Swap source if it's a new track. The browser will fire `pause` on
  // src change — we set isPlaying immediately afterwards so subscribers
  // don't flicker.
  const nextSrc = convertFileSrc(path);
  if (el.src !== nextSrc) {
    try {
      el.pause();
    } catch {
      /* ignore */
    }
    el.src = nextSrc;
    el.currentTime = 0;
    currentTime = 0;
    duration = 0;
    emitTime();
  }

  setState({ path, isPlaying: true });

  try {
    await el.play();
  } catch {
    // Autoplay blocked, asset 404, file moved, etc. Roll back the state
    // so the row's icon goes back to Play.
    setState({ path: null, isPlaying: false });
  }
}

export function pause(): void {
  if (isInBrowser()) {
    setState({ isPlaying: false });
    return;
  }
  const el = audioEl;
  if (el) {
    try {
      el.pause();
    } catch {
      /* ignore */
    }
  }
  // Keep `path` so subscribers can still highlight "this was the last
  // previewed row," but flip isPlaying off.
  setState({ isPlaying: false });
}

export async function toggle(path: string): Promise<void> {
  if (state.path === path && state.isPlaying) {
    pause();
    return;
  }
  await playTrack(path);
}

// ─── Test-only ──────────────────────────────────────────────────────────────

/**
 * Reset all module state. ONLY for use in tests — each `describe` block
 * should call this in `beforeEach`.
 */
export function __resetForTest(): void {
  if (audioEl) {
    try {
      audioEl.pause();
    } catch {
      /* ignore */
    }
  }
  audioEl = null;
  state = { path: null, isPlaying: false };
  listeners.clear();
}

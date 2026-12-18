/**
 * Tests for the audio-preview singleton.
 *
 * Runs in vitest's default `node` environment, so there's no real
 * `Audio`, `window`, or Tauri runtime. We stub all three:
 *   - `globalThis.window` gets a `__TAURI_INTERNALS__` marker so
 *     `isInBrowser()` returns false (i.e. "yes, we're 'in Tauri'").
 *   - `globalThis.Audio` becomes a tiny constructor that records
 *     play/pause + supports `addEventListener("ended"|"pause"|"error")`.
 *   - `@tauri-apps/api/core` is mocked so `convertFileSrc` is a pure
 *     string transform that doesn't poke at real Tauri internals.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
}));

// ─── Audio + window stubs ───────────────────────────────────────────────────

type Listener = () => void;

class FakeAudio {
  src = "";
  volume = 1;
  preload = "";
  currentTime = 0;
  paused = true;
  playCalls = 0;
  pauseCalls = 0;
  private listeners = new Map<string, Set<Listener>>();
  addEventListener(ev: string, fn: Listener) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
    this.listeners.get(ev)!.add(fn);
  }
  removeEventListener(ev: string, fn: Listener) {
    this.listeners.get(ev)?.delete(fn);
  }
  play() {
    this.playCalls++;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.pauseCalls++;
    this.paused = true;
  }
  /** Test helper — fire the named event. */
  fire(ev: string) {
    this.listeners.get(ev)?.forEach((fn) => fn());
  }
}

let lastAudio: FakeAudio | null = null;

// Install globals BEFORE importing the module under test.
// tsconfig already pulls in `dom` lib, so `window` + `Audio` are typed
// even in node — we just have to populate them at runtime.
(globalThis as unknown as { window: Record<string, unknown> }).window =
  (globalThis as unknown as { window?: Record<string, unknown> }).window ?? {};
(globalThis as unknown as { window: Record<string, unknown> }).window
  .__TAURI_INTERNALS__ = {};
(globalThis as unknown as { Audio: unknown }).Audio = function FakeAudioCtor() {
  const a = new FakeAudio();
  lastAudio = a;
  return a;
};

// Dynamic import so vi.mock + globals are in place first.
const {
  playTrack,
  pause,
  toggle,
  subscribe,
  getState,
  __resetForTest,
  PREVIEW_VOLUME,
} = await import("./audio-preview");

describe("audio-preview state machine", () => {
  beforeEach(() => {
    __resetForTest();
    lastAudio = null;
    vi.useRealTimers();
  });

  it("starts with no playing path", () => {
    expect(getState()).toEqual({ path: null, isPlaying: false });
  });

  it("playTrack sets src + volume + flips isPlaying", async () => {
    await playTrack("/Volumes/X/a.mp3");
    expect(lastAudio).not.toBeNull();
    expect(lastAudio!.volume).toBe(PREVIEW_VOLUME);
    expect(lastAudio!.src).toContain("a.mp3");
    expect(lastAudio!.playCalls).toBe(1);
    expect(getState()).toEqual({ path: "/Volumes/X/a.mp3", isPlaying: true });
  });

  it("playing a different track swaps src + pauses previous", async () => {
    await playTrack("/Volumes/X/a.mp3");
    await playTrack("/Volumes/X/b.mp3");
    // FakeAudio is a single instance reused across playTrack calls.
    expect(lastAudio!.src).toContain("b.mp3");
    expect(lastAudio!.pauseCalls).toBeGreaterThanOrEqual(1);
    expect(getState().path).toBe("/Volumes/X/b.mp3");
    expect(getState().isPlaying).toBe(true);
  });

  it("toggle on the playing track pauses", async () => {
    await playTrack("/Volumes/X/a.mp3");
    expect(getState().isPlaying).toBe(true);
    await toggle("/Volumes/X/a.mp3");
    expect(getState().isPlaying).toBe(false);
    // path retained for "last previewed" highlight
    expect(getState().path).toBe("/Volumes/X/a.mp3");
  });

  it("toggle on a different track starts it", async () => {
    await playTrack("/Volumes/X/a.mp3");
    await toggle("/Volumes/X/b.mp3");
    expect(getState()).toEqual({ path: "/Volumes/X/b.mp3", isPlaying: true });
  });

  it("pause() flips isPlaying without clearing path", async () => {
    await playTrack("/Volumes/X/a.mp3");
    pause();
    expect(getState()).toEqual({ path: "/Volumes/X/a.mp3", isPlaying: false });
  });

  it("ended event clears path + isPlaying", async () => {
    await playTrack("/Volumes/X/a.mp3");
    lastAudio!.fire("ended");
    expect(getState()).toEqual({ path: null, isPlaying: false });
  });

  it("error event clears state (e.g. missing file)", async () => {
    await playTrack("/Volumes/X/missing.mp3");
    lastAudio!.fire("error");
    expect(getState()).toEqual({ path: null, isPlaying: false });
  });

  it("subscribe fires on every state change + unsubscribe stops it", async () => {
    const events: Array<{ path: string | null; isPlaying: boolean }> = [];
    const unsub = subscribe((s) => events.push({ ...s }));
    await playTrack("/Volumes/X/a.mp3");
    pause();
    unsub();
    await playTrack("/Volumes/X/b.mp3");
    // First two changes captured (play, pause); the post-unsub play is not.
    expect(events.length).toBe(2);
    expect(events[0]).toEqual({ path: "/Volumes/X/a.mp3", isPlaying: true });
    expect(events[1]).toEqual({ path: "/Volumes/X/a.mp3", isPlaying: false });
  });

  it("subscribe does not double-fire for no-op state writes", async () => {
    const events: Array<{ path: string | null; isPlaying: boolean }> = [];
    subscribe((s) => events.push({ ...s }));
    await playTrack("/Volumes/X/a.mp3");
    pause();
    pause(); // second pause is a no-op
    expect(events.length).toBe(2);
  });

  // (No auto-pause behavior — tracks now play to the file's natural
  // end. The 30-second cap was lifted alongside the NowPlayingBar so
  // the bar is a real playback surface, not a preview window.)
});

describe("audio-preview browser-mode fallback", () => {
  beforeEach(() => {
    __resetForTest();
    lastAudio = null;
  });

  it("no-ops cleanly when Tauri internals are missing", async () => {
    // Temporarily strip the marker so isInBrowser() returns true.
    const w = (globalThis as unknown as { window: Record<string, unknown> })
      .window;
    const saved = w.__TAURI_INTERNALS__;
    delete w.__TAURI_INTERNALS__;
    try {
      await playTrack("/Volumes/X/a.mp3");
      expect(getState()).toEqual({ path: null, isPlaying: false });
      expect(lastAudio).toBeNull();
    } finally {
      w.__TAURI_INTERNALS__ = saved;
    }
  });
});

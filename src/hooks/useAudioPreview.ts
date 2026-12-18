/**
 * React glue for the audio-preview singleton.
 *
 * Components call `useAudioPreview()` to:
 *   - know which track (if any) is currently previewing
 *   - know whether it's actively playing (vs paused-but-remembered)
 *   - call `toggle(path)` from a row's play button
 *   - call `pause()` if a route change should kill audio
 *
 * Subscribes once per mount via `subscribe()`. The hook is safe to use
 * in browser mode — every method on the singleton silently no-ops there.
 */
import { useEffect, useState } from "react";
import {
  getState,
  pause,
  subscribe,
  toggle,
  type PreviewState,
} from "../lib/audio-preview";

export function useAudioPreview(): {
  playingPath: string | null;
  isPlaying: boolean;
  toggle: (path: string) => Promise<void>;
  pause: () => void;
} {
  // useSyncExternalStore would be ideal, but its snapshot has to be
  // referentially stable. Our getState() returns a fresh object every
  // call, which trips React 18+ "snapshot changed" warnings. A plain
  // useState + useEffect subscription is simpler and behaves identically
  // for our needs (no concurrent-mode tearing risk — single source of
  // truth, single writer in the singleton).
  const [s, setS] = useState<PreviewState>(() => getState());

  useEffect(() => {
    // Sync once at mount in case state changed between render + effect.
    setS(getState());
    return subscribe((next) => setS(next));
  }, []);

  return {
    playingPath: s.path,
    isPlaying: s.isPlaying,
    toggle,
    pause,
  };
}


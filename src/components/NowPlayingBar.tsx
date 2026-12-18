/**
 * Slide-up "now playing" strip at the bottom of the main window.
 *
 * Visible whenever the audio module has a track loaded (whether
 * actually playing or paused-but-loaded). Shows artist · title,
 * a scrubbable progress bar, the elapsed / total time, and a
 * play/pause toggle. Click anywhere on the bar to seek to that
 * position. Keyboard scrubbing (←/→ for ±10s) is wired at the
 * App level so it works whether the bar has focus or not.
 *
 * The 30-second preview cap from audio-preview.ts is still in
 * effect — this bar visualizes the file's full duration but the
 * auto-pause timer will stop playback at 30s regardless. That
 * gap is intentional: the bar is for orientation, not full
 * playback, until/unless we lift the cap.
 */
import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Pause, Play } from "lucide-react";
import type { Track } from "../lib/db";
import {
  pause,
  playTrack,
  subscribe,
  subscribeTime,
  seekTo,
  type PreviewState,
} from "../lib/audio-preview";

export type NowPlayingBarProps = {
  /** Per-path lookup for the playing track's display metadata.
   *  Pass the same library array the table renders from. */
  tracks: Track[] | null;
};

function fmtTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function NowPlayingBar({ tracks }: NowPlayingBarProps) {
  const [state, setState] = useState<PreviewState>({
    path: null,
    isPlaying: false,
  });
  const [time, setTime] = useState<{ currentTime: number; duration: number }>({
    currentTime: 0,
    duration: 0,
  });

  useEffect(() => subscribe(setState), []);
  useEffect(
    () => subscribeTime((currentTime, duration) => setTime({ currentTime, duration })),
    [],
  );

  // Find the currently-loaded track's metadata for the artist/title
  // strip. O(n) scan per state change is fine — only fires on path
  // changes, not on every timeupdate.
  const track =
    state.path && tracks
      ? tracks.find((t) => t.path === state.path) ?? null
      : null;

  // Show the bar whenever a track is loaded — paused-with-position
  // counts. Hide when nothing has ever been previewed this session.
  const visible = !!state.path;

  const pct =
    time.duration > 0
      ? Math.max(0, Math.min(100, (time.currentTime / time.duration) * 100))
      : 0;

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          // Height + opacity animation (not transform-Y) so the bar's
          // layout box grows in place. The LibraryTable above smoothly
          // shrinks to make room instead of jumping by ~70px at mount.
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          style={{ overflow: "hidden" }}
          // Last child of the main flex-col shell so this strip sits
          // below the bottom-anchored Inspector instead of floating
          // over it. `shrink-0` keeps the bar from collapsing when the
          // library + inspector compete for space.
          className="shrink-0 border-t border-[var(--color-border)]
                     bg-[var(--color-surface)]
                     shadow-[0_-12px_30px_rgba(0,0,0,0.35)]"
        >
          {/* Single-row content strip — play button + artist · title +
              time on one line. The hotkey hint moved to the play
              button's `title` tooltip so the bar can stay one line
              tall. Net height ≈ 44px, down from ~70px. */}
          <div className="flex items-center gap-3 px-4 py-1.5">
            <button
              onClick={() => {
                if (!state.path) return;
                if (state.isPlaying) pause();
                else void playTrack(state.path);
              }}
              aria-label={state.isPlaying ? "Pause" : "Play"}
              title="Space · ← → scrub ±10s · ↑ ↓ select · Enter play"
              className="w-7 h-7 rounded-full flex items-center justify-center shrink-0
                         bg-[var(--color-accent)] text-[var(--color-bg)]
                         hover:brightness-110 transition shadow-md"
            >
              {state.isPlaying ? <Pause size={12} /> : <Play size={12} />}
            </button>

            <div className="text-[12px] text-[var(--color-text)] truncate min-w-0 flex-1">
              <span className="text-[var(--color-text-quiet)]">
                {track?.artist || "Unknown artist"}
              </span>
              <span className="text-[var(--color-text-dim)] mx-1.5">·</span>
              <span className="font-medium">
                {track?.title || "Unknown title"}
              </span>
            </div>

            <div className="text-[11px] tabular text-[var(--color-text-quiet)] shrink-0">
              <span>{fmtTime(time.currentTime)}</span>
              <span className="text-[var(--color-text-dim)] mx-1.5">/</span>
              <span>{fmtTime(time.duration)}</span>
            </div>
          </div>

          {/* Full-bleed scrubber. h-2.5 (10px) hit area, 4px visible
              bar that pops to 6px on hover. Click anywhere to seek. */}
          <button
            onClick={(e) => {
              if (time.duration <= 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = (e.clientX - rect.left) / rect.width;
              seekTo(ratio * time.duration);
            }}
            aria-label="Scrub playback"
            className="relative w-full h-2.5 cursor-pointer group"
          >
            <div className="absolute inset-x-0 bottom-0 h-1
                            bg-[var(--color-surface-hi)]
                            group-hover:h-1.5 transition-all overflow-hidden">
              <motion.div
                className="absolute inset-y-0 left-0 bg-[var(--color-accent)]"
                animate={{ width: `${pct}%` }}
                transition={{ duration: 0.18, ease: "easeOut" }}
              />
            </div>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

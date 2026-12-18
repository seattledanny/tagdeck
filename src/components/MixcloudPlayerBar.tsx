/**
 * Persistent Mixcloud player — fixed floating widget that survives modal
 * close + view switches so a mix can keep playing while the user goes
 * back to the rest of the app.
 *
 * Lives at the App root next to {@link NowPlayingBar}, controlled by a
 * single `playing` prop (null = hidden). The iframe is unmounted on
 * close, which is what actually stops Mixcloud playback — there's no
 * pause API exposed via the embed widget. Recreating the iframe on
 * every mix change is intentional: it forces Mixcloud's player to load
 * the new feed cleanly rather than trying to swap mid-track.
 */
import { motion, AnimatePresence } from "motion/react";
import { X, ExternalLink, Disc3 } from "lucide-react";
import { openUrl } from "../lib/reveal";

export type PlayingMix = {
  /** Mixcloud public URL (mixcloud.com/{user}/{slug}/). Becomes the
   *  iframe's `feed` parameter. */
  url: string;
  /** Display name of the mix, shown above the player. */
  name: string;
  /** DJ display name, shown next to the mix name. */
  curator: string;
};

type Props = {
  playing: PlayingMix | null;
  onClose: () => void;
};

export function MixcloudPlayerBar({ playing, onClose }: Props) {
  return (
    <AnimatePresence>
      {playing && (
        <motion.aside
          // Re-key on URL so a new mix gets a fresh iframe instance
          // rather than trying to swap the feed param mid-playback.
          key={playing.url}
          initial={{ y: 20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 20, opacity: 0 }}
          transition={{ type: "spring", stiffness: 320, damping: 32 }}
          // Sit above the existing NowPlayingBar (which is `bottom-0`)
          // by ~84px so both can coexist. Right-anchored so it doesn't
          // fight library/inspector UI for the bottom-center attention.
          className="fixed bottom-24 right-4 z-40
                     w-[360px] rounded-lg overflow-hidden
                     border border-[var(--color-border)]
                     bg-[var(--color-surface-hi)]
                     shadow-[0_12px_32px_rgba(0,0,0,0.4)]"
          aria-label="Mixcloud player"
        >
          {/* Header strip — mix name, DJ, open-in-browser + close */}
          <header className="flex items-center gap-2 px-3 py-2 border-b border-[var(--color-border-quiet)]">
            <Disc3
              size={12}
              className="text-[var(--color-accent)] shrink-0"
            />
            <div className="min-w-0 flex-1">
              <div
                className="text-[var(--color-text)] truncate leading-tight"
                style={{ fontFamily: "var(--font-serif)", fontSize: 13 }}
                title={playing.name}
              >
                {playing.name}
              </div>
              <div
                className="text-[var(--color-text-dim)] truncate mt-0.5"
                style={{ fontFamily: "var(--font-mono)", fontSize: 10 }}
                title={playing.curator}
              >
                {playing.curator}
              </div>
            </div>
            <button
              onClick={() => void openUrl(playing.url)}
              title="Open on Mixcloud"
              aria-label="Open on Mixcloud"
              className="shrink-0 w-7 h-7 rounded-md flex items-center justify-center
                         text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                         hover:bg-[var(--color-surface)] transition-colors"
            >
              <ExternalLink size={12} />
            </button>
            <button
              onClick={onClose}
              title="Stop and close"
              aria-label="Stop Mixcloud player"
              className="shrink-0 w-7 h-7 rounded-md flex items-center justify-center
                         text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                         hover:bg-[var(--color-surface)] transition-colors"
            >
              <X size={13} />
            </button>
          </header>

          {/* Mixcloud official embed widget — 120px shows the progress
              bar + controls. autoplay so the click on "Play here"
              actually starts playback (no second click). */}
          <iframe
            title={`Mixcloud player — ${playing.name}`}
            src={`https://www.mixcloud.com/widget/iframe/?hide_cover=1&autoplay=1&feed=${encodeURIComponent(playing.url)}`}
            width="100%"
            height="120"
            frameBorder={0}
            allow="autoplay"
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
          />
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

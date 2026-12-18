/**
 * Peek modal for an inspiration playlist.
 *
 * Opens when the user clicks a card on the Inspiration board. Shows the
 * playlist's full tracklist with a per-track library-presence dot
 * (green when in library, faint when missing) so the user can decide
 * whether the playlist is worth scraping before committing. A primary
 * "Scrape this playlist →" button at the bottom commits.
 *
 * Stateless: the parent owns the overlap computation (it already does
 * it for the card badge — passing it down avoids a recompute).
 */
import { useMemo } from "react";
import {
  Check,
  Circle,
  ArrowRight,
  X,
  Loader2,
  ExternalLink,
  Play,
} from "lucide-react";
import { Modal } from "../../components/Modal";
import { openUrl } from "../../lib/reveal";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import type { OverlapResult } from "../../lib/inspiration-overlap";
import type { PlayingMix } from "../../components/MixcloudPlayerBar";

type Props = {
  open: boolean;
  onClose: () => void;
  playlist: InspirationPlaylist | null;
  /** Pre-computed overlap for the active playlist. Null when the
   *  playlist has no tracklist data (older generated JSON). */
  overlap: OverlapResult | null;
  /** True when the host is still fetching this playlist's tracklist —
   *  e.g. a fresh search result whose tracks weren't pre-bundled. */
  loadingTracks?: boolean;
  /** Currently-playing Mixcloud mix from the App-level player state.
   *  Used to render the Play button as "Stop" when THIS playlist is the
   *  one playing. */
  playingMixcloud?: PlayingMix | null;
  /** Set the App-level playing mix. The persistent floating player at
   *  the App root renders the iframe — we don't render the player here
   *  so it survives modal close + nav. */
  onPlayMixcloud?: (mix: PlayingMix | null) => void;
  /** Commit — host navigates to Scrape with this playlist URL seeded. */
  onScrape: (playlist: InspirationPlaylist) => void;
};

export function InspirationPeekModal({
  open,
  onClose,
  playlist,
  overlap,
  loadingTracks = false,
  playingMixcloud,
  onPlayMixcloud,
  onScrape,
}: Props) {
  // Mixcloud playback is owned by App via `playingMixcloud` /
  // `onPlayMixcloud`. The persistent player at the App root renders the
  // iframe so it keeps playing past modal close + view switches. Here
  // we only flip the App-level state from the Play / Stop button.
  const isMixcloud = !!playlist?.id.startsWith("mixcloud:");
  const isThisPlaying =
    isMixcloud &&
    !!playlist &&
    !!playingMixcloud &&
    playingMixcloud.url === playlist.spotify_url;

  if (!playlist) return null;

  const tracks = playlist.tracks ?? [];
  const ratio = overlap
    ? Math.round((overlap.matched / Math.max(1, overlap.total)) * 100)
    : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      label={`Preview ${playlist.name}`}
      className="w-[min(720px,92vw)] max-h-[78vh] flex flex-col rounded-lg overflow-hidden
                 bg-[var(--color-surface)] border border-[var(--color-border)]"
      overlayClassName="items-start pt-12"
    >
      {/* ── Header ──────────────────────────────────────────────────── */}
      <header className="flex items-start gap-4 px-6 py-5 border-b border-[var(--color-border-quiet)]">
        <Cover playlist={playlist} />
        <div className="min-w-0 flex-1">
          <div className="text-[9px] tracking-[0.28em] uppercase text-[var(--color-text-dim)] mb-1">
            Inspiration playlist
          </div>
          <h2
            className="text-[var(--color-text)] leading-tight truncate"
            style={{ fontFamily: "var(--font-serif)", fontSize: 22 }}
            title={playlist.name}
          >
            {playlist.name}
          </h2>
          <div
            className="text-[var(--color-text-dim)] truncate mt-0.5"
            style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}
          >
            by {playlist.curator}
          </div>
          <p className="text-[12px] text-[var(--color-text-quiet)] mt-2 leading-snug line-clamp-2">
            {playlist.description}
          </p>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className="shrink-0 w-7 h-7 rounded-md flex items-center justify-center
                     text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                     hover:bg-[var(--color-surface-hi)] transition-colors"
        >
          <X size={14} />
        </button>
      </header>

      {/* ── Stats strip ────────────────────────────────────────────── */}
      <div className="flex items-center justify-between gap-4 px-6 py-3
                      border-b border-[var(--color-border-quiet)]
                      bg-[rgba(var(--color-accent-rgb),0.04)]">
        <div className="flex items-center gap-3">
          {overlap ? (
            <>
              <span
                className="text-[var(--color-accent)] tabular"
                style={{ fontFamily: "var(--font-display)", fontSize: 24 }}
              >
                {ratio}%
              </span>
              <div className="text-[11px] leading-tight text-[var(--color-text-quiet)]">
                {overlap.matched} of {overlap.total} tracks already in your
                library
                <div className="text-[10px] text-[var(--color-text-dim)] mt-0.5">
                  Exact artist + title match. Scrape catches fuzzy hits.
                </div>
              </div>
            </>
          ) : (
            <div className="text-[11px] text-[var(--color-text-dim)]">
              {tracks.length} track{tracks.length === 1 ? "" : "s"}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* Mixcloud: play in-app via embedded iframe + a link to open
              on mixcloud.com. Synthetic playlists (`setlistfm:`,
              `your-floor:`) don't get an external link.
              Spotify: external link to the playlist page. */}
          {isMixcloud && (
            <>
              <button
                onClick={() => {
                  if (!onPlayMixcloud) return;
                  if (isThisPlaying) {
                    onPlayMixcloud(null);
                  } else {
                    onPlayMixcloud({
                      url: playlist.spotify_url,
                      name: playlist.name,
                      curator: playlist.curator,
                    });
                  }
                }}
                title={
                  isThisPlaying
                    ? "Stop in-app playback"
                    : "Play this mix — keeps playing while you browse"
                }
                className={`flex items-center gap-1.5 px-3 py-2 rounded-md
                            text-[10.5px] tracking-[0.18em] uppercase font-semibold
                            transition-colors border ${
                              isThisPlaying
                                ? "border-[var(--color-accent)] bg-[var(--color-accent)]/10 text-[var(--color-accent)]"
                                : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet,var(--color-border))]"
                            }`}
              >
                <Play size={12} />
                <span>{isThisPlaying ? "Stop" : "Play here"}</span>
              </button>
              <button
                onClick={() => void openUrl(playlist.spotify_url)}
                title="Open this mix on Mixcloud"
                className="flex items-center gap-1.5 px-3 py-2 rounded-md
                           border border-[var(--color-border)]
                           text-[var(--color-text-quiet)]
                           text-[10.5px] tracking-[0.18em] uppercase font-semibold
                           hover:text-[var(--color-text)]
                           hover:border-[var(--color-accent-quiet,var(--color-border))]
                           transition-colors"
              >
                <ExternalLink size={12} />
                <span>Mixcloud</span>
              </button>
            </>
          )}
          {!isMixcloud &&
            playlist.spotify_url &&
            playlist.spotify_url.includes("open.spotify.com") && (
              <button
                onClick={() => void openUrl(playlist.spotify_url)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-md
                           border border-[var(--color-border)]
                           text-[var(--color-text-quiet)]
                           text-[10.5px] tracking-[0.18em] uppercase font-semibold
                           hover:text-[var(--color-text)]
                           hover:border-[var(--color-accent-quiet,var(--color-border))]
                           transition-colors"
                title="Open this playlist on Spotify"
              >
                <ExternalLink size={12} />
                <span>Spotify</span>
              </button>
            )}
          <button
            onClick={() => onScrape(playlist)}
            className="flex items-center gap-2 px-4 py-2 rounded-md
                       bg-[var(--color-accent)] text-[var(--color-bg)]
                       text-[11px] tracking-[0.18em] uppercase font-semibold
                       hover:brightness-110 transition-all"
          >
            <span>Scrape this playlist</span>
            <ArrowRight size={13} />
          </button>
        </div>
      </div>

      {/* ── Tracklist ──────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {loadingTracks ? (
          <div className="px-6 py-10 flex items-center justify-center gap-2 text-[12px] text-[var(--color-text-dim)]">
            <Loader2
              size={14}
              className="animate-spin text-[var(--color-accent)]"
            />
            <span>Loading tracklist from Spotify…</span>
          </div>
        ) : tracks.length === 0 ? (
          <div className="px-6 py-10 text-center text-[12px] text-[var(--color-text-dim)]">
            No tracklist available for this playlist.
          </div>
        ) : (
          <ol className="divide-y divide-[var(--color-border-quiet)]">
            {tracks.map((t, i) => {
              const inLib = overlap?.matches[i] ?? false;
              return (
                <li
                  key={`${i}-${t.artist}-${t.title}`}
                  className={`flex items-center gap-3 px-6 py-2 text-[12px] ${
                    inLib
                      ? "text-[var(--color-text)]"
                      : "text-[var(--color-text-quiet)]"
                  }`}
                >
                  <span
                    className="w-8 text-right tabular text-[10px] text-[var(--color-text-dim)]"
                    aria-hidden
                  >
                    {i + 1}
                  </span>
                  <span className="shrink-0">
                    {inLib ? (
                      <Check
                        size={12}
                        className="text-[var(--color-accent)]"
                        aria-label="In library"
                      />
                    ) : (
                      <Circle
                        size={10}
                        className="text-[var(--color-text-dim)] opacity-50"
                        aria-label="Not in library"
                      />
                    )}
                  </span>
                  <span className="flex-1 min-w-0 truncate">
                    <span
                      className={
                        inLib
                          ? "text-[var(--color-text)]"
                          : "text-[var(--color-text-quiet)]"
                      }
                    >
                      {t.artist}
                    </span>
                    <span className="text-[var(--color-text-dim)] mx-2">·</span>
                    <span>{t.title}</span>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </Modal>
  );
}

// ─── Cover ────────────────────────────────────────────────────────────────

function Cover({ playlist }: { playlist: InspirationPlaylist }) {
  const initials = useMemo(
    () =>
      playlist.name
        .trim()
        .split(/\s+/)
        .map((w) => w[0])
        .join("")
        .slice(0, 3)
        .toUpperCase(),
    [playlist.name],
  );
  return (
    <div
      className="w-[72px] h-[72px] rounded-md flex items-center justify-center
                 bg-[var(--color-surface-low)] border border-[var(--color-border)]
                 shrink-0 overflow-hidden"
    >
      {playlist.cover_image_url ? (
        <img
          src={playlist.cover_image_url}
          alt={playlist.name}
          className="w-full h-full object-cover"
        />
      ) : (
        <span
          className="text-[var(--color-accent)]"
          style={{ fontFamily: "var(--font-display)", fontSize: 22 }}
        >
          {initials}
        </span>
      )}
    </div>
  );
}

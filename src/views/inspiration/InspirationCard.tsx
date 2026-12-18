/**
 * Single inspiration card — reused by both the main curated grid
 * (InspirationBoard) and the Last.fm-driven For You row.
 *
 * Shows cover + title + curator + description + tag chips + the
 * "X/Y yours" overlap badge in the meta row. Clicking opens the peek
 * modal upstream — this component just fires `onClick`.
 */
import { useMemo } from "react";
import { motion } from "motion/react";
import { Eye } from "lucide-react";
import { useMotion } from "../../hooks/useMotion";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import {
  computeOverlap,
  type LibraryIndex,
} from "../../lib/inspiration-overlap";

export function InspirationCard({
  playlist,
  index,
  libIndex,
  onClick,
}: {
  playlist: InspirationPlaylist;
  /** Used to stagger the enter animation across a grid — capped at 12
   *  so the very last card in a long grid doesn't lag noticeably. */
  index: number;
  libIndex: LibraryIndex;
  onClick: () => void;
}) {
  const overlap = useMemo(() => {
    if (!playlist.tracks || playlist.tracks.length === 0) return null;
    return computeOverlap(playlist.tracks, libIndex);
  }, [playlist.tracks, libIndex]);
  /** Top artists by play-count across the tracklist. Drives the
   *  hover-tooltip: "who's on this list" is a more useful at-a-glance
   *  signal than re-showing the description, which the card already
   *  displays in clamp-2. First listed artist per track (comma-split)
   *  wins to match how the matcher sees primary artist. */
  const topArtists = useMemo(() => {
    if (!playlist.tracks || playlist.tracks.length === 0) return [];
    const counts = new Map<string, number>();
    for (const t of playlist.tracks) {
      const primary = (t.artist || "").split(",")[0]?.trim();
      if (!primary) continue;
      counts.set(primary, (counts.get(primary) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, count]) => ({ name, count }));
  }, [playlist.tracks]);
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

  const m = useMotion();

  return (
    <motion.button
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...m.tween("base"), delay: 0.02 * Math.min(index, 12) }}
      whileHover={{ y: -1 }}
      whileTap={{ scale: 0.985 }}
      onClick={onClick}
      className="group relative text-left flex flex-col gap-3 p-3 rounded-md min-w-0
                 border border-[var(--color-border-quiet)] bg-[var(--color-surface)]
                 hover:bg-[var(--color-surface-hi)] hover:border-[var(--color-accent-quiet)]/40
                 transition-colors"
    >
      {/* Cover + title — `min-w-0` on the inner flex row is what actually
          lets the title's `truncate` kick in. Without it, the title
          wrapper's `flex-1 min-w-0` is still overridden by the grandparent's
          intrinsic content width. */}
      <div className="flex gap-3 items-start w-full min-w-0">
        <div
          className="w-[56px] h-[56px] rounded-md flex items-center justify-center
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
              style={{ fontFamily: "var(--font-display)", fontSize: 18 }}
            >
              {initials}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h3
            className="text-[var(--color-text)] leading-tight truncate"
            style={{ fontFamily: "var(--font-serif)", fontSize: 17 }}
            title={playlist.name}
          >
            {playlist.name}
          </h3>
          <div
            className="text-[var(--color-text-dim)] truncate mt-0.5"
            style={{ fontFamily: "var(--font-mono)", fontSize: 10.5 }}
            title={playlist.curator}
          >
            by {playlist.curator}
          </div>
        </div>
      </div>

      {/* Description */}
      <p
        className="text-[12px] text-[var(--color-text-quiet)] leading-snug
                   line-clamp-2 min-h-[2.4em]"
      >
        {playlist.description}
      </p>

      {/* Meta row — track count + tags */}
      <div className="flex items-center justify-between gap-2 mt-auto">
        <div className="flex flex-wrap gap-1">
          {playlist.tags.slice(0, 3).map((tag) => (
            <span
              key={tag}
              className="px-1.5 py-0.5 rounded text-[9px] tracking-[0.16em]
                         uppercase font-semibold text-[var(--color-text-dim)]
                         border border-[var(--color-border)]/70"
            >
              {tag}
            </span>
          ))}
        </div>
        <div
          className="flex items-center gap-1.5 text-[10px] tracking-[0.18em] uppercase tabular
                     text-[var(--color-text-dim)] group-hover:text-[var(--color-accent)]
                     transition-colors shrink-0"
        >
          {overlap ? (
            <span
              className={
                overlap.matched / Math.max(1, overlap.total) >= 0.5
                  ? "text-[var(--color-accent)]"
                  : ""
              }
              title={`${overlap.matched} of ${overlap.total} tracks already in your library`}
            >
              {overlap.matched}/{overlap.total} yours
            </span>
          ) : playlist.estimated_tracks ? (
            <span>~{playlist.estimated_tracks}</span>
          ) : null}
          <Eye size={11} />
        </div>
      </div>

      {/* Hover tooltip — reveals the full title (cards truncate), full
          curator, and full description. Pure CSS via `group-hover` with
          a small delay so a quick mouse pass doesn't flash it. Positioned
          above the card to avoid covering the meta row. `pointer-events-none`
          keeps the underlying button clickable through it. */}
      <div
        className="absolute left-0 right-0 bottom-full mb-2 z-30
                   pointer-events-none
                   opacity-0 -translate-y-1
                   group-hover:opacity-100 group-hover:translate-y-0
                   transition-all duration-150 delay-200
                   rounded-md p-3
                   bg-[var(--color-surface-hi)] border border-[var(--color-border)]
                   shadow-[0_8px_24px_rgba(0,0,0,0.35)]"
        aria-hidden
      >
        <div
          className="text-[var(--color-text)] leading-snug mb-1"
          style={{ fontFamily: "var(--font-serif)", fontSize: 15 }}
        >
          {playlist.name}
        </div>
        <div
          className="text-[var(--color-text-dim)] mb-2"
          style={{ fontFamily: "var(--font-mono)", fontSize: 10 }}
        >
          by {playlist.curator}
        </div>
        {topArtists.length > 0 ? (
          <>
            <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] font-semibold mb-1.5">
              Top artists
            </div>
            <ul className="space-y-0.5">
              {topArtists.map((a) => (
                <li
                  key={a.name}
                  className="flex items-baseline justify-between gap-3 text-[11px]"
                >
                  <span className="truncate text-[var(--color-text-quiet)]">
                    {a.name}
                  </span>
                  <span className="shrink-0 tabular text-[10px] text-[var(--color-text-dim)]">
                    {a.count}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          // Fallback for cards whose tracklist hasn't been fetched yet
          // (search-result cards before the peek modal lazy-load).
          <div className="text-[11px] text-[var(--color-text-quiet)] leading-snug">
            {playlist.description}
          </div>
        )}
        {overlap ? (
          <div className="mt-2 text-[10px] tracking-[0.18em] uppercase font-semibold text-[var(--color-accent)]">
            {overlap.matched}/{overlap.total} tracks in your library
          </div>
        ) : null}
      </div>
    </motion.button>
  );
}

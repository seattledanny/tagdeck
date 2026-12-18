/**
 * Trending Now — mirrored Billboard / Top 50 USA / TikTok / hot rap.
 * Data is bundled JSON refreshed by `pnpm refresh:trending`. Renders
 * the same card UI as the curated grid so visit-to-visit behavior
 * stays consistent.
 *
 * Hides itself if the bundled JSON is empty (script hasn't been run
 * yet or all queries returned nothing).
 */
import { useMemo } from "react";
import { Flame } from "lucide-react";
import type { Track } from "../../lib/db";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import {
  buildLibraryIndex,
  type LibraryIndex,
} from "../../lib/inspiration-overlap";
import { getTrendingPlaylists } from "../../lib/trending";
import { InspirationCard } from "./InspirationCard";

type Props = {
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
  library: Track[];
  /** Bumped by the parent's Refresh button — causes us to re-read
   *  `getTrendingPlaylists()`, which now prefers the runtime-refreshed
   *  copy in localStorage when present. */
  refreshKey?: number;
};

export function TrendingRow({
  onPickPlaylist,
  library,
  refreshKey = 0,
}: Props) {
  const playlists = useMemo(
    () => getTrendingPlaylists(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refreshKey],
  );
  const libIndex: LibraryIndex = useMemo(
    () => buildLibraryIndex(library),
    [library],
  );

  if (playlists.length === 0) return null;

  return (
    <section className="space-y-3 pb-2">
      <header className="flex items-center gap-2">
        <Flame size={13} className="text-[var(--color-accent)]" />
        <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
          Trending now
        </span>
        <span className="text-[10px] text-[var(--color-text-dim)] tracking-normal normal-case">
          · charts &amp; viral · refresh weekly with{" "}
          <code className="text-[var(--color-text-quiet)]">
            pnpm refresh:trending
          </code>
        </span>
      </header>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
        {playlists.map((pl, i) => (
          <InspirationCard
            key={pl.id}
            playlist={pl}
            index={i}
            libIndex={libIndex}
            onClick={() => onPickPlaylist(pl)}
          />
        ))}
      </div>
    </section>
  );
}

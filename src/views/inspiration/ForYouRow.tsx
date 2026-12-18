/**
 * For You — top of the Inspiration board, top 3 curated playlists
 * re-ranked by overlap with Last.fm similar-track lookups against
 * Danny's most-played recent tracks. See `lib/for-you.ts` for the
 * scoring details.
 *
 * Hides itself entirely when:
 *   - the Last.fm key isn't configured,
 *   - the plays table is empty (no Serato history),
 *   - all Last.fm lookups silently failed.
 * That keeps the Inspiration page from sprouting a permanently-empty
 * row for new users.
 */
import { useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import type { Track } from "../../lib/db";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import {
  buildLibraryIndex,
  type LibraryIndex,
} from "../../lib/inspiration-overlap";
import {
  clearForYouCache,
  computeForYouRanking,
  type RankedPlaylist,
} from "../../lib/for-you";
import { hasLastfmKey } from "../../lib/lastfm";
import { InspirationCard } from "./InspirationCard";

type Props = {
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
  library: Track[];
  /** Bumped by the parent's Refresh button — when it changes we clear
   *  the 24h cache and re-run the Last.fm fan-out so the row reflects
   *  fresh recommendations even within the cache window. */
  refreshKey?: number;
};

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; results: RankedPlaylist[] }
  | { kind: "empty" };

export function ForYouRow({
  onPickPlaylist,
  library,
  refreshKey = 0,
}: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    if (!hasLastfmKey()) {
      setState({ kind: "empty" });
      return;
    }
    let cancelled = false;
    // refreshKey > 0 means the user hit Refresh — wipe the persisted
    // cache so this run hits Last.fm again instead of returning the
    // cached fingerprint result.
    if (refreshKey > 0) clearForYouCache();
    setState({ kind: "loading" });
    (async () => {
      const results = await computeForYouRanking();
      if (cancelled) return;
      setState(
        results.length === 0
          ? { kind: "empty" }
          : { kind: "ready", results },
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  // Library index is shared across the row's cards so we don't rebuild
  // the Set 3x. The board below builds its own — small win, but free.
  const libIndex: LibraryIndex = useMemo(
    () => buildLibraryIndex(library),
    [library],
  );

  if (state.kind === "empty") return null;

  return (
    <section className="space-y-3 pb-2">
      <header className="flex items-end justify-between gap-4">
        <div className="flex items-center gap-2">
          <Sparkles size={13} className="text-[var(--color-accent)]" />
          <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
            For you
          </span>
          <span className="text-[10px] text-[var(--color-text-dim)] tracking-normal normal-case">
            · based on your recent plays
          </span>
        </div>
      </header>

      {state.kind === "loading" ? (
        <LoadingSkeleton />
      ) : state.kind === "ready" ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {state.results.map((r, i) => (
            <InspirationCard
              key={r.playlist.id}
              playlist={r.playlist}
              index={i}
              libIndex={libIndex}
              onClick={() => onPickPlaylist(r.playlist)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

// ─── Loading state ────────────────────────────────────────────────────────

function LoadingSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="rounded-md border border-[var(--color-border-quiet)]
                     bg-[var(--color-surface)] p-3 animate-pulse"
          style={{ animationDelay: `${i * 90}ms` }}
        >
          <div className="flex gap-3 items-start">
            <div className="w-[56px] h-[56px] rounded-md bg-[var(--color-surface-hi)] shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-4 bg-[var(--color-surface-hi)] rounded w-3/4" />
              <div className="h-3 bg-[var(--color-surface-hi)] rounded w-1/2" />
            </div>
          </div>
          <div className="mt-3 h-3 bg-[var(--color-surface-hi)] rounded w-full" />
          <div className="mt-1 h-3 bg-[var(--color-surface-hi)] rounded w-5/6" />
        </div>
      ))}
    </div>
  );
}

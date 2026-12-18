/**
 * DJ Mixes row — Mixcloud-powered, surfaces real multi-artist DJ sets
 * curated by query (wedding, mitzvah, corporate, throwback, etc.).
 *
 * Lives between the For You row and the Curated grid. Hides itself if
 * every seed lookup failed.
 */
import { useEffect, useMemo, useState } from "react";
import { Disc3 } from "lucide-react";
import type { Track } from "../../lib/db";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import {
  buildLibraryIndex,
  type LibraryIndex,
} from "../../lib/inspiration-overlap";
import {
  clearCuratedMixesCache,
  fetchCuratedMixes,
} from "../../lib/curated-mixes";
import { InspirationCard } from "./InspirationCard";

type Props = {
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
  library: Track[];
  /** Bumped by the parent's Refresh button — wipes the 24h cache and
   *  re-searches Mixcloud so the next mount picks fresh mixes. */
  refreshKey?: number;
};

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; results: InspirationPlaylist[] }
  | { kind: "empty" };

export function MixesRow({ onPickPlaylist, library, refreshKey = 0 }: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    // refreshKey > 0 means the user hit Refresh — wipe the cache so the
    // next call really re-searches Mixcloud.
    if (refreshKey > 0) clearCuratedMixesCache();
    (async () => {
      const results = await fetchCuratedMixes();
      if (cancelled) return;
      setState(
        results.length === 0 ? { kind: "empty" } : { kind: "ready", results },
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const libIndex: LibraryIndex = useMemo(
    () => buildLibraryIndex(library),
    [library],
  );

  if (state.kind === "empty") return null;

  return (
    <section className="space-y-3 pb-2">
      <header className="flex items-center gap-2">
        <Disc3 size={13} className="text-[var(--color-accent)]" />
        <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
          DJ mixes
        </span>
        <span className="text-[10px] text-[var(--color-text-dim)] tracking-normal normal-case">
          · what working DJs actually played, via Mixcloud
        </span>
      </header>

      {state.kind === "loading" ? (
        <LoadingSkeleton />
      ) : state.kind === "ready" ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {state.results.map((pl, i) => (
            <InspirationCard
              key={pl.id}
              playlist={pl}
              index={i}
              libIndex={libIndex}
              onClick={() => onPickPlaylist(pl)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function LoadingSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="rounded-md border border-[var(--color-border-quiet)]
                     bg-[var(--color-surface)] p-3 animate-pulse"
          style={{ animationDelay: `${i * 80}ms` }}
        >
          <div className="flex gap-3 items-start">
            <div className="w-[56px] h-[56px] rounded-md bg-[var(--color-surface-hi)] shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-4 bg-[var(--color-surface-hi)] rounded w-3/4" />
              <div className="h-3 bg-[var(--color-surface-hi)] rounded w-1/2" />
            </div>
          </div>
          <div className="mt-3 h-3 bg-[var(--color-surface-hi)] rounded w-full" />
        </div>
      ))}
    </div>
  );
}

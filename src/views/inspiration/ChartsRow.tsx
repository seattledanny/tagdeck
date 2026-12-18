/**
 * Charts row — real Billboard Hot 100 scraped fresh, surfaced as one
 * card per chart. Lives between the For You / Your Floor rows and the
 * Trending row, since "the actual chart" is more authoritative than
 * "a Spotify user playlist that mirrors the chart."
 *
 * Hides itself if Billboard scraping returned empty (network, layout
 * change, etc.).
 */
import { useEffect, useMemo, useState } from "react";
import { LineChart } from "lucide-react";
import type { Track } from "../../lib/db";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import {
  buildLibraryIndex,
  type LibraryIndex,
} from "../../lib/inspiration-overlap";
import {
  clearChartsCache,
  fetchCuratedCharts,
} from "../../lib/curated-charts";
import { InspirationCard } from "./InspirationCard";

type Props = {
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
  library: Track[];
  /** Bumped by the parent's Refresh button — wipes the 24h cache and
   *  re-scrapes Billboard. */
  refreshKey?: number;
};

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; results: InspirationPlaylist[] }
  | { kind: "empty" };

export function ChartsRow({ onPickPlaylist, library, refreshKey = 0 }: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    if (refreshKey > 0) clearChartsCache();
    (async () => {
      const results = await fetchCuratedCharts();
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
        <LineChart size={13} className="text-[var(--color-accent)]" />
        <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
          Charts
        </span>
        <span className="text-[10px] text-[var(--color-text-dim)] tracking-normal normal-case">
          · the actual Hot 100, not a Spotify mirror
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
      {[0].map((i) => (
        <div
          key={i}
          className="rounded-md border border-[var(--color-border-quiet)]
                     bg-[var(--color-surface)] p-3 animate-pulse"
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

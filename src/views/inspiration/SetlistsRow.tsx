/**
 * Setlists row — real DJ/artist setlists from setlist.fm.
 *
 * Renders below the For You row and above the curated grid. Each card
 * is a single performance ("Diplo @ Coachella · Apr 14, 2024") with
 * the actual played tracklist baked in — so the overlap badge works
 * and the peek modal shows the real songs.
 *
 * Hidden entirely when the Setlist.fm key isn't configured or all
 * lookups failed.
 */
import { useEffect, useMemo, useState } from "react";
import { Radio } from "lucide-react";
import type { Track } from "../../lib/db";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import {
  buildLibraryIndex,
  type LibraryIndex,
} from "../../lib/inspiration-overlap";
import { fetchCuratedSetlists } from "../../lib/curated-setlists";
import { hasSetlistfmKey } from "../../lib/setlistfm";
import { InspirationCard } from "./InspirationCard";

type Props = {
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
  library: Track[];
};

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; results: InspirationPlaylist[] }
  | { kind: "empty" };

export function SetlistsRow({ onPickPlaylist, library }: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    if (!hasSetlistfmKey()) {
      setState({ kind: "empty" });
      return;
    }
    let cancelled = false;
    setState({ kind: "loading" });
    (async () => {
      const results = await fetchCuratedSetlists();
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
  }, []);

  const libIndex: LibraryIndex = useMemo(
    () => buildLibraryIndex(library),
    [library],
  );

  if (state.kind === "empty") return null;

  return (
    <section className="space-y-3 pb-2">
      <header className="flex items-end justify-between gap-4">
        <div className="flex items-center gap-2">
          <Radio size={13} className="text-[var(--color-accent)]" />
          <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
            Live setlists
          </span>
          <span className="text-[10px] text-[var(--color-text-dim)] tracking-normal normal-case">
            · what touring DJs actually played
          </span>
        </div>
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

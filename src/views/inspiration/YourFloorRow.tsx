/**
 * Your Floor — per-event-type playlists generated from your own Serato
 * play history. See `lib/your-floor.ts` for the SQL.
 *
 * Renders at the very top of the Inspiration grid (above For You) when
 * there's enough data, since "songs you've already filled the floor
 * with" is the strongest signal we surface.
 */
import { useEffect, useMemo, useState } from "react";
import { Star } from "lucide-react";
import type { Track } from "../../lib/db";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import {
  buildLibraryIndex,
  type LibraryIndex,
} from "../../lib/inspiration-overlap";
import { buildYourFloorPlaylists } from "../../lib/your-floor";
import { InspirationCard } from "./InspirationCard";

type Props = {
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
  library: Track[];
  /** Bumped by the parent's Refresh button so the user can pick up
   *  freshly-imported plays without re-mounting Inspiration. */
  refreshKey?: number;
};

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; results: InspirationPlaylist[] }
  | { kind: "empty" };

export function YourFloorRow({
  onPickPlaylist,
  library,
  refreshKey = 0,
}: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    (async () => {
      const results = await buildYourFloorPlaylists();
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

  const libIndex: LibraryIndex = useMemo(
    () => buildLibraryIndex(library),
    [library],
  );

  if (state.kind === "empty") return null;

  return (
    <section className="space-y-3 pb-2">
      <header className="flex items-center gap-2">
        <Star size={13} className="text-[var(--color-accent)]" />
        <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
          Your floor
        </span>
        <span className="text-[10px] text-[var(--color-text-dim)] tracking-normal normal-case">
          · songs you've actually played at past gigs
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
      {[0, 1, 2].map((i) => (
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

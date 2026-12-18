import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { HelpCircle, Search, X } from "lucide-react";
import { useMotion } from "../hooks/useMotion";
import { FilterChipRail } from "./filters";
import type { FilterState } from "./filters";
import type { Track } from "../lib/db";
import { QUERY_SYNTAX_EXAMPLES } from "../lib/query-parser";

type Props = {
  query: string;
  onQueryChange: (q: string) => void;
  filters: FilterState;
  onFiltersChange: (f: FilterState) => void;
  matchingCount: number;
  totalCount: number;
  tracks: Track[];
  /** When provided, surfaces a "Save as crate" button on the filter
   *  chip rail. Parent owns the modal. */
  onSaveAsCrate?: () => void;
};

export function SearchBar({
  query,
  onQueryChange,
  filters,
  onFiltersChange,
  matchingCount,
  totalCount,
  tracks,
  onSaveAsCrate,
}: Props) {
  const isFiltering = matchingCount !== totalCount;
  const [helpOpen, setHelpOpen] = useState(false);
  const helpAnchorRef = useRef<HTMLDivElement | null>(null);
  const m = useMotion();

  useEffect(() => {
    if (!helpOpen) return;
    const handler = (e: MouseEvent) => {
      if (!helpAnchorRef.current?.contains(e.target as Node)) {
        setHelpOpen(false);
      }
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [helpOpen]);

  return (
    <div className="px-6 pt-3 pb-2 border-b border-[var(--color-border)] bg-[var(--color-bg)] relative">
      {/* Search input row */}
      <div className="relative">
        <Search
          size={14}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-dim)] pointer-events-none"
        />
        <input
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Search your library — artist, title, anything…"
          className="w-full pl-9 pr-[260px] py-2 rounded-md
                     bg-[var(--color-surface)]
                     border border-[var(--color-border)]
                     text-[14px] text-[var(--color-text)]
                     placeholder:text-[var(--color-text-dim)]
                     focus:outline-none
                     focus:border-[var(--color-accent)]
                     focus:bg-[var(--color-surface-hi)]
                     transition-colors"
        />

        {/* Count badge — inside the input row, right-aligned. Echoes
            CrateScrape's "27 matches of 31,894 tracks" treatment: the
            big match count in the brand accent (or dimmed when not
            filtering), followed by the total in fine print. */}
        <div
          className="absolute right-9 top-1/2 -translate-y-1/2
                     flex items-baseline gap-1.5 pointer-events-none"
        >
          <span
            className={`tabular font-bold text-[16px] tracking-tight ${
              isFiltering
                ? "text-[var(--color-accent)]"
                : "text-[var(--color-text-dim)]"
            }`}
          >
            {matchingCount.toLocaleString()}
          </span>
          <span
            className={`text-[12px] tracking-[0.12em] uppercase font-semibold ${
              isFiltering
                ? "text-[var(--color-accent)]"
                : "text-[var(--color-text-dim)]"
            }`}
          >
            matches
          </span>
          <span className="text-[11px] text-[var(--color-text-dim)]">
            of <span className="tabular">{totalCount.toLocaleString()}</span>{" "}
            tracks
          </span>
        </div>

        {/* Syntax help button (next to the X clear) */}
        <div
          ref={helpAnchorRef}
          className="absolute right-9 top-1/2 -translate-y-1/2"
          style={{ marginRight: query ? 28 : 0 }}
        >
          <button
            onClick={() => setHelpOpen((v) => !v)}
            className={`w-6 h-6 rounded-full flex items-center justify-center
                        transition-colors
                        ${
                          helpOpen
                            ? "text-[var(--color-accent)] bg-[var(--color-accent)]/12"
                            : "text-[var(--color-text-dim)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)]"
                        }`}
            title="Search syntax help"
          >
            <HelpCircle size={13} />
          </button>
          <AnimatePresence>
            {helpOpen && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={m.tween("quick")}
                className="absolute right-0 top-[calc(100%+6px)] z-30 w-[460px]
                           bg-[var(--color-surface-hi)] border border-[var(--color-border)]
                           rounded-md overflow-hidden
                           shadow-[0_18px_50px_rgba(0,0,0,0.45),0_4px_12px_rgba(0,0,0,0.25)]"
              >
                <div className="px-4 py-2 border-b border-[var(--color-border-quiet)]
                                text-[9.5px] tracking-[0.24em] uppercase
                                text-[var(--color-text-dim)] font-semibold">
                  Search syntax
                </div>
                <div className="py-1 max-h-[380px] overflow-y-auto">
                  {QUERY_SYNTAX_EXAMPLES.map((ex, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        onQueryChange(
                          query.trim()
                            ? query.trim() + " " + ex.example
                            : ex.example,
                        );
                        setHelpOpen(false);
                      }}
                      className="group w-full grid grid-cols-[160px_1fr] items-center
                                  gap-3 px-4 py-1.5 text-left
                                  hover:bg-[var(--color-surface-hi)] transition-colors"
                    >
                      <code
                        className="text-[11.5px] text-[var(--color-accent)] truncate"
                        style={{ fontFamily: "var(--font-mono)" }}
                      >
                        {ex.example}
                      </code>
                      <span className="text-[10.5px] text-[var(--color-text-quiet)] truncate">
                        {ex.meaning}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="px-4 py-2 border-t border-[var(--color-border-quiet)]
                                text-[10px] text-[var(--color-text-dim)]
                                bg-[var(--color-surface-low)]">
                  Click any example to append to the search.
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <AnimatePresence>
          {query && (
            <motion.button
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={m.tween("quick")}
              onClick={() => onQueryChange("")}
              className="absolute right-2 top-1/2 -translate-y-1/2
                         w-6 h-6 rounded-full flex items-center justify-center
                         text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                         hover:bg-[var(--color-surface-hi)] transition-colors"
            >
              <X size={12} />
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* Filter chip rail + drawers — always visible (no scroll-collapse).
          Compact still drives the LibraryHeader summarization above, but
          the filter categories themselves stay pinned so the user can
          adjust filters mid-scroll without scrolling back to the top. */}
      <div className="mt-2.5">
        <FilterChipRail
          filters={filters}
          onFiltersChange={onFiltersChange}
          tracks={tracks}
          onSaveAsCrate={onSaveAsCrate}
        />
      </div>
    </div>
  );
}

export type { FilterState };

/**
 * Inspiration board — curated playlist grid for the Scrape empty state.
 *
 * Stateless: parent owns the active tag filter so the chip row + grid stay
 * in sync with whatever store the surrounding app eventually wires up.
 * Click → fires `onPickPlaylist(spotify_url)`; the parent is expected to
 * shove that URL into the Scrape textarea so the existing auto-scrape
 * effect picks it up. No fetch happens here.
 */
import { useMemo } from "react";
import type { Track } from "../../lib/db";
import {
  getInspirationPlaylists,
  type InspirationPlaylist,
} from "../../lib/inspiration-board";
import { buildLibraryIndex } from "../../lib/inspiration-overlap";
import { InspirationCard } from "../inspiration/InspirationCard";

/** Tag chips split into semantic clusters so the row reads as
 *  "what event / what moment / what vibe" instead of one undifferentiated
 *  pile of 22 chips. Tags here are a subset of CANONICAL_TAGS — adding
 *  a new tag to that list won't surface here until it's also categorized
 *  below. That's intentional: forces a deliberate placement decision. */
const TAG_GROUPS: ReadonlyArray<{ label: string; tags: readonly string[] }> = [
  {
    label: "Event",
    tags: ["wedding", "corporate", "mitzvah", "school", "club"],
  },
  {
    label: "Moment",
    tags: [
      "first-dance",
      "parent-dance",
      "processional",
      "cocktail",
      "dinner",
      "hora",
      "closers",
    ],
  },
  {
    label: "Vibe",
    tags: [
      "throwback",
      "modern",
      "high-energy",
      "chill",
      "hip-hop",
      "rock",
      "rnb",
      "pop",
      "country",
      "latin",
    ],
  },
];

type Props = {
  /** Triggered when the user picks a card. Inspiration view handles
   *  whatever should happen next (peek modal, jump to Scrape, etc.). */
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
  /** Optional tag filter — when set, only playlists matching this tag render. */
  filterTag?: string | null;
  onFilterChange?: (tag: string | null) => void;
  /** Local library, used to compute the "X/Y yours" overlap badge. Pass
   *  [] when the library hasn't loaded yet — the card falls back to the
   *  raw playlist track count. */
  library: Track[];
  /** Bumped by the parent's Refresh button — causes us to re-read
   *  `getInspirationPlaylists()` so runtime-refreshed tracklists show
   *  up immediately. */
  refreshKey?: number;
};

export function InspirationBoard({
  onPickPlaylist,
  filterTag,
  onFilterChange,
  library,
  refreshKey = 0,
}: Props) {
  const allPlaylists = useMemo(
    () => getInspirationPlaylists(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refreshKey],
  );

  // Library index is memoized on `library` so flipping the tag filter
  // doesn't rebuild the whole Set. With a 10k-row library this takes
  // ~5ms — cheap, but cheap × many filter flips adds up.
  const libIndex = useMemo(() => buildLibraryIndex(library), [library]);

  const visible = useMemo(() => {
    if (!filterTag) return allPlaylists;
    return allPlaylists.filter((p) => p.tags.includes(filterTag));
  }, [allPlaylists, filterTag]);

  const handleChipClick = (tag: string | null) => {
    if (!onFilterChange) return;
    // Click the active chip again → clear.
    if (tag !== null && filterTag === tag) {
      onFilterChange(null);
      return;
    }
    onFilterChange(tag);
  };

  return (
    <section className="space-y-4">
      {/* Tag chip groups — each row has a quiet label + its chips, so
          22 tags don't read as one undifferentiated pile. "All" sits
          alone on top as the reset. */}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-1.5">
          <TagChip
            label="All"
            active={!filterTag}
            onClick={() => handleChipClick(null)}
          />
        </div>
        {TAG_GROUPS.map((group) => (
          <div
            key={group.label}
            className="flex items-center flex-wrap gap-x-3 gap-y-1.5"
          >
            <span className="text-[9px] tracking-[0.28em] uppercase text-[var(--color-text-dim)] font-semibold w-[60px] shrink-0">
              {group.label}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {group.tags.map((tag) => (
                <TagChip
                  key={tag}
                  label={tag}
                  active={filterTag === tag}
                  onClick={() => handleChipClick(tag)}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Card grid */}
      {visible.length === 0 ? (
        <div
          className="rounded-md border border-dashed border-[var(--color-border)]
                     px-4 py-8 text-center text-[12px] text-[var(--color-text-dim)]"
        >
          No inspiration playlists tagged{" "}
          <span className="text-[var(--color-text-quiet)]">{filterTag}</span>{" "}
          yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {visible.map((p, i) => (
            <InspirationCard
              key={p.id}
              playlist={p}
              index={i}
              libIndex={libIndex}
              onClick={() => onPickPlaylist(p)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

// ─── tag chip ───────────────────────────────────────────────────────────────

function TagChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`px-2.5 py-1 rounded-full text-[10.5px] tracking-[0.16em] uppercase
                  font-semibold transition-colors
                  ${
                    active
                      ? "bg-[var(--color-accent)] text-[var(--color-bg)] border border-[var(--color-accent)]"
                      : "border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-dim)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)]"
                  }`}
    >
      {label}
    </button>
  );
}


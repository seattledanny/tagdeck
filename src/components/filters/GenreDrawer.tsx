import { useMemo } from "react";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { BUCKET_ORDER, bucketForGenre } from "../../lib/genres";
import type { Track } from "../../lib/db";
import { useMotion } from "../../hooks/useMotion";

type Props = {
  /** All tracks (unfiltered) — used to compute per-bucket counts. */
  tracks: Track[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  onClose: () => void;
};

export function GenreDrawer({ tracks, selected, onChange, onClose }: Props) {
  const m = useMotion();
  // Per-bucket count, computed once per tracks-list mutation. ~30K rows
  // × 1 lowercase + ~20-needle scan ≈ a few ms, well within frame budget.
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tracks) {
      const b = bucketForGenre(t.genre);
      m.set(b, (m.get(b) ?? 0) + 1);
    }
    return m;
  }, [tracks]);

  // Only show buckets that have ≥1 track in this library — keeps the
  // drawer honest. (A library with no jazz shouldn't show a Jazz chip.)
  const buckets = BUCKET_ORDER.filter((b) => (counts.get(b) ?? 0) > 0);

  const toggle = (b: string) => {
    const next = new Set(selected);
    if (next.has(b)) next.delete(b);
    else next.add(b);
    onChange(next);
  };

  return (
    <motion.div variants={m.stagger.container} initial="hidden" animate="visible" className="flex flex-wrap items-center gap-1.5">
      <span
        className="text-[10px] tracking-[0.22em] uppercase
                   text-[var(--color-text-dim)] font-semibold"
      >
        Genre
      </span>
      <button
        onClick={onClose}
        className="w-5 h-5 rounded-full flex items-center justify-center
                   text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                   hover:bg-[var(--color-surface-hi)] transition-colors mr-1"
        aria-label="Close Genre drawer"
      >
        <X size={11} />
      </button>

      {buckets.map((b) => {
        const active = selected.has(b);
        const count = counts.get(b) ?? 0;
        return (
          <motion.button
            key={b}
            variants={m.stagger.item}
            whileTap={{ scale: 0.96 }}
            onClick={() => toggle(b)}
            className={`shrink-0 relative px-3 py-1.5 rounded-md text-[12px] tracking-wide
                        font-medium transition-colors
                        flex items-center gap-2
                        ${
                          active
                            ? "bg-[var(--color-accent)] text-[var(--color-bg)] border border-transparent"
                            : "bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]"
                        }`}
          >
            <span>{b}</span>
            <span
              className={`tabular text-[10px] font-semibold ${
                active
                  ? "text-[var(--color-bg)] opacity-70"
                  : "text-[var(--color-text-dim)]"
              }`}
            >
              {count.toLocaleString()}
            </span>
          </motion.button>
        );
      })}
    </motion.div>
  );
}

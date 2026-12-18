import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { Check, X } from "lucide-react";
import { BPM_BUCKETS } from "../../lib/colors";
import { useMotion } from "../../hooks/useMotion";

type Props = {
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  onClose: () => void;
};

/** Custom BPM ranges piggyback on the same Set<string> the bucket pills
 * use — stored as `custom:120-140`. Only one custom range may be active
 * at a time. `bpmMatchesAny` in App.tsx parses this prefix. */
const CUSTOM_PREFIX = "custom:";

function parseCustom(label: string): [number, number] | null {
  if (!label.startsWith(CUSTOM_PREFIX)) return null;
  const m = label.slice(CUSTOM_PREFIX.length).match(/^(\d+)-(\d+)$/);
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2], 10)];
}

function findCustomLabel(selected: Set<string>): string | null {
  for (const l of selected) if (l.startsWith(CUSTOM_PREFIX)) return l;
  return null;
}

export function BpmDrawer({ selected, onChange, onClose }: Props) {
  const m = useMotion();
  const customLabel = findCustomLabel(selected);
  const customRange = customLabel ? parseCustom(customLabel) : null;
  const [minStr, setMinStr] = useState(
    customRange ? String(customRange[0]) : "",
  );
  const [maxStr, setMaxStr] = useState(
    customRange ? String(customRange[1]) : "",
  );

  useEffect(() => {
    if (customRange) {
      setMinStr(String(customRange[0]));
      setMaxStr(String(customRange[1]));
    }
  }, [customLabel]);

  const minN = parseInt(minStr, 10);
  const maxN = parseInt(maxStr, 10);
  const applyValid =
    Number.isFinite(minN) && Number.isFinite(maxN) && minN <= maxN;

  const apply = () => {
    if (!applyValid) return;
    const next = new Set(selected);
    for (const l of [...next]) if (l.startsWith(CUSTOM_PREFIX)) next.delete(l);
    next.add(`${CUSTOM_PREFIX}${minN}-${maxN}`);
    onChange(next);
  };

  const clearCustom = () => {
    const next = new Set(selected);
    for (const l of [...next]) if (l.startsWith(CUSTOM_PREFIX)) next.delete(l);
    onChange(next);
    setMinStr("");
    setMaxStr("");
  };

  return (
    <motion.div variants={m.stagger.container} initial="hidden" animate="visible" className="flex flex-nowrap items-center gap-1.5 overflow-x-auto">
      <span
        className="text-[10px] tracking-[0.22em] uppercase
                   text-[var(--color-text-dim)] font-semibold"
      >
        BPM
      </span>
      <button
        onClick={onClose}
        className="w-5 h-5 rounded-full flex items-center justify-center
                   text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                   hover:bg-[var(--color-surface-hi)] transition-colors mr-1"
        aria-label="Close BPM drawer"
      >
        <X size={11} />
      </button>

      {BPM_BUCKETS.map((b) => {
        const active = selected.has(b.label);
        return (
          <motion.button
            key={b.label}
            variants={m.stagger.item}
            whileTap={{ scale: 0.94 }}
            onClick={() => {
              const next = new Set(selected);
              if (active) next.delete(b.label);
              else next.add(b.label);
              onChange(next);
            }}
            className={`shrink-0 px-3 py-1.5 rounded-md text-[12px] tracking-wide
                        tabular transition-colors
                        ${
                          active
                            ? "bg-[var(--color-accent)] text-[var(--color-bg)] border border-transparent"
                            : "bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]"
                        }`}
          >
            {b.label}
          </motion.button>
        );
      })}

      {/* Custom range — kept as one shrink-0 cluster so the Apply button
          can never wrap to a second line. Participates in the stagger
          as one item so the cluster fades in with the bucket pills
          instead of popping in at full opacity. */}
      <motion.div variants={m.stagger.item} className="flex items-center gap-1.5 shrink-0">
        <div className="w-px h-5 bg-[var(--color-border)]" />
        <span
          className="text-[10px] tracking-[0.22em] uppercase
                     text-[var(--color-text-dim)] font-semibold mr-0.5"
        >
          Custom
        </span>
        <input
          type="number"
          value={minStr}
          onChange={(e) => setMinStr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") apply();
          }}
          placeholder="min"
          aria-label="Custom BPM minimum"
          className="w-14 px-2 py-1 rounded-md text-[12px] tabular text-center
                     bg-[var(--color-surface)] border border-[var(--color-border)]
                     text-[var(--color-text)] placeholder:text-[var(--color-text-dim)]
                     focus:outline-none focus:border-[var(--color-accent-quiet)]
                     [appearance:textfield]
                     [&::-webkit-outer-spin-button]:appearance-none
                     [&::-webkit-outer-spin-button]:m-0
                     [&::-webkit-inner-spin-button]:appearance-none
                     [&::-webkit-inner-spin-button]:m-0"
        />
        <span className="text-[var(--color-text-dim)] text-[12px]">–</span>
        <input
          type="number"
          value={maxStr}
          onChange={(e) => setMaxStr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") apply();
          }}
          placeholder="max"
          aria-label="Custom BPM maximum"
          className="w-14 px-2 py-1 rounded-md text-[12px] tabular text-center
                     bg-[var(--color-surface)] border border-[var(--color-border)]
                     text-[var(--color-text)] placeholder:text-[var(--color-text-dim)]
                     focus:outline-none focus:border-[var(--color-accent-quiet)]
                     [appearance:textfield]
                     [&::-webkit-outer-spin-button]:appearance-none
                     [&::-webkit-outer-spin-button]:m-0
                     [&::-webkit-inner-spin-button]:appearance-none
                     [&::-webkit-inner-spin-button]:m-0"
        />
        <motion.button
          whileTap={applyValid ? { scale: 0.94 } : undefined}
          onClick={apply}
          disabled={!applyValid}
          aria-label="Apply custom BPM range"
          title="Apply custom range"
          className="w-7 h-7 rounded-md flex items-center justify-center
                     transition-colors
                     bg-[var(--color-surface)] border border-[var(--color-border)]
                     text-[var(--color-text-quiet)]
                     enabled:hover:text-[var(--color-accent)]
                     enabled:hover:border-[var(--color-accent-quiet)]
                     disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Check size={13} />
        </motion.button>
      </motion.div>

      {customRange && (
        <motion.div
          variants={m.stagger.item}
          className="flex items-center gap-1 rounded-md pl-2 pr-1 py-1
                     text-[12px] tabular font-semibold
                     bg-[var(--color-accent)] text-[var(--color-bg)]"
        >
          <span>
            {customRange[0]}–{customRange[1]}
          </span>
          <button
            onClick={clearCustom}
            aria-label="Clear custom BPM range"
            className="w-4 h-4 rounded-full flex items-center justify-center
                       hover:bg-black/15 transition-colors"
          >
            <X size={10} />
          </button>
        </motion.div>
      )}
    </motion.div>
  );
}

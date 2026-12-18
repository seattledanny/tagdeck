import { motion } from "motion/react";
import { X } from "lucide-react";
import { DECADE_BUCKETS } from "../../lib/colors";
import { useMotion } from "../../hooks/useMotion";

type Props = {
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  onClose: () => void;
};

const ALL_LABELS = [...DECADE_BUCKETS.map((b) => b.label), "Unknown"];

export function DecadeDrawer({ selected, onChange, onClose }: Props) {
  const m = useMotion();
  const toggle = (label: string) => {
    const next = new Set(selected);
    if (next.has(label)) next.delete(label);
    else next.add(label);
    onChange(next);
  };

  return (
    <motion.div variants={m.stagger.container} initial="hidden" animate="visible" className="flex flex-nowrap items-center gap-1.5 overflow-x-auto">
      <span
        className="text-[10px] tracking-[0.22em] uppercase
                   text-[var(--color-text-dim)] font-semibold"
      >
        Decade
      </span>
      <button
        onClick={onClose}
        className="w-5 h-5 rounded-full flex items-center justify-center
                   text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                   hover:bg-[var(--color-surface-hi)] transition-colors mr-1"
        aria-label="Close Decade drawer"
      >
        <X size={11} />
      </button>

      {ALL_LABELS.map((label) => {
        const active = selected.has(label);
        return (
          <motion.button
            key={label}
            variants={m.stagger.item}
            whileTap={{ scale: 0.94 }}
            onClick={() => toggle(label)}
            className={`shrink-0 px-3 py-1.5 rounded-md text-[12px] tracking-wide
                        transition-colors
                        ${
                          active
                            ? "bg-[var(--color-accent)] text-[var(--color-bg)] border border-transparent"
                            : "bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]"
                        }`}
          >
            {label}
          </motion.button>
        );
      })}
    </motion.div>
  );
}

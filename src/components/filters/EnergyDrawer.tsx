import { motion } from "motion/react";
import { X } from "lucide-react";
import { ENERGY_COLORS } from "../../lib/colors";
import { useMotion } from "../../hooks/useMotion";

type Props = {
  selected: Set<number>;
  onChange: (next: Set<number>) => void;
  onClose: () => void;
};

export function EnergyDrawer({ selected, onChange, onClose }: Props) {
  const m = useMotion();
  const toggle = (n: number) => {
    const next = new Set(selected);
    if (next.has(n)) next.delete(n);
    else next.add(n);
    onChange(next);
  };

  return (
    <motion.div variants={m.stagger.container} initial="hidden" animate="visible" className="flex flex-nowrap items-center gap-1.5 overflow-x-auto">
      <span
        className="text-[10px] tracking-[0.22em] uppercase
                   text-[var(--color-text-dim)] font-semibold"
      >
        Energy
      </span>
      <button
        onClick={onClose}
        className="w-5 h-5 rounded-full flex items-center justify-center
                   text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                   hover:bg-[var(--color-surface-hi)] transition-colors mr-1"
        aria-label="Close Energy drawer"
      >
        <X size={11} />
      </button>

      {ENERGY_COLORS.map((color, i) => {
        const n = i + 1;
        const active = selected.has(n);
        return (
          <motion.button
            key={n}
            variants={m.stagger.item}
            whileTap={{ scale: 0.94 }}
            whileHover={{ y: -1 }}
            onClick={() => toggle(n)}
            style={{
              background: color,
              boxShadow: active
                ? `0 0 0 2px var(--color-bg), 0 0 0 4px ${color}, 0 4px 10px rgba(0,0,0,0.4)`
                : "0 1px 2px rgba(0,0,0,0.3)",
            }}
            className="shrink-0 w-[52px] h-[34px] rounded-md flex items-center justify-center
                       text-[13px] font-bold text-[#1a120a] tabular transition-shadow"
          >
            {n}
          </motion.button>
        );
      })}
    </motion.div>
  );
}

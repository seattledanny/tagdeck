import { motion } from "motion/react";
import type { Variants } from "motion/react";
import { X } from "lucide-react";
import {
  CAMELOT_A_ROW,
  CAMELOT_B_ROW,
  CAMELOT_COLORS,
} from "../../lib/colors";
import { useMotion } from "../../hooks/useMotion";

type Props = {
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  onClose: () => void;
};

function KeyChip({
  k,
  active,
  onClick,
  variants,
}: {
  k: string;
  active: boolean;
  onClick: () => void;
  variants?: Variants;
}) {
  const color = CAMELOT_COLORS[k];
  return (
    <motion.button
      variants={variants}
      whileTap={{ scale: 0.93 }}
      whileHover={{ y: -1 }}
      onClick={onClick}
      style={{
        background: color,
        boxShadow: active
          ? `0 0 0 2px var(--color-bg), 0 0 0 4px ${color}, 0 4px 10px rgba(0,0,0,0.4)`
          : "0 1px 2px rgba(0,0,0,0.3)",
      }}
      className={`shrink-0 w-[52px] h-[34px] rounded-md
                  text-[12px] font-bold tabular
                  text-[#1a120a] transition-shadow
                  flex items-center justify-center`}
    >
      {k}
    </motion.button>
  );
}

export function KeyDrawer({ selected, onChange, onClose }: Props) {
  const m = useMotion();
  const toggle = (k: string) => {
    const next = new Set(selected);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    onChange(next);
  };

  return (
    <motion.div variants={m.stagger.container} initial="hidden" animate="visible" className="flex flex-wrap items-center gap-y-1.5 gap-x-1.5">
      <span
        className="text-[10px] tracking-[0.22em] uppercase
                   text-[var(--color-text-dim)] font-semibold"
      >
        Key
      </span>
      <button
        onClick={onClose}
        className="w-5 h-5 rounded-full flex items-center justify-center
                   text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                   hover:bg-[var(--color-surface-hi)] transition-colors mr-1"
        aria-label="Close Key drawer"
      >
        <X size={11} />
      </button>

      {CAMELOT_A_ROW.map((k) => (
        <KeyChip
          key={k}
          k={k}
          active={selected.has(k)}
          onClick={() => toggle(k)}
          variants={m.stagger.item}
        />
      ))}
      {/* Force a wrap break between the A row and the B row so the two
          Camelot rows always render on their own lines, regardless of
          container width. `basis-full` + `h-0` makes this a zero-height
          line-break in a flex-wrap container. */}
      <div aria-hidden className="basis-full h-0" />
      {CAMELOT_B_ROW.map((k) => (
        <KeyChip
          key={k}
          k={k}
          active={selected.has(k)}
          onClick={() => toggle(k)}
          variants={m.stagger.item}
        />
      ))}
    </motion.div>
  );
}

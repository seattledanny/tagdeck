import { motion } from "motion/react";
import type { Variants } from "motion/react";
import { X } from "lucide-react";
import type { Cleanness, EditType } from "./index";
import { useMotion } from "../../hooks/useMotion";

/**
 * Single-line drawer matching the BPM pattern:
 *   EDITS ✕ [Edit][Quick Hit][Short Edit][Remix][Transition] | [Clean][Dirty][None]
 *
 * Type + cleanness chips share one row, separated by a thin vertical
 * divider. Each cluster is independent — typical "narrow my view"
 * semantics, not radio.
 */

type Props = {
  editTypes: Set<EditType>;
  cleanness: Set<Cleanness>;
  onChange: (next: { editTypes: Set<EditType>; cleanness: Set<Cleanness> }) => void;
  onClose: () => void;
};

const TYPE_OPTIONS: Array<{ value: EditType; label: string }> = [
  { value: "edit", label: "Edit" },
  { value: "qh", label: "Quick Hit" },
  { value: "short", label: "Short Edit" },
  { value: "remix", label: "Remix" },
  { value: "transition", label: "Transition" },
];

const CLEAN_OPTIONS: Array<{ value: Cleanness; label: string }> = [
  { value: "clean", label: "Clean" },
  { value: "dirty", label: "Dirty" },
  { value: "none", label: "None" },
];

function Chip({
  label,
  active,
  onClick,
  variants,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  variants?: Variants;
}) {
  return (
    <motion.button
      variants={variants}
      whileTap={{ scale: 0.94 }}
      onClick={onClick}
      className={`shrink-0 px-3 py-1.5 rounded-md text-[12px] tracking-wide font-medium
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
}

export function EditsDrawer({ editTypes, cleanness, onChange, onClose }: Props) {
  const m = useMotion();
  const toggleType = (t: EditType) => {
    const next = new Set(editTypes);
    if (next.has(t)) next.delete(t);
    else next.add(t);
    onChange({ editTypes: next, cleanness });
  };
  const toggleClean = (c: Cleanness) => {
    const next = new Set(cleanness);
    if (next.has(c)) next.delete(c);
    else next.add(c);
    onChange({ editTypes, cleanness: next });
  };

  return (
    <motion.div variants={m.stagger.container} initial="hidden" animate="visible" className="flex flex-nowrap items-center gap-1.5 overflow-x-auto">
      <span
        className="text-[10px] tracking-[0.22em] uppercase
                   text-[var(--color-text-dim)] font-semibold"
      >
        Edits
      </span>
      <button
        onClick={onClose}
        className="w-5 h-5 rounded-full flex items-center justify-center
                   text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                   hover:bg-[var(--color-surface-hi)] transition-colors mr-1"
        aria-label="Close Edits drawer"
      >
        <X size={11} />
      </button>

      {TYPE_OPTIONS.map((o) => (
        <Chip
          key={o.value}
          label={o.label}
          active={editTypes.has(o.value)}
          onClick={() => toggleType(o.value)}
          variants={m.stagger.item}
        />
      ))}

      <div className="w-px h-5 bg-[var(--color-border)] mx-1 shrink-0" />

      {CLEAN_OPTIONS.map((o) => (
        <Chip
          key={o.value}
          label={o.label}
          active={cleanness.has(o.value)}
          onClick={() => toggleClean(o.value)}
          variants={m.stagger.item}
        />
      ))}
    </motion.div>
  );
}

import { motion } from "motion/react";
import { useMotion } from "../hooks/useMotion";

/** Steps of the playlist→crate workflow. Matches CrateScrape:
 *   Scrape → Match → Mix → Crates */
export type WorkflowStep = "scrape" | "match" | "mix" | "crates";

const STEPS: Array<{ id: WorkflowStep; label: string }> = [
  { id: "scrape", label: "Scrape" },
  { id: "match", label: "Match" },
  { id: "mix", label: "Mix" },
  { id: "crates", label: "Crates" },
];

type Props = {
  current: WorkflowStep;
  onChange?: (step: WorkflowStep) => void;
  /** When true, the bar shrinks from ~36px to ~20px and the tracking
   *  tightens. Driven by scroll-position in the view body so the bar
   *  gets out of the way once the user is deep in content. */
  compact?: boolean;
};

/**
 * Workflow progress bar — sticky band under the topbar. UPPERCASE step
 * labels with an animated underline marker that slides between active
 * steps via Framer's layoutId.
 *
 * Implements MASTER-SPEC §20.1.
 */
export function WorkflowBar({ current, onChange, compact = false }: Props) {
  const m = useMotion();
  return (
    <motion.div
      animate={{ height: compact ? 24 : 36 }}
      transition={m.spring.smooth}
      className="flex border-b border-[var(--color-border)] bg-[var(--color-bg)] overflow-hidden"
    >
      {STEPS.map((step) => {
        const isActive = step.id === current;
        return (
          <button
            key={step.id}
            onClick={() => onChange?.(step.id)}
            className={`relative flex-1 text-center font-semibold
                        transition-colors uppercase
                        ${compact ? "text-[8.5px] tracking-[0.18em]" : "text-[10px] tracking-[0.28em]"}
                        ${
                          isActive
                            ? "text-[var(--color-accent)]"
                            : "text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]"
                        }`}
          >
            <span>{step.label}</span>
            {isActive && (
              <motion.div
                layoutId="workflow-underline"
                className="absolute left-4 right-4 bottom-0 h-[2px] bg-[var(--color-accent)] rounded-full"
                transition={m.spring.snappy}
              />
            )}
          </button>
        );
      })}
    </motion.div>
  );
}

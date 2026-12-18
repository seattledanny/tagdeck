import { motion } from "motion/react";
import { useMotion } from "../hooks/useMotion";

/**
 * Wraps a top-level `<main>` view so it fades + rises in when the user
 * navigates to it — the cohesion layer that keeps mode switches from feeling
 * like 8 disconnected screens. Reduced-motion safe via useMotion().
 *
 * Pass `disabled` for the Library anchor view: it should appear instantly,
 * and (critically) it hosts the @tanstack/react-virtual LibraryTable — we
 * never want a transform on an ancestor of the virtualized rows. Every other
 * (non-virtualized) destination view animates in.
 *
 * Renders a real <main> element, so document landmarks are unchanged.
 */
export function ViewTransition({
  className,
  disabled = false,
  children,
}: {
  className?: string;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const m = useMotion();
  return (
    <motion.main
      className={className}
      initial={disabled ? false : { opacity: 0, y: 8 }}
      animate={disabled ? undefined : { opacity: 1, y: 0 }}
      transition={m.tween("base")}
    >
      {children}
    </motion.main>
  );
}

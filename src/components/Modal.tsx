/**
 * Shared modal shell. Owns the overlay + dialog panel and the a11y plumbing
 * every modal needs but used to reinvent (inconsistently):
 *   - role="dialog" + aria-modal + an accessible name
 *   - focus moves into the dialog on open + restores to the trigger on close
 *   - Tab / Shift+Tab are trapped inside the dialog
 *   - Escape + backdrop-click close, both gated by `busy` (so a long op
 *     can't be dismissed mid-flight)
 *
 * Modals pass their existing header/body/footer markup as children — this
 * only standardizes the shell, not the contents.
 */
import { useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import { useMotion } from "../hooks/useMotion";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

type Props = {
  open: boolean;
  onClose: () => void;
  /** Accessible name announced by screen readers. */
  label: string;
  /** When true, Escape + backdrop click won't close (long-running op). */
  busy?: boolean;
  /** Classes for the dialog panel (width / max-height / flex / overflow). */
  className?: string;
  /** Classes for the overlay (vertical alignment + top padding). */
  overlayClassName?: string;
  children: React.ReactNode;
};

export function Modal({
  open,
  onClose,
  label,
  busy = false,
  className = "",
  overlayClassName = "items-start pt-16",
  children,
}: Props) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const m = useMotion();

  // Focus into the dialog on open; restore to the trigger on close.
  useEffect(() => {
    if (!open) return;
    restoreRef.current = (document.activeElement as HTMLElement) ?? null;
    const t = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const first = panel.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? panel).focus();
    }, 30);
    return () => {
      window.clearTimeout(t);
      restoreRef.current?.focus?.();
    };
  }, [open]);

  // Escape (busy-gated) + Tab focus trap. Capture phase so this runs before
  // app-level window shortcuts (Cmd+A / Esc in the library table).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!busy) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
        return;
      }
      if (e.key === "Tab") {
        const panel = panelRef.current;
        if (!panel) return;
        const items = Array.from(
          panel.querySelectorAll<HTMLElement>(FOCUSABLE),
        ).filter((el) => el.offsetParent !== null);
        if (items.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement as HTMLElement;
        if (e.shiftKey && (active === first || !panel.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, busy, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={m.tween("quick")}
          className={`fixed inset-0 z-40 flex justify-center bg-black/45 backdrop-blur-sm ${overlayClassName}`}
          onClick={busy ? undefined : onClose}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            tabIndex={-1}
            initial={{ y: -8, opacity: 0.7 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -8, opacity: 0 }}
            transition={m.spring.smooth}
            onClick={(e) => e.stopPropagation()}
            className={`bg-[var(--color-surface)] border border-[var(--color-border)]
                        rounded-xl shadow-2xl overflow-hidden outline-none ${className}`}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

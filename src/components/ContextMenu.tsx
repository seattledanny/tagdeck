/**
 * Reusable themed right-click menu. Rendered through a portal on
 * `document.body` so it escapes the table's `overflow:hidden` /
 * `contain:strict` clipping, positioned at the cursor with viewport-edge
 * flipping so it never spills off-screen.
 *
 * Driven by a flat `items` list (entries, separators, section headers).
 * Keyboard: ↑/↓ move between enabled entries, Enter/Space activates,
 * Escape closes (captured so it doesn't bubble to host shortcuts).
 *
 * Theming is token-only — surface / border / text / accent-wash / error,
 * so it tracks every Groovix theme automatically.
 */
import { createPortal } from "react-dom";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check } from "lucide-react";
import { useMotion } from "../hooks/useMotion";

export type MenuEntry = {
  kind?: "entry";
  /** Stable id, used as the React key. */
  id: string;
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Render in the error color (delete / destructive). */
  danger?: boolean;
  /** Right-aligned shortcut hint, e.g. "⌘A". */
  hint?: string;
  /** When defined, renders a leading check column (✓ when true) — for
   *  toggle entries like column show/hide. */
  checked?: boolean;
  /** Keep the menu open after selecting (default: close). Use for
   *  multi-toggle checklists so the user can flip several at once. */
  closeOnSelect?: boolean;
};
export type MenuSeparator = { kind: "separator"; id?: string };
export type MenuHeader = { kind: "header"; id?: string; label: string };
export type MenuItem = MenuEntry | MenuSeparator | MenuHeader;

type Props = {
  open: boolean;
  /** Cursor coords (viewport-relative) where the menu should anchor. */
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
  /** Accessible name for the menu. */
  label?: string;
};

const isEntry = (i: MenuItem): i is MenuEntry =>
  i.kind === undefined || i.kind === "entry";

const EDGE = 8; // keep this far from the viewport edge

export function ContextMenu({
  open,
  x,
  y,
  items,
  onClose,
  label = "Context menu",
}: Props) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState({ x, y });
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const m = useMotion();

  // Indices of selectable (enabled entry) items — what arrow-nav walks.
  const enabledIdx = useMemo(
    () =>
      items.reduce<number[]>((acc, item, i) => {
        if (isEntry(item) && !item.disabled) acc.push(i);
        return acc;
      }, []),
    [items],
  );

  // Reset anchor + active item each time the menu (re)opens at a new spot.
  useEffect(() => {
    if (open) {
      setCoords({ x, y });
      setActiveIdx(-1);
    }
  }, [open, x, y]);

  // Clamp into the viewport once we can measure the rendered menu. Runs
  // before paint so there's no visible jump.
  useLayoutEffect(() => {
    if (!open || !menuRef.current) return;
    const r = menuRef.current.getBoundingClientRect();
    let nx = x;
    let ny = y;
    if (nx + r.width > window.innerWidth - EDGE)
      nx = Math.max(EDGE, window.innerWidth - r.width - EDGE);
    if (ny + r.height > window.innerHeight - EDGE)
      ny = Math.max(EDGE, window.innerHeight - r.height - EDGE);
    if (nx !== coords.x || ny !== coords.y) setCoords({ x: nx, y: ny });
    // coords intentionally omitted — we only want this to react to a new
    // open/anchor, not to its own correction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, x, y, items]);

  // Focus the menu container so arrow keys land here immediately.
  useEffect(() => {
    if (open) menuRef.current?.focus();
  }, [open]);

  // Dismiss on outside pointer-down, scroll/resize, or a fresh right-click
  // somewhere else. Deferred a tick so the opening click doesn't self-close.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onScrollOrResize = () => onClose();
    const t = setTimeout(() => {
      window.addEventListener("mousedown", onPointer);
      window.addEventListener("contextmenu", onPointer);
      window.addEventListener("resize", onScrollOrResize);
      window.addEventListener("scroll", onScrollOrResize, true);
    }, 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("contextmenu", onPointer);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open, onClose]);

  const move = useCallback(
    (dir: 1 | -1) => {
      if (enabledIdx.length === 0) return;
      setActiveIdx((cur) => {
        const pos = enabledIdx.indexOf(cur);
        if (pos === -1) return dir === 1 ? enabledIdx[0] : enabledIdx[enabledIdx.length - 1];
        const next = (pos + dir + enabledIdx.length) % enabledIdx.length;
        return enabledIdx[next];
      });
    },
    [enabledIdx],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter" || e.key === " ") {
      const item = items[activeIdx];
      if (item && isEntry(item) && !item.disabled) {
        e.preventDefault();
        item.onSelect();
        if (item.closeOnSelect !== false) onClose();
      }
    }
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          ref={menuRef}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          onKeyDownCapture={onKeyDown}
          initial={{ opacity: 0, scale: 0.96, y: -4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: -4 }}
          transition={{ ...m.spring.snappy, opacity: m.tween("quick") }}
          className="fixed z-[100] min-w-[208px] max-w-[300px] py-1.5
                     rounded-lg border border-[var(--color-border)]
                     bg-[var(--color-surface)] outline-none
                     shadow-[0_18px_50px_rgba(0,0,0,0.55)]"
          style={{ top: coords.y, left: coords.x, transformOrigin: "top left" }}
        >
          {items.map((item, i) => {
            if (item.kind === "separator") {
              return (
                <div
                  key={item.id ?? `sep-${i}`}
                  className="my-1 h-px bg-[var(--color-border-quiet)]"
                  role="separator"
                />
              );
            }
            if (item.kind === "header") {
              return (
                <div
                  key={item.id ?? `hdr-${i}`}
                  className="px-3 pt-1.5 pb-1 text-[9px] tracking-[0.22em]
                             uppercase font-semibold text-[var(--color-text-dim)]"
                >
                  {item.label}
                </div>
              );
            }
            const active = i === activeIdx;
            return (
              <button
                key={item.id}
                role="menuitem"
                aria-disabled={item.disabled || undefined}
                disabled={item.disabled}
                onMouseEnter={() => !item.disabled && setActiveIdx(i)}
                onClick={() => {
                  if (item.disabled) return;
                  item.onSelect();
                  if (item.closeOnSelect !== false) onClose();
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-left
                            text-[12.5px] transition-colors
                            ${
                              item.disabled
                                ? "text-[var(--color-text-dim)] opacity-50 cursor-default"
                                : item.danger
                                ? `text-[var(--color-error)] ${active ? "bg-[rgba(var(--color-error-rgb),0.12)]" : "hover:bg-[rgba(var(--color-error-rgb),0.10)]"}`
                                : `text-[var(--color-text-quiet)] hover:text-[var(--color-text)] ${active ? "bg-[rgba(var(--color-accent-rgb),0.12)] text-[var(--color-text)]" : ""}`
                            }`}
              >
                {item.checked !== undefined && (
                  <span className="shrink-0 w-3.5 flex items-center justify-center text-[var(--color-accent)]">
                    {item.checked ? <Check size={13} /> : null}
                  </span>
                )}
                {item.icon && (
                  <span
                    className={`shrink-0 flex items-center justify-center w-4 ${
                      item.danger
                        ? "text-[var(--color-error)]"
                        : active
                        ? "text-[var(--color-accent)]"
                        : "text-[var(--color-text-dim)]"
                    }`}
                  >
                    {item.icon}
                  </span>
                )}
                <span className="flex-1 truncate">{item.label}</span>
                {item.hint && (
                  <span className="shrink-0 text-[10px] tabular text-[var(--color-text-dim)]">
                    {item.hint}
                  </span>
                )}
              </button>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

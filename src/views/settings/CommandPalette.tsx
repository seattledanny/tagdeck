/**
 * Cmd+K command palette. Modal overlay with a search field + filterable
 * command list. Themes show as a section near the top so the eyeball-
 * level "I want to switch palette" use case is one keystroke away.
 *
 * Owns its own keyboard focus management — `useEffect` traps Tab inside
 * the modal and ESC closes.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "../../components/Modal";
import { Palette, Settings, Search, Workflow } from "lucide-react";
import { THEMES, applyTheme, type ThemeName } from "../../lib/themes";

export type Command = {
  id: string;
  label: string;
  hint?: string;
  group: "theme" | "navigate" | "action";
  icon?: React.ReactNode;
  run: () => void;
};

// Stable group ordering + headers for the palette list.
const GROUP_RANK: Record<Command["group"], number> = {
  navigate: 0,
  action: 1,
  theme: 2,
};
const GROUP_LABEL: Record<Command["group"], string> = {
  navigate: "Go to",
  action: "Actions",
  theme: "Theme",
};

type Props = {
  open: boolean;
  onClose: () => void;
  /** Commands the host injects (navigation, etc). Theme commands are
   *  appended automatically. */
  extra?: Command[];
  /** Current theme — used to render an active dot. */
  currentTheme?: ThemeName;
  onThemeChange?: (name: ThemeName) => void;
};

export function CommandPalette({
  open,
  onClose,
  extra = [],
  currentTheme,
  onThemeChange,
}: Props) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Theme-switch commands are always available.
  const themeCommands = useMemo<Command[]>(
    () =>
      THEMES.map((t) => ({
        id: `theme:${t.name}`,
        label: `Theme · ${t.label}`,
        hint: t.description,
        group: "theme" as const,
        icon: <Palette size={13} />,
        run: () => {
          applyTheme(t.name);
          onThemeChange?.(t.name);
          onClose();
        },
      })),
    [onClose, onThemeChange],
  );

  const allCommands = useMemo<Command[]>(
    () => [...extra, ...themeCommands],
    [extra, themeCommands],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = !q
      ? allCommands
      : allCommands.filter(
          (c) =>
            c.label.toLowerCase().includes(q) ||
            (c.hint ?? "").toLowerCase().includes(q),
        );
    // Group ordering (Go to → Actions → Theme). Array.sort is stable, so
    // insertion order is preserved within each group. Keeping the list flat
    // (rather than nesting) means arrow-key nav + activeIdx still work.
    return [...matched].sort(
      (a, b) => GROUP_RANK[a.group] - GROUP_RANK[b.group],
    );
  }, [query, allCommands]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      // Escape is handled by the <Modal> shell.
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter") {
        const cmd = filtered[activeIdx];
        if (cmd) {
          e.preventDefault();
          cmd.run();
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, filtered, activeIdx]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      label="Command palette"
      overlayClassName="items-start pt-32"
      className="w-[560px] max-w-[92vw]"
    >
            <div className="flex items-center gap-3 px-4 py-3
                            border-b border-[var(--color-border-quiet)]">
              <Search size={15} className="text-[var(--color-accent)]" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                placeholder="Type a command, theme, or search…"
                className="flex-1 bg-transparent outline-none text-[14px]
                           text-[var(--color-text)]
                           placeholder:text-[var(--color-text-dim)]"
              />
              <kbd className="text-[9.5px] tracking-[0.18em] uppercase
                              text-[var(--color-text-dim)] font-semibold
                              px-1.5 py-0.5 rounded
                              border border-[var(--color-border)]">
                ESC
              </kbd>
            </div>

            <div className="max-h-[420px] overflow-y-auto py-2">
              {filtered.length === 0 ? (
                <div className="px-4 py-6 text-center text-[12px]
                                text-[var(--color-text-dim)] italic">
                  No commands match.
                </div>
              ) : (
                filtered.map((c, i) => {
                  const isActive = i === activeIdx;
                  const isCurrentTheme =
                    c.group === "theme" &&
                    currentTheme &&
                    c.id === `theme:${currentTheme}`;
                  const showHeader = c.group !== filtered[i - 1]?.group;
                  return (
                    <div key={c.id}>
                      {showHeader && (
                        <div className="px-4 pt-3 pb-1 text-[9.5px] tracking-[0.22em]
                                        uppercase font-semibold text-[var(--color-text-dim)]">
                          {GROUP_LABEL[c.group]}
                        </div>
                      )}
                    <button
                      onClick={c.run}
                      onMouseEnter={() => setActiveIdx(i)}
                      className={`w-full grid grid-cols-[28px_1fr_auto] items-center
                                  gap-3 px-4 py-2.5 text-left transition-colors
                                  ${
                                    isActive
                                      ? "bg-[var(--color-accent)]/12"
                                      : "hover:bg-[var(--color-surface-hi)]"
                                  }`}
                    >
                      <span className={
                        isActive
                          ? "text-[var(--color-accent)]"
                          : "text-[var(--color-text-dim)]"
                      }>
                        {c.icon ?? <Workflow size={13} />}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13px] text-[var(--color-text)] truncate">
                          {c.label}
                        </div>
                        {c.hint && (
                          <div className="text-[10.5px] text-[var(--color-text-dim)] truncate">
                            {c.hint}
                          </div>
                        )}
                      </div>
                      {isCurrentTheme && (
                        <span className="text-[9.5px] tracking-[0.2em] uppercase
                                          font-bold text-[var(--color-accent)]">
                          Active
                        </span>
                      )}
                    </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="px-4 py-2 border-t border-[var(--color-border-quiet)]
                            flex items-center gap-3 text-[10px] tracking-[0.18em]
                            uppercase text-[var(--color-text-dim)]">
              <span className="flex items-center gap-1.5">
                <kbd className="px-1 py-0.5 rounded
                                 border border-[var(--color-border)]
                                 text-[9px]">↑↓</kbd>
                Navigate
              </span>
              <span className="flex items-center gap-1.5">
                <kbd className="px-1 py-0.5 rounded
                                 border border-[var(--color-border)]
                                 text-[9px]">↵</kbd>
                Select
              </span>
              <span className="ml-auto flex items-center gap-1.5">
                <Settings size={11} />
                Command palette
              </span>
            </div>
    </Modal>
  );
}

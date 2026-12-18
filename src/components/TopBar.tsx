import { motion } from "motion/react";
import { useMotion } from "../hooks/useMotion";
import {
  BarChart3,
  ChevronDown,
  Copy,
  HardDrive,
  HardDriveDownload,
  History,
  Layers,
  Library,
  Lightbulb,
  Workflow,
} from "lucide-react";

type Mode =
  | "library"
  | "scrape"
  | "inspiration"
  | "crates"
  | "analytics"
  | "duplicates"
  | "drives";

type Props = {
  driveLabel: string;
  trackCount: number;
  /** Last segment of the currently-selected folder, or null when "All
   * folders" is the selection. Shown as a sub-label on the chip. */
  selectedFolderName?: string | null;
  onClick?: () => void;
  isOpen?: boolean;
  /** Active top-level mode. Each pill is exclusive — clicking it sends
   *  the user to that mode (no toggle-off). */
  mode: Mode;
  onModeChange: (mode: Mode) => void;
  /** Opens the edit-history modal. A persistent entry point so undo isn't
   *  buried in the command palette. */
  onOpenHistory?: () => void;
};

export function TopBar({
  driveLabel,
  trackCount,
  selectedFolderName = null,
  onClick,
  isOpen = false,
  mode,
  onModeChange,
  onOpenHistory,
}: Props) {
  const m = useMotion();

  return (
    <header
      className="flex flex-col items-center gap-2 py-3 border-b border-[var(--color-border)]"
      data-tauri-drag-region
    >
      {/* Centered single-line wordmark. pointer-events-none keeps the title
          bar draggable through it. */}
      <div
        className="tracking-tight text-[var(--color-accent)] select-none pointer-events-none"
        style={{ fontFamily: "var(--font-display)", fontSize: "22px" }}
      >
        TAGDECK
      </div>

      {/* Nav cluster, centered just below the wordmark */}
      <div className="flex items-center gap-2">
        {/* ── Library pill ────────────────────────────────────────── */}
        <NavPill
          active={mode === "library"}
          icon={<Library size={13} />}
          label="Library"
          onClick={() => onModeChange("library")}
        />

        {/* ── Scrape pill ────────────────────────────────────────── */}
        <NavPill
          active={mode === "scrape"}
          icon={<Workflow size={13} />}
          label="Scrape"
          onClick={() => onModeChange("scrape")}
        />

        {/* ── Inspiration pill ────────────────────────────────────── */}
        <NavPill
          active={mode === "inspiration"}
          icon={<Lightbulb size={13} />}
          label="Inspiration"
          onClick={() => onModeChange("inspiration")}
        />

        {/* ── Crates pill ─────────────────────────────────────────── */}
        <NavPill
          active={mode === "crates"}
          icon={<Layers size={13} />}
          label="Crates"
          onClick={() => onModeChange("crates")}
        />

        {/* ── Analytics pill ──────────────────────────────────────── */}
        <NavPill
          active={mode === "analytics"}
          icon={<BarChart3 size={13} />}
          label="Analytics"
          onClick={() => onModeChange("analytics")}
        />

        {/* ── Hygiene (duplicates) pill ────────────────────────────── */}
        <NavPill
          active={mode === "duplicates"}
          icon={<Copy size={13} />}
          label="Duplicates"
          onClick={() => onModeChange("duplicates")}
        />

        {/* ── Drives pill ─────────────────────────────────────────── */}
        <NavPill
          active={mode === "drives"}
          icon={<HardDriveDownload size={13} />}
          label="Drives"
          onClick={() => onModeChange("drives")}
        />

        {/* Edit-history — persistent entry point (undo isn't Cmd+K-only). */}
        {onOpenHistory && (
          <motion.button
            whileHover={{ scale: 1.04 }}
            whileTap={{ scale: 0.96 }}
            onClick={onOpenHistory}
            title="Edit history — view & undo changes"
            aria-label="Edit history — view and undo changes"
            className="w-8 h-8 rounded-md flex items-center justify-center
                       border border-[var(--color-border)]
                       text-[var(--color-text-quiet)]
                       hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                       transition-colors"
          >
            <History size={14} />
          </motion.button>
        )}

        {/* Drive + folder selector chip */}
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.98 }}
          onClick={onClick}
          className={`flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-md
                      border bg-[var(--color-surface)]
                      text-[12px] tracking-[0.15em] uppercase
                      text-[var(--color-text-quiet)]
                      transition-colors
                      ${
                        isOpen
                          ? "border-[var(--color-accent)] bg-[var(--color-surface-hi)]"
                          : "border-[var(--color-border)] hover:bg-[var(--color-surface-hi)]"
                      }`}
        >
          <HardDrive size={13} className="text-[var(--color-accent)]" />
          <span className="flex flex-col items-start leading-tight">
            <span className="text-[var(--color-text)]">{driveLabel}</span>
            {selectedFolderName && (
              <span className="text-[9px] tracking-[0.18em] text-[var(--color-accent)] mt-0.5">
                ⤷ {selectedFolderName}
              </span>
            )}
          </span>
          <span className="text-[var(--color-text-dim)] tabular ml-2 mr-1 normal-case tracking-normal">
            {trackCount.toLocaleString()}
          </span>
          <motion.span
            animate={{ rotate: isOpen ? 180 : 0 }}
            transition={m.spring.snappy}
            style={{ display: "inline-flex" }}
          >
            <ChevronDown size={12} className="opacity-60" />
          </motion.span>
        </motion.button>
      </div>
    </header>
  );
}

function NavPill({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  const m = useMotion();
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      aria-pressed={active}
      className={`relative flex items-center gap-2 px-3 py-1.5 rounded-md border
                  text-[11px] tracking-[0.18em] uppercase font-semibold
                  transition-colors
                  ${
                    active
                      ? "border-transparent text-[var(--color-bg)]"
                      : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]"
                  }`}
    >
      {/* Shared-layout highlight that physically slides between pills as the
          active mode changes — same technique as WorkflowBar's underline. */}
      {active && (
        <motion.span
          layoutId="nav-active-pill"
          transition={m.spring.smooth}
          className="absolute inset-0 rounded-md bg-[var(--color-accent)]"
        />
      )}
      <span className="relative z-10 inline-flex">{icon}</span>
      <span className="relative z-10">{label}</span>
    </motion.button>
  );
}

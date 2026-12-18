import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  ChevronRight,
  ImageIcon,
  Plus,
  RotateCw,
  Trash2,
} from "lucide-react";
import { relativeTime } from "../lib/format";
import { ScanBannerSlot, type ScanBannerState } from "./ScanBanner";
import { useMotion } from "../hooks/useMotion";

export type Folder = {
  name: string;
  trackCount: number;
  scannedAt?: number; // unix seconds
  /** Absolute folder path on disk. Optional — when present, shown in
   *  mono under the folder name and used as the rescan target. */
  path?: string;
  /** When false, the folder's tracks are hidden from the searchable
   *  library view. Default true (all folders enabled). */
  enabled?: boolean;
};

export type LibraryHeaderProps = {
  totalTracks: number;
  folders: Folder[];
  onRescanAll?: () => void;
  onOpenSettings?: () => void;
  /** Open the guided Add Drive wizard — pick a drive root, inspect
   *  Serato presence + subfolders, kick scans against the picks. */
  onAddDrive?: () => void;
  /** Open the Serato import wizard — auto-discover Serato libraries,
   *  pick one, mirror its crates into the active drive's library.db. */
  onImportSerato?: () => void;
  onAddFolder?: () => void;
  /** Rescan a single folder. Receives the same Folder object surfaced
   *  in the list — the host uses `folder.path` if present, else
   *  derives from `folder.name`. */
  onRescanFolder?: (folder: Folder) => void;
  /** Drop the folder + every track row under it from the library DB.
   *  Host is expected to confirm with a dialog before invoking. */
  onRemoveFolder?: (folder: Folder) => void;
  /** Nuke the entire library index — every track row, scan history,
   *  cover cache. Host confirms before firing. */
  onResetLibrary?: () => void;
  /** Toggle a folder in/out of the searchable library. The host is
   *  expected to persist the change + re-filter the visible tracks. */
  onToggleFolder?: (folder: Folder, enabled: boolean) => void;
  /** Pinball-wheel scan banner. Null hides the banner. Host owns the
   *  state machine + transition between "scanning" and "complete". */
  scanBanner?: ScanBannerState | null;
  /** Fires when the user clicks the Cancel button in the scan banner.
   *  Host is expected to call the Rust `cancel_scan` command. */
  onCancelScan?: () => void;
  /** When true, scans extract + cache embedded APIC art (plus the
   *  folder.jpg / cover.jpg / front.jpg fallback). Off by default
   *  because covers add real bytes to the per-drive cache. */
  pullCovers?: boolean;
  onPullCoversChange?: (next: boolean) => void;
  /** When true the entire strip collapses to height 0 (scroll-driven
   * minimize). Drives the Safari-URL-bar-style hide/show pattern. */
  compact?: boolean;
};

/** Color-code freshness so stale folders draw the eye. Buckets the user
 *  cares about: fresh (<24h), recent (<7d), stale (≥7d), never. */
function freshnessBadge(scannedAt?: number): {
  label: string;
  variant: "fresh" | "recent" | "stale" | "never";
} {
  if (!scannedAt) return { label: "never", variant: "never" };
  const ageSec = Math.max(0, Date.now() / 1000 - scannedAt);
  const hours = ageSec / 3600;
  if (hours < 24) {
    const h = Math.max(1, Math.round(hours));
    return { label: `${h}h`, variant: "fresh" };
  }
  const days = Math.round(hours / 24);
  if (days < 7) return { label: `${days}d`, variant: "recent" };
  return { label: `${days}d`, variant: "stale" };
}

const BADGE_CLASS: Record<string, string> = {
  fresh:
    "text-[var(--color-success)] bg-[rgba(95,209,144,0.10)] border border-transparent",
  recent:
    "text-[var(--color-text-quiet)] bg-[var(--color-surface-low)] border border-transparent",
  stale:
    "text-[var(--color-accent)] bg-[rgba(232,160,92,0.10)] border border-transparent",
  never:
    "text-[var(--color-error)] bg-[rgba(217,104,104,0.10)] border border-transparent",
};

export function LibraryHeader({
  totalTracks,
  folders,
  onRescanAll,
  onOpenSettings,
  onAddFolder,
  onRescanFolder,
  onRemoveFolder,
  onResetLibrary,
  onAddDrive,
  onImportSerato,
  onToggleFolder,
  scanBanner,
  onCancelScan,
  pullCovers = false,
  onPullCoversChange,
  compact = false,
}: LibraryHeaderProps) {
  const [expanded, setExpanded] = useState(false);
  const fcount = folders.length;
  const m = useMotion();

  return (
    <motion.div
      animate={{
        height: compact ? 0 : "auto",
        opacity: compact ? 0 : 1,
      }}
      transition={{
        height: m.spring.smooth,
        opacity: m.tween("quick"),
      }}
      style={{ overflow: "hidden" }}
      className="border-b border-[var(--color-border)] bg-[var(--color-bg)]"
    >
      <div className="flex items-center justify-between px-6 py-3">
        <button
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 group"
        >
          <motion.span
            animate={{ rotate: expanded ? 90 : 0 }}
            transition={m.spring.snappy}
            className="text-[var(--color-text-dim)] group-hover:text-[var(--color-text-quiet)]"
          >
            <ChevronRight size={13} />
          </motion.span>
          <span className="text-[13px] text-[var(--color-text)] tracking-wide">
            Library
          </span>
          <span className="text-[12px] text-[var(--color-text-dim)]">
            — <span className="tabular">{totalTracks.toLocaleString()}</span>{" "}
            tracks · <span className="tabular">{fcount}</span>{" "}
            folder{fcount === 1 ? "" : "s"}
          </span>
        </button>

        <div className="flex items-center gap-2">
          {onPullCoversChange && (
            <PullCoversToggle
              value={pullCovers}
              onChange={onPullCoversChange}
            />
          )}
          {onAddDrive && (
            <HeaderButton onClick={onAddDrive} accent>
              + Add Drive
            </HeaderButton>
          )}
          {onImportSerato && (
            <HeaderButton onClick={onImportSerato}>Import Serato</HeaderButton>
          )}
          <HeaderButton onClick={onRescanAll}>Rescan All</HeaderButton>
          <HeaderButton onClick={onOpenSettings}>Settings</HeaderButton>
          {onResetLibrary && (
            <HeaderButton onClick={onResetLibrary} danger>
              Reset Library
            </HeaderButton>
          )}
        </div>
      </div>

      <ScanBannerSlot state={scanBanner ?? null} onCancel={onCancelScan} />

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{
              height: m.spring.smooth,
              opacity: m.tween("quick"),
            }}
            className="overflow-hidden"
          >
            <div className="px-6 pb-3 pt-1">
              {folders.length === 0 && !onAddFolder ? (
                <div className="text-[12px] text-[var(--color-text-dim)] italic">
                  No folders registered for this drive yet.
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {folders.map((f) => (
                    <FolderCard
                      key={f.name}
                      folder={f}
                      onRescan={onRescanFolder}
                      onRemove={onRemoveFolder}
                      onToggle={onToggleFolder}
                    />
                  ))}
                  {onAddFolder && <AddFolderCard onClick={onAddFolder} />}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function FolderCard({
  folder,
  onRescan,
  onRemove,
  onToggle,
}: {
  folder: Folder;
  onRescan?: (f: Folder) => void;
  onRemove?: (f: Folder) => void;
  onToggle?: (f: Folder, enabled: boolean) => void;
}) {
  const badge = freshnessBadge(folder.scannedAt);
  const enabled = folder.enabled !== false; // default true
  return (
    <div
      className={`group relative px-3 py-2 rounded-md
                  bg-[var(--color-surface)] border border-[var(--color-border)]
                  min-w-[220px] max-w-[340px] transition-opacity
                  ${enabled ? "" : "opacity-50"}`}
    >
      <div className="flex items-center gap-2">
        {onToggle && (
          <FolderCheckbox
            checked={enabled}
            label={folder.name}
            onChange={(next) => onToggle(folder, next)}
          />
        )}
        <span className="text-[12.5px] text-[var(--color-text)] font-medium truncate flex-1">
          {folder.name}
        </span>
        <span
          className={`shrink-0 text-[9px] tracking-[0.18em] uppercase font-semibold
                      px-1.5 py-[2px] rounded ${BADGE_CLASS[badge.variant]}`}
          title={
            folder.scannedAt
              ? `Last scanned ${relativeTime(folder.scannedAt)}`
              : "Never scanned"
          }
        >
          {badge.label}
        </span>
      </div>
      {folder.path && (
        <div
          className="text-[10px] text-[var(--color-text-dim)] truncate mt-1
                     font-mono"
          title={folder.path}
        >
          {folder.path}
        </div>
      )}
      <div className="text-[10.5px] text-[var(--color-text-dim)] tabular mt-1">
        {folder.trackCount.toLocaleString()} tracks · scanned{" "}
        {relativeTime(folder.scannedAt)}
        {!enabled && (
          <span className="ml-1 text-[var(--color-text-dim)] italic">
            · excluded from search
          </span>
        )}
      </div>

      {/* Hover-only action cluster — top-right corner, quiet at rest. */}
      {(onRescan || onRemove) && (
        <div
          className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100
                     transition-opacity flex items-center gap-1"
        >
          {onRescan && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onRescan(folder);
              }}
              title="Rescan this folder"
              aria-label={`Rescan ${folder.name}`}
              className="w-[22px] h-[22px] rounded
                         bg-[var(--color-surface-hi)] border border-transparent
                         text-[var(--color-text-quiet)]
                         hover:text-[var(--color-accent)] hover:border-[var(--color-border)]
                         flex items-center justify-center transition-colors"
            >
              <RotateCw size={11} />
            </button>
          )}
          {onRemove && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onRemove(folder);
              }}
              title="Remove from library (files on disk are kept)"
              aria-label={`Remove ${folder.name} from library`}
              className="w-[22px] h-[22px] rounded
                         bg-[var(--color-surface-hi)] border border-transparent
                         text-[var(--color-text-quiet)]
                         hover:text-[var(--color-error)] hover:border-[var(--color-error)]
                         flex items-center justify-center transition-colors"
            >
              <Trash2 size={11} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function FolderCheckbox({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      title={
        checked
          ? `Disable — exclude ${label} from search`
          : `Enable — include ${label} in search`
      }
      aria-label={`Toggle ${label}`}
      aria-pressed={checked}
      className={`shrink-0 w-[14px] h-[14px] rounded-[3px] border
                  flex items-center justify-center transition-colors
                  ${
                    checked
                      ? "bg-[var(--color-accent)] border-[var(--color-accent)] text-[var(--color-bg)]"
                      : "bg-transparent border-[var(--color-border)] text-transparent hover:border-[var(--color-accent-quiet)]"
                  }`}
    >
      <Check size={10} strokeWidth={3} />
    </button>
  );
}

function AddFolderCard({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-2 px-3 py-2 rounded-md
                 border border-dashed border-[var(--color-border)]
                 text-[12px] text-[var(--color-text-dim)]
                 hover:text-[var(--color-accent)] hover:border-[var(--color-accent-quiet)]
                 transition-colors min-w-[180px]"
    >
      <span
        className="w-[22px] h-[22px] rounded-full bg-[var(--color-surface-hi)]
                   flex items-center justify-center"
      >
        <Plus size={12} />
      </span>
      <span>Add folder</span>
    </button>
  );
}

function HeaderButton({
  onClick,
  children,
  danger = false,
  accent = false,
}: {
  onClick?: () => void;
  children: React.ReactNode;
  /** Destructive variant — quiet at rest, red border + text on hover.
   *  Pair with a confirm dialog. */
  danger?: boolean;
  /** Primary action variant — solid amber fill, reads as the headline
   *  CTA in the header row. Use sparingly (one per row). */
  accent?: boolean;
}) {
  const variant = accent
    ? "bg-[var(--color-accent)] text-[var(--color-bg)] border-transparent hover:brightness-110"
    : danger
      ? "border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-error)] hover:border-[var(--color-error)]"
      : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]";
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className={`px-3 py-1.5 rounded-md
                  border text-[10px] tracking-[0.22em] uppercase font-semibold
                  transition-colors ${variant}`}
    >
      {children}
    </motion.button>
  );
}

/** Checkbox-style pill in the LibraryHeader action row. When lit, the
 *  next scan extracts + caches cover art (embedded APIC + sibling
 *  folder.jpg/cover.jpg/front.jpg). Same height/typography as the
 *  HeaderButtons so they line up cleanly. */
function PullCoversToggle({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={() => onChange(!value)}
      aria-pressed={value}
      title={
        value
          ? "Scans will extract + cache cover art to the drive"
          : "Cover art extraction is off — scans skip APIC + folder.jpg"
      }
      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md
                  border text-[10px] tracking-[0.22em] uppercase font-semibold
                  transition-colors
                  ${
                    value
                      ? "border-[var(--color-accent)] text-[var(--color-accent)] bg-[rgba(232,160,92,0.08)]"
                      : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]"
                  }`}
    >
      <span
        className={`w-3 h-3 rounded-[3px] border flex items-center justify-center
                    transition-colors
                    ${
                      value
                        ? "bg-[var(--color-accent)] border-[var(--color-accent)] text-[var(--color-bg)]"
                        : "border-[var(--color-border)] text-transparent"
                    }`}
      >
        <Check size={9} strokeWidth={3} />
      </span>
      <ImageIcon size={11} />
      <span>Covers</span>
    </motion.button>
  );
}

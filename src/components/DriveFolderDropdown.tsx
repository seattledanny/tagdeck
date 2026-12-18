import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronRight, Folder, FolderOpen, HardDrive, X } from "lucide-react";
import type { Track } from "../lib/db";
import {
  buildFolderTree,
  sortedChildren,
  type FolderNode,
} from "../lib/folder-tree";
import { listDrives, type Drive } from "../lib/drives";
import { useMotion } from "../hooks/useMotion";

export type DriveFolderDropdownProps = {
  open: boolean;
  onClose: () => void;
  driveLabel: string;
  totalTracks: number;
  tracks: Track[];
  selectedFolderPath: string | null;
  onSelectFolder: (path: string | null) => void;
  /** Switch to a different registered drive. Invoked with the drive's
   *  stable id — a `/Volumes/X` path for new-style drives, the legacy
   *  uuid for pre-refactor libraries. The host (App.tsx) is responsible
   *  for closing the dropdown + reloading the library. Pass undefined
   *  to hide the drive list section entirely. */
  onDriveSwitch?: (idOrPath: string) => void;
  /** Optional positioning anchor — pixel coords of the trigger's
   * bottom-right corner relative to the viewport. */
  anchorRight?: number;
  anchorTop?: number;
};

export function DriveFolderDropdown({
  open,
  onClose,
  driveLabel,
  totalTracks,
  tracks,
  selectedFolderPath,
  onSelectFolder,
  onDriveSwitch,
  anchorRight = 24,
  anchorTop = 60,
}: DriveFolderDropdownProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const m = useMotion();

  // List of registered drives — populated once whenever the popover
  // opens so a newly-mounted drive shows up without a full app reload.
  // Empty array while the read is in-flight; lazy by design (only
  // touches the filesystem when the user actually opens the picker).
  const [drives, setDrives] = useState<Drive[]>([]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listDrives()
      .then((list) => {
        if (!cancelled) setDrives(list);
      })
      .catch(() => {
        if (!cancelled) setDrives([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Escape closes; click outside closes.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onPointer = (e: MouseEvent) => {
      if (!popoverRef.current) return;
      if (popoverRef.current.contains(e.target as Node)) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    // Defer the click handler one tick so the same click that opened
    // the popover doesn't immediately close it.
    const t = setTimeout(() => {
      window.addEventListener("mousedown", onPointer);
    }, 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [open, onClose]);

  // Tree is rebuilt only when the underlying tracks change.
  const tree = useMemo(() => buildFolderTree(tracks), [tracks]);

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* Subtle backdrop click target — mostly here as a click-away
              insurance for tap targets outside the popover. */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={m.tween("quick")}
            className="fixed inset-0 z-40"
            style={{ background: "transparent" }}
          />
          <motion.div
            ref={popoverRef}
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97 }}
            transition={{ ...m.spring.snappy, opacity: m.tween("quick") }}
            className="fixed z-50 w-[360px] max-h-[60vh] flex flex-col
                       rounded-lg border border-[var(--color-border)]
                       bg-[var(--color-surface)] shadow-[0_20px_60px_rgba(0,0,0,0.6)]"
            style={{
              top: anchorTop,
              right: anchorRight,
              transformOrigin: "top right",
            }}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 px-4 py-3
                            border-b border-[var(--color-border)]">
              <div className="flex items-center gap-2 min-w-0">
                <HardDrive
                  size={14}
                  className="text-[var(--color-accent)] shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-[12px] tracking-wide text-[var(--color-text)] truncate">
                    {driveLabel}
                  </div>
                  <div className="text-[10px] tracking-[0.18em] uppercase text-[var(--color-text-dim)] tabular">
                    {totalTracks.toLocaleString()} tracks
                  </div>
                </div>
              </div>
              <button
                onClick={onClose}
                className="w-6 h-6 rounded-full flex items-center justify-center
                           text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                           hover:bg-[var(--color-surface-hi)] transition-colors"
              >
                <X size={12} />
              </button>
            </div>

            {/* Drive picker — only shown when the caller wires up a
                switch handler. Listed first because switching drives
                also changes the folder set below. */}
            {onDriveSwitch && drives.length > 0 && (
              <div className="border-b border-[var(--color-border-quiet)] py-1">
                <div className="px-4 pt-2 pb-1 text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
                  Drives
                </div>
                {drives.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => {
                      if (d.isActive) return;
                      onDriveSwitch(d.id);
                    }}
                    className={`w-full flex items-center gap-2 px-4 py-1.5 text-left
                                transition-colors
                                ${
                                  d.isActive
                                    ? "text-[var(--color-text)]"
                                    : "text-[var(--color-text-quiet)] hover:bg-[var(--color-surface-hi)] hover:text-[var(--color-text)] cursor-pointer"
                                }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        d.isActive
                          ? "bg-[var(--color-accent)]"
                          : "bg-[var(--color-border)]"
                      }`}
                    />
                    <HardDrive
                      size={12}
                      className={
                        d.isActive
                          ? "text-[var(--color-accent)]"
                          : "text-[var(--color-text-dim)]"
                      }
                    />
                    <span className="flex-1 text-[12px] truncate">{d.label}</span>
                    {d.isActive && (
                      <span className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-accent)]">
                        Active
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {/* "All folders" reset row */}
            <button
              onClick={() => {
                onSelectFolder(null);
                onClose();
              }}
              className={`flex items-center gap-2 px-4 py-2 text-left
                          border-b border-[var(--color-border-quiet)]
                          transition-colors
                          ${
                            selectedFolderPath === null
                              ? "bg-[var(--color-accent)]/10 text-[var(--color-accent)]"
                              : "text-[var(--color-text-quiet)] hover:bg-[var(--color-surface-hi)] hover:text-[var(--color-text)]"
                          }`}
            >
              <div className="w-4 h-4" />
              <Folder size={13} />
              <span className="flex-1 text-[12px] tracking-wide">
                All folders
              </span>
              <span className="text-[11px] tabular text-[var(--color-text-dim)]">
                {totalTracks.toLocaleString()}
              </span>
            </button>

            {/* Folder tree (scrollable) */}
            <div className="flex-1 overflow-y-auto py-1">
              {sortedChildren(tree).map((child) => (
                <FolderRow
                  key={child.fullPath}
                  node={child}
                  selectedPath={selectedFolderPath}
                  onSelect={(p) => {
                    onSelectFolder(p);
                    onClose();
                  }}
                />
              ))}
              {tree.children.size === 0 && (
                <div className="px-4 py-6 text-[12px] text-[var(--color-text-dim)] italic">
                  No folders visible for this drive yet.
                </div>
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

function FolderRow({
  node,
  selectedPath,
  onSelect,
}: {
  node: FolderNode;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}) {
  // Auto-expand the path that contains the selection so the user
  // doesn't have to re-find their pick after reopening the dropdown.
  const containsSelection =
    selectedPath !== null && selectedPath.startsWith(node.fullPath + "/");
  const isSelf = selectedPath === node.fullPath;
  const [expanded, setExpanded] = useState(containsSelection);
  const m = useMotion();

  // If the selection ever moves into our subtree, expand automatically.
  useEffect(() => {
    if (containsSelection) setExpanded(true);
  }, [containsSelection]);

  const hasChildren = node.children.size > 0;
  const indent = (node.depth - 1) * 14 + 6; // 6px gutter inside the row

  return (
    <>
      <div
        className={`flex items-center gap-1.5 pr-3 text-left
                    transition-colors cursor-default
                    ${
                      isSelf
                        ? "bg-[var(--color-accent)]/12 text-[var(--color-text)]"
                        : "text-[var(--color-text-quiet)] hover:bg-[var(--color-surface-hi)]"
                    }`}
        style={{ paddingLeft: indent }}
      >
        {/* Expand/collapse chevron — only when this folder has children */}
        {hasChildren ? (
          <button
            onClick={() => setExpanded((v) => !v)}
            className="w-5 h-5 flex items-center justify-center
                       text-[var(--color-text-dim)] hover:text-[var(--color-text)]"
            aria-label={expanded ? "Collapse" : "Expand"}
          >
            <motion.span
              animate={{ rotate: expanded ? 90 : 0 }}
              transition={m.spring.snappy}
              style={{ display: "inline-flex" }}
            >
              <ChevronRight size={12} />
            </motion.span>
          </button>
        ) : (
          <div className="w-5 h-5" />
        )}

        {/* Folder name + count — click to filter */}
        <button
          onClick={() => onSelect(node.fullPath)}
          className="flex-1 flex items-center gap-2 py-1.5 min-w-0 text-left"
        >
          {expanded && hasChildren ? (
            <FolderOpen size={13} className="text-[var(--color-accent-quiet)] shrink-0" />
          ) : (
            <Folder size={13} className="text-[var(--color-text-dim)] shrink-0" />
          )}
          <span
            className={`text-[12px] truncate ${
              isSelf
                ? "text-[var(--color-accent)] font-medium"
                : "text-[var(--color-text-quiet)]"
            }`}
          >
            {node.name}
          </span>
          <span className="ml-auto text-[10px] tabular text-[var(--color-text-dim)]">
            {node.trackCount.toLocaleString()}
          </span>
        </button>
      </div>

      <AnimatePresence initial={false}>
        {expanded && hasChildren && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{
              height: m.spring.smooth,
              opacity: m.tween("quick"),
            }}
            style={{ overflow: "hidden" }}
          >
            {sortedChildren(node).map((c) => (
              <FolderRow
                key={c.fullPath}
                node={c}
                selectedPath={selectedPath}
                onSelect={onSelect}
              />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

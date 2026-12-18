import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Copy,
  ExternalLink,
  FolderOpen,
  PanelBottom,
  PanelRight,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import type { Track } from "../lib/db";
import { formatDuration } from "../lib/db";
import { coverUrlForTrack } from "../lib/cover";
import { queueFieldEdit, type FieldName } from "../lib/bulk-edit";
import {
  ENERGY_COLORS,
  getBpmColor,
  getEnergyColor,
  getKeyColor,
} from "../lib/colors";
import {
  addTagToTrack,
  createTag,
  deterministicColor,
  listAllTags,
  loadTagsForTrack,
  removeTagFromTrack,
  type Tag,
} from "../lib/tags";
import { computeReputation, type TrackReputation } from "../lib/reputation";
import {
  listHistory,
  revertBatch,
  type HistoryBatch,
} from "../lib/edit-history";
import { revealInFinder } from "../lib/reveal";
import { formatBytes } from "../lib/format";
import { useMotion } from "../hooks/useMotion";
import { Send } from "lucide-react";
import { ProcessingBreakdown } from "./ProcessedBadge";
import { queueSend, type SendTarget } from "../lib/send-queue";
import { computeProcessing, getAssumeLegacyClean } from "../lib/processing";

export type InspectorPosition = "bottom" | "right";

export type InspectorProps = {
  track: Track | null;
  onClose: () => void;
  /** Called after a field edit is queued so the host can re-pull tracks
   *  (keeps the grid + this panel in sync with the new value). */
  onEdited?: () => void;
  /** Bottom-attached masthead (default) or right-attached sidebar. The
   *  host persists this preference. */
  position?: InspectorPosition;
  /** Flip the dock between bottom and right. Shows as a small icon
   *  button in the inspector header. */
  onTogglePosition?: () => void;
  /** Spawn the inspector as its own macOS window. Shows as the ↗ button
   *  in the inspector header; the host opens a Tauri secondary window. */
  onPopOut?: () => void;
  /** When true, the inspector's header acts as a Tauri drag-region so
   *  the user can move the window by grabbing it. Also reserves room
   *  on the left for the macOS traffic lights (which overlay onto
   *  content when the parent window uses `titleBarStyle: "overlay"`). */
  draggableHeader?: boolean;
};

const PANEL_WIDTH = 360;
const PANEL_HEIGHT_DEFAULT = 240;
const PANEL_HEIGHT_MIN = 140;
/** Inspector header bar height — kept in sync with the `height: 38`
 *  in `headerBar`. Add this to the measured tab content height to get
 *  the panel's total height. */
const HEADER_HEIGHT = 38;
/** Vertical breathing room below the content so the last row of a tab
 *  (e.g. the "8 CUES" badge in Overview) doesn't hug the bottom edge
 *  of the dock. Applied as part of the panel-height calc, AND as
 *  `padding-bottom` on the measured content wrapper so the ResizeObserver
 *  reports the padded height. */
const PANEL_BOTTOM_PADDING = 20;

// Cap the drag at 70% of the window height so the library always has
// room to breathe.
function maxBottomHeight(): number {
  return Math.floor(window.innerHeight * 0.7);
}

export function Inspector({
  track,
  onClose,
  onEdited,
  position = "bottom",
  onTogglePosition,
  onPopOut,
  draggableHeader = false,
}: InspectorProps) {
  const m = useMotion();
  // Escape to close.
  useEffect(() => {
    if (!track) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [track, onClose]);

  const isBottom = position === "bottom";

  /** Currently-active tab, lifted out of InspectorBody. Drives the
   *  auto-size: panel height is computed from the active tab's measured
   *  content height (via ResizeObserver in InspectorBody → handleMeasure).
   *  Each tab gets the size *it* needs — overview is tighter than
   *  reputation than mix partners — and switching between them
   *  smoothly resizes the dock. */
  const [currentTabId, setCurrentTabId] = useState<TabId | null>(null);
  /** Per-tab natural content heights (without the 38px header). Populated
   *  as the user visits each tab. */
  const [tabContentHeights, setTabContentHeights] = useState<
    Map<TabId, number>
  >(new Map());
  /** Transient drag override — when the user manually drags the resize
   *  handle, we apply that height for the *current* tab session only.
   *  Switching tabs clears this and the new tab picks up its measured
   *  size. */
  const [dragOverrideHeight, setDragOverrideHeight] = useState<number | null>(
    null,
  );
  useEffect(() => {
    setDragOverrideHeight(null);
  }, [currentTabId]);

  const handleMeasure = useCallback((tabId: TabId, h: number) => {
    setTabContentHeights((prev) => {
      // Round to the nearest pixel so sub-pixel layout jitter (which
      // ResizeObserver reports faithfully) doesn't churn state.
      const rounded = Math.round(h);
      if (prev.get(tabId) === rounded) return prev;
      const next = new Map(prev);
      next.set(tabId, rounded);
      return next;
    });
  }, []);

  /** Bottom-dock displayed height. Three layers, in priority order:
   *    1. transient drag override (user actively resizing this tab)
   *    2. auto-measurement (ResizeObserver of the active tab's content)
   *    3. PANEL_HEIGHT_DEFAULT fallback (before first measurement)
   *  All clamped to [PANEL_HEIGHT_MIN, 70% viewport]. */
  const displayedHeight = (() => {
    const max = isBottom ? maxBottomHeight() : Number.POSITIVE_INFINITY;
    if (dragOverrideHeight != null) {
      return Math.min(max, Math.max(PANEL_HEIGHT_MIN, dragOverrideHeight));
    }
    const measured =
      currentTabId != null ? tabContentHeights.get(currentTabId) : undefined;
    if (measured != null) {
      const total = measured + HEADER_HEIGHT + PANEL_BOTTOM_PADDING;
      return Math.min(max, Math.max(PANEL_HEIGHT_MIN, total));
    }
    return PANEL_HEIGHT_DEFAULT;
  })();
  // Clamp on window resize so we don't leave the panel too tall after the
  // window shrinks.
  useEffect(() => {
    const onResize = () => {
      const max = maxBottomHeight();
      setDragOverrideHeight((h) => (h != null && h > max ? max : h));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Pointer-event drag for the resize handle. Capturing the pointer means
  // the move/up events keep flowing even if the cursor leaves the handle.
  const dragStartRef = useRef<{ y: number; h: number } | null>(null);
  const onResizeStart = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    // Anchor the drag at the CURRENTLY rendered height — that's what
    // the user is dragging from, even when the auto-expand has pushed
    // it above their saved preference.
    dragStartRef.current = { y: e.clientY, h: displayedHeight };
  };
  const onResizeMove = (e: React.PointerEvent) => {
    const start = dragStartRef.current;
    if (!start) return;
    // Dragging up = bigger panel; dragging down = smaller. The result
    // lives in `dragOverrideHeight` (transient) so it doesn't fight
    // the auto-measurement after a tab change.
    const delta = start.y - e.clientY;
    const max = maxBottomHeight();
    const next = Math.min(max, Math.max(PANEL_HEIGHT_MIN, start.h + delta));
    setDragOverrideHeight(next);
  };
  const onResizeEnd = () => {
    dragStartRef.current = null;
  };

  return (
    <AnimatePresence>
      {track && (
        <motion.aside
          // Re-key on position so a flip animates from the new edge cleanly
          // instead of trying to interpolate between dock states.
          key={`inspector-${position}`}
          initial={
            isBottom
              ? { y: PANEL_HEIGHT_DEFAULT, opacity: 0 }
              : { x: PANEL_WIDTH, opacity: 0 }
          }
          animate={
            isBottom ? { y: 0, opacity: 1 } : { x: 0, opacity: 1 }
          }
          exit={
            isBottom
              ? { y: PANEL_HEIGHT_DEFAULT, opacity: 0 }
              : { x: PANEL_WIDTH, opacity: 0 }
          }
          transition={m.spring.smooth}
          className={
            isBottom
              ? "relative w-full bg-[var(--color-surface)] border-t border-[var(--color-border)] overflow-hidden"
              : "h-full w-full bg-[var(--color-surface)] overflow-y-auto"
          }
          style={
            isBottom
              ? {
                  height: displayedHeight,
                  transition:
                    "height 240ms cubic-bezier(0.16, 1, 0.3, 1)",
                }
              : undefined
          }
        >
          {isBottom && (
            <div
              onPointerDown={onResizeStart}
              onPointerMove={onResizeMove}
              onPointerUp={onResizeEnd}
              onPointerCancel={onResizeEnd}
              aria-label="Resize inspector"
              role="separator"
              className="group absolute top-0 left-0 right-0 h-1.5 cursor-ns-resize z-20"
              style={{ touchAction: "none" }}
            >
              <div
                aria-hidden
                className="mx-auto w-12 h-1 mt-0.5 rounded-full bg-[var(--color-border)] group-hover:bg-[var(--color-accent)] transition-colors"
              />
            </div>
          )}
          <InspectorBody
            track={track}
            onClose={onClose}
            onEdited={onEdited}
            position={position}
            onTogglePosition={onTogglePosition}
            onPopOut={onPopOut}
            onTabChange={setCurrentTabId}
            onMeasureContent={handleMeasure}
            draggableHeader={draggableHeader}
          />
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

const toStr = (v: string | number | null | undefined): string =>
  v == null ? "" : String(v);

function seedDraft(t: Track) {
  return {
    title: toStr(t.title),
    artist: toStr(t.artist),
    album: toStr(t.album),
    year: toStr(t.year),
    genre: toStr(t.genre),
    bpm: toStr(t.bpm),
    key: toStr(t.key),
    comment: toStr(t.comment),
  };
}

// ─── Tabs ──────────────────────────────────────────────────────────────────
// The inspector is always for inspecting the selected song. Each tab shows
// a different aspect of THAT song — not different screens, not visual skins.
// Markers is stubbed for now (we don't parse Serato beatgrid yet); Mix
// Partners' "Last.fm similar" half is also stubbed pending an API key.
const TAB_IDS = [
  "overview",
  "reputation",
  "file",
  "edits",
  "markers",
  "partners",
] as const;
type TabId = (typeof TAB_IDS)[number];
const TAB_LABELS: Record<TabId, string> = {
  overview: "Overview",
  reputation: "Reputation",
  file: "File",
  edits: "Edits",
  markers: "Markers",
  partners: "Mix Partners",
};
const TAB_STORAGE_KEY = (pos: InspectorPosition) =>
  `groovix-tagdeck:inspector-tab:${pos}`;

function readTab(pos: InspectorPosition): TabId {
  try {
    const v = localStorage.getItem(TAB_STORAGE_KEY(pos));
    return (TAB_IDS as readonly string[]).includes(v ?? "")
      ? (v as TabId)
      : "overview";
  } catch {
    return "overview";
  }
}

function InspectorBody({
  track,
  onClose,
  onEdited,
  position,
  onTogglePosition,
  onPopOut,
  onTabChange,
  onMeasureContent,
  draggableHeader = false,
}: {
  track: Track;
  onClose: () => void;
  onEdited?: () => void;
  position: InspectorPosition;
  onTogglePosition?: () => void;
  onPopOut?: () => void;
  /** Called whenever the active tab changes — drives the parent's
   *  per-tab auto-size lookup. */
  onTabChange?: (id: TabId) => void;
  /** Reports the active tab's natural content height (without header)
   *  to the parent so it can resize the dock to fit. Wired to a
   *  ResizeObserver below. */
  onMeasureContent?: (id: TabId, height: number) => void;
  /** Popout mode — make the header bar a Tauri drag-region and pad
   *  the left side to clear the macOS traffic lights. */
  draggableHeader?: boolean;
}) {
  const initials = (track.filename || track.title || "??")
    .replace(/\.[a-z0-9]+$/i, "")
    .slice(0, 2)
    .toUpperCase();

  // Local editable copy — seeded from the track, re-seeded when a different
  // track is inspected. Edits update this immediately (optimistic) and queue
  // a real write through the same pipeline as bulk edits.
  const [draft, setDraft] = useState(() => seedDraft(track));
  const [energy, setEnergy] = useState<number>(track.energy ?? 0);
  useEffect(() => {
    setDraft(seedDraft(track));
    setEnergy(track.energy ?? 0);
  }, [track.path]);

  const save = async (field: FieldName, value: string) => {
    setDraft((d) => ({ ...d, [field]: value }));
    try {
      await queueFieldEdit([track.path], field, value === "" ? null : value, {
        source: "manual",
      });
      onEdited?.();
    } catch {
      /* best-effort; a reload would re-sync the true value */
    }
  };

  const saveEnergy = async (n: number) => {
    setEnergy(n);
    try {
      await queueFieldEdit([track.path], "energy", String(n), {
        source: "manual",
      });
      onEdited?.();
    } catch {
      /* best-effort */
    }
  };

  const bpmNum = parseFloat(draft.bpm);
  const bpmColor = getBpmColor(Number.isNaN(bpmNum) ? null : bpmNum);
  const keyColor = getKeyColor(draft.key);

  const variantChips: string[] = [];
  // Intro folds into DJ Edit — they're treated as the same thing.
  if (track.variant_edit || track.variant_intro) variantChips.push("DJ Edit");
  if (track.variant_clean) variantChips.push("Clean");
  if (track.variant_remix) variantChips.push("Remix");
  if (track.variant_dirty) variantChips.push("Dirty");

  // ── Tabs ──────────────────────────────────────────────────────────────
  // Each dock remembers its own active tab via localStorage.
  const [tabId, setTabId] = useState<TabId>(() => readTab(position));
  useEffect(() => {
    setTabId(readTab(position));
  }, [position]);
  useEffect(() => {
    try {
      localStorage.setItem(TAB_STORAGE_KEY(position), tabId);
    } catch {
      /* ignore */
    }
  }, [tabId, position]);

  // Tell the parent Inspector which tab is active so it can decide
  // whether to auto-expand the bottom dock for tabs that need more
  // room (Reputation + Mix Partners).
  useEffect(() => {
    onTabChange?.(tabId);
  }, [tabId, onTabChange]);

  // Left/right arrows cycle tabs when the user isn't typing.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      )
        return;
      // `[` / `]` cycle the Inspector tabs left/right. Arrows used to
      // do this, but they now belong to the audio scrubber + library
      // selection — bracket keys mirror the JetBrains / VS Code tab
      // convention and don't conflict with anything else in TagDeck.
      if (e.key === "[") {
        e.preventDefault();
        setTabId((id) => {
          const i = TAB_IDS.indexOf(id);
          return TAB_IDS[(i - 1 + TAB_IDS.length) % TAB_IDS.length];
        });
      } else if (e.key === "]") {
        e.preventDefault();
        setTabId((id) => {
          const i = TAB_IDS.indexOf(id);
          return TAB_IDS[(i + 1) % TAB_IDS.length];
        });
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // Header bar: prefix label + tab strip + dock/popout/close icons.
  const headerBar = (
    <div
      // In popout mode the whole bar acts as the window's grab handle.
      // `data-tauri-drag-region="deep"` propagates the drag region to
      // every descendant of the header — buttons auto-block (Tauri
      // treats clickable tags as non-drag), so the tab buttons +
      // close/dock/popout icons keep their click behavior, while every
      // empty pixel + the "Inspector" label drag the window. A bare
      // attribute only matches direct clicks on this element, which
      // doesn't cover the inner flex containers — that's the bug we
      // hit on the first attempt.
      {...(draggableHeader ? { "data-tauri-drag-region": "deep" } : {})}
      className={`flex items-center gap-1 px-3 border-b border-[var(--color-border-quiet)] shrink-0 ${
        draggableHeader ? "cursor-grab active:cursor-grabbing" : ""
      }`}
      style={{ height: 38 }}
    >
      <span className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] font-semibold mr-2 shrink-0 pointer-events-none">
        Inspector
      </span>
      <div className="flex items-center gap-0.5 flex-1 min-w-0 overflow-x-auto">
        {TAB_IDS.map((id) => (
          <button
            key={id}
            onClick={() => setTabId(id)}
            className={`relative px-3 py-2 text-[11px] tracking-[0.12em] uppercase font-semibold rounded-md transition-colors shrink-0 ${
              tabId === id
                ? "text-[var(--color-accent)]"
                : "text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]"
            }`}
          >
            {TAB_LABELS[id]}
            {tabId === id && (
              <span
                className="absolute left-2 right-2 -bottom-px h-0.5 rounded-t bg-[var(--color-accent)]"
                aria-hidden
              />
            )}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {onPopOut && (
          <button
            onClick={onPopOut}
            title="Pop out to its own window"
            aria-label="Pop out inspector"
            className="w-7 h-7 rounded-md flex items-center justify-center text-[var(--color-text-dim)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)] transition-colors"
          >
            <ExternalLink size={13} />
          </button>
        )}
        {onTogglePosition && (
          <button
            onClick={onTogglePosition}
            title={
              position === "bottom" ? "Dock to the side" : "Dock to the bottom"
            }
            aria-label={
              position === "bottom"
                ? "Dock inspector to the side"
                : "Dock inspector to the bottom"
            }
            className="w-7 h-7 rounded-md flex items-center justify-center text-[var(--color-text-dim)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)] transition-colors"
          >
            {position === "bottom" ? (
              <PanelRight size={14} />
            ) : (
              <PanelBottom size={14} />
            )}
          </button>
        )}
        <button
          onClick={onClose}
          aria-label="Close inspector"
          className="w-7 h-7 rounded-md flex items-center justify-center text-[var(--color-text-dim)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)] transition-colors"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );

  // ── Content measurement (for the parent's per-tab auto-size) ──
  // We attach a ref to the inner content wrapper inside `frame()` and
  // watch it with a ResizeObserver. Because the wrapper has no explicit
  // height of its own, its `contentRect.height` is the natural intrinsic
  // height of the tab — even when the visible panel above it is shorter
  // and clips it via `overflow-hidden`. Report that height up to the
  // Inspector, which sets the panel height to fit.
  const measureRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = measureRef.current;
    if (!el || !onMeasureContent) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const h = entry.contentRect.height;
        if (h > 0) onMeasureContent(tabId, h);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [tabId, onMeasureContent]);

  // Wrap any view content with the cycler header. Bottom uses `overflow-hidden`
  // because each view manages its own internal scrolling; right scrolls
  // vertically as a whole.
  const frame = (content: React.ReactNode) => (
    <div className="h-full flex flex-col overflow-hidden">
      {headerBar}
      <div
        className={
          position === "bottom"
            ? "flex-1 min-h-0 overflow-hidden"
            : "flex-1 overflow-y-auto"
        }
      >
        {/* Inner div has no explicit height — its contentRect is the
            tab's natural intrinsic height, reported via ResizeObserver
            so the parent can size the dock to fit each tab. Bottom
            breathing room comes from PANEL_BOTTOM_PADDING in the panel
            height calc — the parent panel ends up taller than this
            div, leaving the gap visible below. */}
        <div ref={measureRef}>{content}</div>
      </div>
    </div>
  );

  // Per-track data + edit handlers passed to every tab.
  const tabCtx: TabCtx = {
    track,
    draft,
    save,
    energy,
    saveEnergy,
    bpmNum,
    bpmColor,
    keyColor,
    variantChips,
    initials,
    position,
    onEdited,
  };

  switch (tabId) {
    case "overview":
      return frame(<OverviewTab ctx={tabCtx} />);
    case "reputation":
      return frame(<ReputationTab ctx={tabCtx} />);
    case "file":
      return frame(<FileTab ctx={tabCtx} />);
    case "edits":
      return frame(<EditsTab ctx={tabCtx} />);
    case "markers":
      return frame(<MarkersTab ctx={tabCtx} />);
    case "partners":
      return frame(<MixPartnersTab ctx={tabCtx} />);
  }
}


// Click-to-edit value. Renders styled text that swaps to an input/textarea
// on click; commits on Enter (⌘↵ for multiline) or blur, cancels on Escape.
// `className` carries the typography so the editor matches the display.
function EditableValue({
  value,
  onCommit,
  placeholder = "—",
  numeric = false,
  multiline = false,
  className = "",
  style,
  ariaLabel,
}: {
  value: string;
  onCommit: (v: string) => void;
  placeholder?: string;
  numeric?: boolean;
  multiline?: boolean;
  className?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(value);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);

  // Keep the buffer in sync with the underlying value when not actively
  // editing (e.g. a different track gets inspected).
  useEffect(() => {
    if (!editing) setVal(value);
  }, [value, editing]);
  useEffect(() => {
    if (editing) {
      const el = ref.current;
      el?.focus();
      el?.select?.();
    }
  }, [editing]);

  const commit = () => {
    setEditing(false);
    if (val.trim() !== value.trim()) onCommit(val.trim());
  };
  const cancel = () => {
    setVal(value);
    setEditing(false);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    // Stop bubbling so Escape doesn't close the inspector and the table's
    // window-level Cmd+A/Esc shortcuts don't fire while editing.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    } else if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      commit();
    }
  };

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        title="Click to edit"
        aria-label={ariaLabel}
        style={style}
        className={`text-left rounded px-1 -mx-1 transition-colors
                    hover:bg-[var(--color-surface-hi)] ${className}`}
      >
        {value ? (
          value
        ) : (
          <span className="italic text-[var(--color-text-dim)]">
            {placeholder}
          </span>
        )}
      </button>
    );
  }

  const shared = `rounded px-1 -mx-1 bg-[var(--color-surface-low)] outline-none
                  ring-1 ring-[var(--color-accent)] ${className}`;
  return multiline ? (
    <textarea
      ref={ref}
      value={val}
      rows={3}
      onChange={(e) => setVal(e.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
      style={style}
      className={`${shared} w-full resize-none`}
    />
  ) : (
    <input
      ref={ref}
      type="text"
      inputMode={numeric ? "decimal" : undefined}
      value={val}
      onChange={(e) => setVal(e.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
      style={style}
      className={shared}
    />
  );
}


// ─── Tags section ──────────────────────────────────────────────────────────
// User-defined free-form tags. Separate from variant chips above (which
// are filename-derived "what is this file" markers). Tags are stored in
// the library DB via lib/tags.ts and persist across sessions.
function TagsSection({ track }: { track: Track }) {
  const [tags, setTags] = useState<Tag[]>([]);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [adding, setAdding] = useState(false);

  // Reload whenever the inspected track changes — paths are unique so
  // they're the only dep we care about.
  useEffect(() => {
    let cancelled = false;
    loadTagsForTrack(track.path)
      .then((t) => {
        if (!cancelled) setTags(t);
      })
      .catch(() => {
        if (!cancelled) setTags([]);
      });
    return () => {
      cancelled = true;
    };
  }, [track.path]);

  const refreshAll = useCallback(async () => {
    try {
      const list = await listAllTags();
      setAllTags(list);
    } catch {
      setAllTags([]);
    }
  }, []);

  const onRemove = useCallback(
    async (tagId: number) => {
      // Optimistic update — the DB call is cheap but we don't want the
      // chip lingering during the SQLite round-trip.
      setTags((prev) => prev.filter((t) => t.id !== tagId));
      try {
        await removeTagFromTrack(track.path, tagId);
      } catch {
        // Re-sync if the write failed.
        const t = await loadTagsForTrack(track.path);
        setTags(t);
      }
    },
    [track.path],
  );

  const onPick = useCallback(
    async (name: string) => {
      const cleaned = name.trim();
      if (!cleaned) return;
      // createTag dedupes on name, so calling it for an existing tag
      // just returns the existing row.
      const tag = await createTag(cleaned);
      await addTagToTrack(track.path, tag.id);
      const fresh = await loadTagsForTrack(track.path);
      setTags(fresh);
      setAdding(false);
    },
    [track.path],
  );

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
          Tags
        </div>
        {!adding && (
          <button
            onClick={() => {
              setAdding(true);
              void refreshAll();
            }}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px]
                       tracking-[0.18em] uppercase font-semibold
                       text-[var(--color-text-dim)] hover:text-[var(--color-accent)]
                       hover:bg-[var(--color-surface-hi)] transition-colors"
            aria-label="Add tag"
          >
            <Plus size={11} />
            Add
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {tags.map((t) => {
          const bg = t.color ?? deterministicColor(t.name);
          return (
            <span
              key={t.id}
              className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md
                         text-[11px] font-semibold text-white"
              style={{ background: bg }}
            >
              <span className="truncate max-w-[140px]">{t.name}</span>
              <button
                onClick={() => onRemove(t.id)}
                className="w-3.5 h-3.5 rounded-full flex items-center justify-center
                           hover:bg-black/30 transition-colors"
                aria-label={`Remove ${t.name}`}
              >
                <X size={9} />
              </button>
            </span>
          );
        })}
        {tags.length === 0 && !adding && (
          <span className="text-[11px] text-[var(--color-text-dim)] italic">
            No tags yet
          </span>
        )}
      </div>

      {adding && (
        <TagCombobox
          allTags={allTags}
          existing={new Set(tags.map((t) => t.id))}
          onPick={onPick}
          onCancel={() => setAdding(false)}
        />
      )}
    </div>
  );
}

// Combobox — typeahead over `allTags`, Enter creates the typed value
// when it doesn't match an existing tag. Filters out tags already on
// the track so the user can't pick a duplicate.
function TagCombobox({
  allTags,
  existing,
  onPick,
  onCancel,
}: {
  allTags: Tag[];
  existing: Set<number>;
  onPick: (name: string) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const [focusIdx, setFocusIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = allTags.filter((t) => !existing.has(t.id));
    if (!q) return pool.slice(0, 8);
    return pool
      .filter((t) => t.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [allTags, existing, query]);

  const exactMatch = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    return allTags.find((t) => t.name.toLowerCase() === q) ?? null;
  }, [allTags, query]);

  // Reset cursor whenever the suggestion list reshapes — otherwise a
  // typed letter could leave focusIdx pointing past the end.
  useEffect(() => {
    setFocusIdx(0);
  }, [query]);

  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (suggestions.length > 0 && focusIdx < suggestions.length) {
        onPick(suggestions[focusIdx].name);
      } else if (query.trim()) {
        onPick(query);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setFocusIdx((i) => Math.min(suggestions.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setFocusIdx((i) => Math.max(0, i - 1));
    }
  };

  return (
    <div className="mt-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-low)] overflow-hidden">
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={handleKey}
        placeholder="Type a tag, Enter to add"
        className="w-full px-2.5 py-1.5 bg-transparent text-[12px]
                   text-[var(--color-text)] placeholder:text-[var(--color-text-dim)]
                   outline-none border-b border-[var(--color-border-quiet)]"
      />
      {suggestions.length > 0 && (
        <div className="max-h-[160px] overflow-y-auto">
          {suggestions.map((s, i) => {
            const bg = s.color ?? deterministicColor(s.name);
            return (
              <button
                key={s.id}
                onClick={() => onPick(s.name)}
                onMouseEnter={() => setFocusIdx(i)}
                className={
                  "w-full flex items-center gap-2 px-2.5 py-1 text-left text-[12px] " +
                  (i === focusIdx
                    ? "bg-[var(--color-surface-hi)] text-[var(--color-text)]"
                    : "text-[var(--color-text-quiet)]")
                }
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ background: bg }}
                />
                <span className="truncate">{s.name}</span>
              </button>
            );
          })}
        </div>
      )}
      {query.trim() && !exactMatch && (
        <button
          onClick={() => onPick(query)}
          className="w-full flex items-center gap-2 px-2.5 py-1 text-left text-[12px]
                     border-t border-[var(--color-border-quiet)]
                     text-[var(--color-accent)] hover:bg-[var(--color-surface-hi)]"
        >
          <Plus size={11} />
          <span className="truncate">Create "{query.trim()}"</span>
        </button>
      )}
    </div>
  );
}


// ─── TabCtx — shared props every tab receives ─────────────────────────────
type TabCtx = {
  track: Track;
  draft: ReturnType<typeof seedDraft>;
  save: (field: FieldName, value: string) => Promise<void>;
  energy: number;
  saveEnergy: (n: number) => Promise<void>;
  bpmNum: number;
  bpmColor: string;
  keyColor: string | null;
  variantChips: string[];
  initials: string;
  position: InspectorPosition;
  onEdited?: () => void;
};

function CoverArt({
  track,
  bpmColor,
  initials,
  initialsFontSize,
  className,
}: {
  track: Track;
  bpmColor: string;
  initials: string;
  initialsFontSize: number;
  className: string;
}) {
  const url = coverUrlForTrack(track);
  // Allow `onError` to fall back to the placeholder if the cached file
  // is missing — happens after drive eject + reattach with a different
  // mount point, for example.
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [url]);
  const showImage = !!url && !failed;
  return (
    <div
      className={`rounded-lg flex items-center justify-center
                  border border-[var(--color-border)] overflow-hidden ${className}`}
      style={
        showImage
          ? { background: "var(--color-surface-low)" }
          : {
              background: `radial-gradient(circle at 30% 30%, ${bpmColor}40, var(--color-surface-low) 70%)`,
            }
      }
    >
      {showImage ? (
        <img
          src={url}
          alt="Album cover"
          loading="lazy"
          decoding="async"
          className="w-full h-full object-cover select-none"
          onError={() => setFailed(true)}
          draggable={false}
        />
      ) : (
        <span
          className="text-[var(--color-text)] opacity-80"
          style={{ fontFamily: "var(--font-display)", fontSize: initialsFontSize }}
        >
          {initials}
        </span>
      )}
    </div>
  );
}

/** Compact Serato badges for the OverviewTab — surfaces the per-track
 *  cue-point count, loop count, and color label that we extract from
 *  the Serato Markers2 GEOB frame during scan. Renders nothing when
 *  the track has no Markers2 data (FLAC/WAV, untouched in Serato). */
function SeratoBadges({ track }: { track: Track }) {
  const cues = track.cue_count ?? 0;
  const loops = track.loop_count ?? 0;
  const color = track.serato_color;
  if (cues === 0 && loops === 0 && color == null) return null;
  const swatch =
    color != null
      ? `#${color.toString(16).padStart(6, "0")}`
      : null;
  return (
    <>
      {cues > 0 && (
        <span
          title={`${cues} Serato cue point${cues === 1 ? "" : "s"}`}
          className="px-1.5 py-0.5 rounded text-[9px] tracking-[0.18em] uppercase font-semibold
                     border border-[var(--color-accent-quiet)] text-[var(--color-accent)]
                     bg-[rgba(232,160,92,0.08)]"
        >
          {cues} Cue{cues === 1 ? "" : "s"}
        </span>
      )}
      {loops > 0 && (
        <span
          title={`${loops} Serato saved loop${loops === 1 ? "" : "s"}`}
          className="px-1.5 py-0.5 rounded text-[9px] tracking-[0.18em] uppercase font-semibold
                     border border-[var(--color-border)] text-[var(--color-text-quiet)]"
        >
          {loops} Loop{loops === 1 ? "" : "s"}
        </span>
      )}
      {swatch && (
        <span
          title={`Serato color ${swatch}`}
          aria-label={`Serato color ${swatch}`}
          className="inline-block w-[14px] h-[14px] rounded-[3px] border border-[var(--color-border)] shrink-0"
          style={{ background: swatch }}
        />
      )}
    </>
  );
}

function OverviewTab({ ctx }: { ctx: TabCtx }) {
  const {
    track,
    draft,
    save,
    energy,
    saveEnergy,
    bpmNum,
    bpmColor,
    keyColor,
    variantChips,
    initials,
    position,
  } = ctx;

  // Copy-to-clipboard for "Title — Artist" (paste-into-Spotify-search shape).
  // Flips the button label to "Copied" briefly so the user gets feedback
  // without us having to plumb a toast through.
  const [copied, setCopied] = useState(false);
  const copyTitleArtist = () => {
    const a = (draft.title || "").trim();
    const b = (draft.artist || "").trim();
    if (!a && !b) return;
    const txt = [a, b].filter(Boolean).join(" — ");
    void navigator.clipboard
      .writeText(txt)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      })
      .catch(() => {
        /* ignore — clipboard may not be available in some contexts */
      });
  };
  const CopyButton = (
    <button
      onClick={copyTitleArtist}
      title="Copy 'Title — Artist'"
      className="flex items-center gap-1 text-[9px] tracking-[0.22em] uppercase font-semibold
                 text-[var(--color-text-dim)] hover:text-[var(--color-accent)]
                 transition-colors mt-1.5 self-start"
    >
      <Copy size={10} />
      {copied ? "Copied" : "Copy"}
    </button>
  );

  if (position === "bottom") {
    return (
      <div className="h-full flex gap-5 px-5 py-4 overflow-hidden">
        {/* Art + title */}
        <div className="flex gap-3 shrink-0 w-[320px] min-w-0">
          <CoverArt
            track={track}
            bpmColor={bpmColor}
            initials={initials}
            initialsFontSize={40}
            className="w-[100px] h-[100px] shrink-0"
          />
          <div className="flex-1 min-w-0 flex flex-col justify-between pr-1">
            <div className="min-w-0">
              <EditableValue
                value={draft.title}
                onCommit={(v) => save("title", v)}
                placeholder="Untitled"
                ariaLabel="Edit title"
                className="block w-full text-[var(--color-text)] leading-tight [font-family:var(--font-serif)] text-[20px] truncate"
              />
              <EditableValue
                value={draft.artist}
                onCommit={(v) => save("artist", v)}
                placeholder="Unknown artist"
                ariaLabel="Edit artist"
                className="block w-full text-[14px] text-[var(--color-text-quiet)] mt-0.5 truncate"
              />
              <div className="flex items-center gap-1 text-[12px] text-[var(--color-text-dim)] mt-0.5 min-w-0">
                <EditableValue
                  value={draft.album}
                  onCommit={(v) => save("album", v)}
                  placeholder="Album"
                  ariaLabel="Edit album"
                  className="text-[12px] text-[var(--color-text-dim)] flex-1 min-w-0 truncate"
                />
                <span aria-hidden>·</span>
                <EditableValue
                  value={draft.year}
                  onCommit={(v) => save("year", v)}
                  placeholder="Year"
                  numeric
                  ariaLabel="Edit year"
                  className="text-[12px] text-[var(--color-text-dim)] w-[48px] tabular shrink-0"
                />
              </div>
              {CopyButton}
            </div>
            <div className="flex flex-wrap gap-1 items-center">
              {variantChips.map((v) => (
                <span
                  key={v}
                  className="px-1.5 py-0.5 rounded text-[9px] tracking-[0.18em] uppercase font-semibold border border-[var(--color-border)] text-[var(--color-text-quiet)]"
                >
                  {v}
                </span>
              ))}
              <SeratoBadges track={track} />
            </div>
          </div>
        </div>

        {/* BPM / Key / Energy — 88px wide BPM tile fits 3-digit values */}
        <div className="flex gap-2 shrink-0 items-start">
          <div className="px-3 py-2 rounded-md bg-[var(--color-surface-low)] w-[88px]">
            <EditableValue
              value={draft.bpm ? String(Math.round(bpmNum) || draft.bpm) : ""}
              onCommit={(v) => save("bpm", v)}
              placeholder="—"
              numeric
              ariaLabel="Edit BPM"
              className="tabular leading-none [font-family:var(--font-display)] text-[28px] w-full"
              style={{ color: bpmColor }}
            />
            <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mt-1">
              BPM
            </div>
          </div>
          <div className="px-3 py-2 rounded-md bg-[var(--color-surface-low)] w-[88px]">
            <EditableValue
              value={draft.key}
              onCommit={(v) => save("key", v)}
              placeholder="—"
              ariaLabel="Edit key"
              className="leading-none [font-family:var(--font-display)] text-[28px] w-full"
              style={{ color: keyColor ?? "var(--color-text-dim)" }}
            />
            <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mt-1">
              Key
            </div>
          </div>
          <div className="px-3 py-2 rounded-md bg-[var(--color-surface-low)] w-[150px] flex flex-col">
            <div className="flex items-center gap-1 mt-1">
              {ENERGY_COLORS.map((c, i) => {
                const idx = i + 1;
                const filled = idx <= energy;
                return (
                  <button
                    key={idx}
                    type="button"
                    aria-label={`Set energy ${idx}`}
                    onClick={() => saveEnergy(idx === energy ? 0 : idx)}
                    className="flex-1 h-3 rounded-sm transition-opacity hover:opacity-90"
                    style={{ background: c, opacity: filled ? 1 : 0.18 }}
                  />
                );
              })}
            </div>
            <div className="flex items-center justify-between mt-2">
              <span className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
                Energy
              </span>
              <span
                className="text-[11px] tabular font-bold"
                style={{ color: getEnergyColor(energy) }}
              >
                {energy ? energy : "—"}
              </span>
            </div>
          </div>
        </div>

        {/* Genre + Comment */}
        <div className="flex-1 min-w-0 flex flex-col gap-2">
          <div>
            <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-0.5">
              Genre
            </div>
            <EditableValue
              value={draft.genre}
              onCommit={(v) => save("genre", v)}
              placeholder="—"
              ariaLabel="Edit genre"
              className="block w-full text-[12px] text-[var(--color-text-quiet)] truncate"
            />
          </div>
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-0.5">
              Comment
            </div>
            <EditableValue
              value={draft.comment}
              onCommit={(v) => save("comment", v)}
              placeholder="Add a comment…"
              multiline
              ariaLabel="Edit comment"
              className="block w-full text-[12px] text-[var(--color-text-quiet)] flex-1"
            />
          </div>
        </div>

        {/* Tags + crate-count summary */}
        <div className="w-[220px] shrink-0 flex flex-col gap-3 min-w-0 overflow-y-auto pr-1">
          <TagsSection track={track} />
          <CrateCountLine track={track} />
        </div>
      </div>
    );
  }

  // Right dock — classic vertical sidebar (also for pop-out window)
  return (
    <div className="p-5 space-y-[18px]">
      <CoverArt
        track={track}
        bpmColor={bpmColor}
        initials={initials}
        initialsFontSize={80}
        className="aspect-square w-full"
      />

      <div>
        <EditableValue
          value={draft.title}
          onCommit={(v) => save("title", v)}
          placeholder="Untitled"
          ariaLabel="Edit title"
          className="block w-full text-[var(--color-text)] leading-tight [font-family:var(--font-serif)] text-[24px]"
        />
        <EditableValue
          value={draft.artist}
          onCommit={(v) => save("artist", v)}
          placeholder="Unknown artist"
          ariaLabel="Edit artist"
          className="block w-full text-[16px] text-[var(--color-text-quiet)] mt-1"
        />
        <div className="flex items-center gap-1 text-[13px] text-[var(--color-text-dim)] mt-1">
          <EditableValue
            value={draft.album}
            onCommit={(v) => save("album", v)}
            placeholder="Album"
            ariaLabel="Edit album"
            className="text-[13px] text-[var(--color-text-dim)] min-w-0 flex-1 truncate"
          />
          <span aria-hidden>·</span>
          <EditableValue
            value={draft.year}
            onCommit={(v) => save("year", v)}
            placeholder="Year"
            numeric
            ariaLabel="Edit year"
            className="text-[13px] text-[var(--color-text-dim)] w-[52px] tabular"
          />
        </div>
        {CopyButton}
      </div>

      {variantChips.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {variantChips.map((v) => (
            <span
              key={v}
              className="px-2 py-0.5 rounded-md text-[10px] tracking-[0.18em] uppercase font-semibold border border-[var(--color-border)] text-[var(--color-text-quiet)]"
            >
              {v}
            </span>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="px-3 py-2 rounded-md bg-[var(--color-surface-low)]">
          <EditableValue
            value={draft.bpm ? String(Math.round(bpmNum) || draft.bpm) : ""}
            onCommit={(v) => save("bpm", v)}
            placeholder="—"
            numeric
            ariaLabel="Edit BPM"
            className="tabular leading-none [font-family:var(--font-display)] text-[36px] w-full"
            style={{ color: bpmColor }}
          />
          <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mt-1">
            BPM
          </div>
        </div>
        <div className="px-3 py-2 rounded-md bg-[var(--color-surface-low)]">
          <EditableValue
            value={draft.key}
            onCommit={(v) => save("key", v)}
            placeholder="—"
            ariaLabel="Edit key"
            className="leading-none [font-family:var(--font-display)] text-[36px] w-full"
            style={{ color: keyColor ?? "var(--color-text-dim)" }}
          />
          <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mt-1">
            Key
          </div>
        </div>
      </div>

      <div>
        <div className="flex items-center gap-1">
          {ENERGY_COLORS.map((c, i) => {
            const idx = i + 1;
            const filled = idx <= energy;
            return (
              <button
                key={idx}
                type="button"
                aria-label={`Set energy ${idx}`}
                onClick={() => saveEnergy(idx === energy ? 0 : idx)}
                className="flex-1 h-2.5 rounded-sm transition-opacity hover:opacity-90"
                style={{ background: c, opacity: filled ? 1 : 0.18 }}
              />
            );
          })}
        </div>
        <div className="flex items-center justify-between mt-1.5">
          <span className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
            Energy
          </span>
          <span
            className="text-[12px] tabular font-bold"
            style={{ color: getEnergyColor(energy) }}
          >
            {energy ? energy : "—"}
          </span>
        </div>
      </div>

      <div>
        <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-0.5">
          Genre
        </div>
        <EditableValue
          value={draft.genre}
          onCommit={(v) => save("genre", v)}
          placeholder="—"
          ariaLabel="Edit genre"
          className="block w-full text-[13px] text-[var(--color-text-quiet)]"
        />
      </div>

      <div>
        <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-1">
          Comment
        </div>
        <EditableValue
          value={draft.comment}
          onCommit={(v) => save("comment", v)}
          placeholder="Add a comment…"
          multiline
          ariaLabel="Edit comment"
          className="block w-full text-[13px] text-[var(--color-text-quiet)]"
        />
      </div>

      <TagsSection track={track} />
      <CrateCountLine track={track} />
      <ProcessingBreakdown track={track} />
      <PipelineActions track={track} />
    </div>
  );
}

// Single-line crate count + future hook for a click-to-expand list. The
// real crate-name lookup (load Serato crates + filter by track path) is a
// follow-up — for v1 we surface the count we already store on tracks.
function CrateCountLine({ track }: { track: Track }) {
  const n = track.crate_count ?? 0;
  return (
    <div className="pt-2 border-t border-[var(--color-border-quiet)]">
      <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-1">
        In crates
      </div>
      <div className="text-[12px] text-[var(--color-text-quiet)]">
        {n === 0 ? (
          <span className="italic text-[var(--color-text-dim)]">
            Not in any crate
          </span>
        ) : (
          <>
            <span className="tabular text-[var(--color-text)]">{n}</span>{" "}
            {n === 1 ? "crate" : "crates"}
          </>
        )}
      </div>
    </div>
  );
}

// ─── Pipeline hand-off (Send to ReadySet / MixStem) ─────────────────────────
// Writes intent into the shared library.db `send_queue` table (see
// lib/send-queue.ts). MixStem is a "creation" step, so we hint when the
// source isn't Processed yet — but never block; the DJ decides.
function PipelineActions({ track }: { track: Track }) {
  const [status, setStatus] = useState<string | null>(null);
  const processed = computeProcessing(track, {
    assumeLegacyClean: getAssumeLegacyClean(),
  }).processed;

  const send = async (target: SendTarget) => {
    const label = target === "readyset" ? "ReadySet" : "MixStem";
    try {
      const res = await queueSend([track.path], target);
      setStatus(
        res.queued > 0 ? `Queued for ${label}` : `Already queued for ${label}`,
      );
    } catch {
      setStatus(`Plug in the drive to send to ${label}`);
    }
    setTimeout(() => setStatus(null), 2600);
  };

  return (
    <div className="pt-2 border-t border-[var(--color-border-quiet)]">
      <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-1.5">
        Send to
      </div>
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => void send("readyset")}
          title="Queue for ReadySet (prep: Platinum-Notes match + cues)"
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                     border border-[var(--color-border)]
                     text-[10px] tracking-[0.18em] uppercase font-semibold
                     text-[var(--color-text-quiet)]
                     hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                     transition-colors"
        >
          <Send size={11} /> ReadySet
        </button>
        <button
          onClick={() => void send("mixstem")}
          title={
            processed
              ? "Queue for MixStem (create: edits / re-drum / stems)"
              : "MixStem prefers Processed source — sending anyway is fine"
          }
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                     text-[10px] tracking-[0.18em] uppercase font-semibold
                     transition-colors border
                     ${
                       processed
                         ? "border-[var(--color-accent-quiet)] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/12"
                         : "border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]"
                     }`}
        >
          <Send size={11} /> MixStem
        </button>
      </div>
      {!processed && (
        <div className="text-[10px] text-[var(--color-text-dim)] mt-1 italic">
          Not Processed yet — MixStem works best on prepped tracks.
        </div>
      )}
      {status && (
        <div className="text-[10px] text-[var(--color-success)] mt-1 tracking-[0.14em] uppercase font-semibold">
          {status}
        </div>
      )}
    </div>
  );
}

// ─── Reputation tab ────────────────────────────────────────────────────────
function ReputationTab({ ctx }: { ctx: TabCtx }) {
  return <ReputationDashboard track={ctx.track} />;
}

// ─── Stats-dashboard layout for the Reputation tab ─────────────────────────
// Three-column hero grid. Big play count + first/last seen on the left,
// a CSS-conic event-mix donut in the middle, set-position badge on the
// right. The dock auto-expands to fit (see useAutoExpandedDockHeight).

const EVENT_COLORS: Record<string, string> = {
  wedding: "#f4a4c4",
  club: "var(--color-accent)",
  corporate: "#5fd190",
  private: "#d9a868",
  other: "var(--color-text-dim)",
};

function fmtUnixDate(unix: number | null | undefined): string {
  if (!unix) return "—";
  const d = new Date(unix * 1000);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function buildConicGradient(
  entries: Array<[string, number]>,
  total: number,
): string {
  if (total <= 0) {
    return "var(--color-surface-hi)";
  }
  const stops: string[] = [];
  let cumulative = 0;
  for (const [type, count] of entries) {
    const start = (cumulative / total) * 100;
    cumulative += count;
    const end = (cumulative / total) * 100;
    const color = EVENT_COLORS[type] ?? EVENT_COLORS.other;
    stops.push(`${color} ${start}% ${end}%`);
  }
  return `conic-gradient(${stops.join(", ")})`;
}

function ReputationDashboard({ track }: { track: Track }) {
  const [rep, setRep] = useState<TrackReputation | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    computeReputation(track.path).then((r) => {
      if (!cancelled) {
        setRep(r);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [track.path]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center
                      text-[11px] tracking-[0.18em] uppercase
                      text-[var(--color-text-dim)]">
        Loading reputation…
      </div>
    );
  }
  if (!rep || (rep.play_count === 0 && rep.rating_count === 0)) {
    return (
      <div className="h-full flex items-center justify-center px-8 text-center">
        <div className="max-w-md">
          <div className="text-[10px] tracking-[0.22em] uppercase
                          text-[var(--color-text-dim)] mb-2">
            No reputation yet
          </div>
          <div className="text-[13px] text-[var(--color-text-quiet)]">
            Import Serato history + rate a few gigs to fill this in. The Drives
            tab has a "Re-sync Serato now" action.
          </div>
        </div>
      </div>
    );
  }

  const eventEntries = Object.entries(rep.event_type_histogram).sort(
    (a, b) => (b[1] ?? 0) - (a[1] ?? 0),
  ) as Array<[string, number]>;
  const eventTotal = eventEntries.reduce((s, [, n]) => s + n, 0);
  const donutGradient = buildConicGradient(eventEntries, eventTotal);

  const ratingFull = rep.avg_rating ? Math.round(rep.avg_rating) : 0;
  const positionPct =
    rep.avg_position_in_set != null
      ? Math.max(2, Math.min(98, (rep.avg_position_in_set / 35) * 100))
      : 0;
  const positionPhase =
    rep.avg_position_in_set == null
      ? "—"
      : rep.avg_position_in_set < 8
        ? "Warm-up · cocktails"
        : rep.avg_position_in_set < 16
          ? "Dinner · early floor"
          : rep.avg_position_in_set < 24
            ? "After dinner · peak hour"
            : "Closing stretch";

  return (
    <div
      className="h-full p-5 grid gap-6 overflow-hidden"
      style={{ gridTemplateColumns: "1fr 1.4fr 1fr" }}
    >
      {/* Column 1 — Hero play count + first/last + rating */}
      <div className="flex flex-col justify-center min-w-0">
        <div
          className="text-[var(--color-accent)] leading-none"
          style={{ fontFamily: "var(--font-display)", fontSize: 64 }}
        >
          {rep.play_count}
        </div>
        <div className="text-[10px] tracking-[0.22em] uppercase
                        text-[var(--color-text-dim)] mt-1">
          Total plays
        </div>
        <div className="text-[12px] text-[var(--color-text-quiet)] mt-3 truncate">
          First {fmtUnixDate(rep.first_played_unix)} · last{" "}
          {fmtUnixDate(rep.last_played_unix)}
        </div>
        <div className="flex items-center gap-1 mt-2 text-[17px] text-[var(--color-accent)]">
          {[1, 2, 3, 4, 5].map((i) => (
            <span key={i} className={i <= ratingFull ? "" : "text-[var(--color-text-dim)]"}>
              ★
            </span>
          ))}
          <span className="text-[11px] text-[var(--color-text-dim)] ml-2">
            {rep.avg_rating != null
              ? `${rep.avg_rating.toFixed(1)} · ${rep.rating_count} rating${rep.rating_count === 1 ? "" : "s"}`
              : "no ratings yet"}
          </span>
        </div>
      </div>

      {/* Column 2 — Event-mix donut */}
      <div className="flex flex-col min-w-0 justify-center">
        <div className="text-[9.5px] tracking-[0.24em] uppercase
                        text-[var(--color-text-dim)] font-semibold mb-3">
          Event mix
        </div>
        {eventTotal === 0 ? (
          <div className="text-[11px] text-[var(--color-text-dim)] italic">
            Event types unknown — tag your gigs in the Events manager.
          </div>
        ) : (
          <div className="flex items-center gap-4">
            <div
              className="shrink-0 relative rounded-full"
              style={{
                width: 130,
                height: 130,
                background: donutGradient,
              }}
            >
              <div
                className="absolute rounded-full"
                style={{
                  inset: 22,
                  background: "var(--color-bg)",
                }}
              />
            </div>
            <div className="flex-1 min-w-0 text-[11.5px] leading-relaxed">
              {eventEntries.map(([type, count]) => (
                <div key={type} className="flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{
                      background: EVENT_COLORS[type] ?? EVENT_COLORS.other,
                    }}
                  />
                  <span className="capitalize text-[var(--color-text-quiet)]">
                    {type}
                  </span>
                  <span className="ml-auto tabular text-[var(--color-text-dim)]">
                    {count}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Column 3 — Set position */}
      <div className="flex flex-col justify-center text-right min-w-0">
        <div className="text-[9.5px] tracking-[0.24em] uppercase
                        text-[var(--color-text-dim)] font-semibold mb-3">
          Avg set position
        </div>
        {rep.avg_position_in_set == null ? (
          <div className="text-[12px] text-[var(--color-text-dim)] italic">
            No transitions tracked.
          </div>
        ) : (
          <>
            <div
              className="text-[var(--color-text)] leading-none"
              style={{ fontFamily: "var(--font-display)", fontSize: 42 }}
            >
              #{Math.round(rep.avg_position_in_set)}
              <span className="text-[22px] text-[var(--color-text-dim)]"> / 35</span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden bg-[var(--color-surface-hi)] mt-3">
              <div
                className="h-full"
                style={{
                  width: `${positionPct}%`,
                  background:
                    "linear-gradient(90deg, var(--color-accent-quiet), var(--color-accent))",
                }}
              />
            </div>
            <div className="text-[10px] tracking-[0.18em] uppercase
                            text-[var(--color-text-dim)] mt-2">
              {positionPhase}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ─── File tab ──────────────────────────────────────────────────────────────
// Tech reference — format, bitrate, sample rate, size, path, source folder,
// crate count. Reveal-in-Finder + Copy-path action buttons.
function FileTab({ ctx }: { ctx: TabCtx }) {
  const { track, position } = ctx;
  const ext = track.filename?.split(".").pop()?.toUpperCase() ?? "—";
  const sampleRateKhz =
    track.sample_rate != null
      ? `${(track.sample_rate / 1000).toFixed(1)} kHz`
      : "—";
  const bitrate = track.bitrate != null ? `${track.bitrate} kbps` : "—";
  const size = formatBytes(track.file_size);
  const duration = formatDuration(track.duration);

  const onReveal = () => void revealInFinder(track.path);
  const onCopy = () => {
    void navigator.clipboard.writeText(track.path).catch(() => {});
  };

  const rows = [
    { k: "Format", v: ext },
    { k: "Bitrate", v: bitrate },
    { k: "Sample rate", v: sampleRateKhz },
    { k: "File size", v: size },
    { k: "Duration", v: duration },
    { k: "In crates", v: String(track.crate_count ?? 0) },
    { k: "Source folder", v: track.source_folder || "—" },
    { k: "Path", v: track.path, mono: true, full: true },
  ];

  const wrapperClass =
    position === "bottom"
      ? "h-full overflow-y-auto p-5 grid grid-cols-2 gap-x-8 gap-y-1 content-start"
      : "h-full overflow-y-auto p-5 flex flex-col gap-1";

  return (
    <div className={wrapperClass}>
      {rows.map((r) => (
        <div
          key={r.k}
          className={`flex justify-between items-baseline gap-3 py-1.5 border-b border-[var(--color-border-quiet)] ${
            r.full && position === "bottom" ? "col-span-2" : ""
          }`}
        >
          <span className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] font-semibold shrink-0">
            {r.k}
          </span>
          <span
            className={`text-[12px] text-[var(--color-text)] text-right min-w-0 truncate ${
              r.mono ? "[font-family:var(--font-mono)] text-[var(--color-text-quiet)]" : ""
            }`}
            title={r.v}
          >
            {r.v}
          </span>
        </div>
      ))}
      <div
        className={`flex gap-2 mt-3 ${
          position === "bottom" ? "col-span-2" : ""
        }`}
      >
        <button
          onClick={onReveal}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--color-border)] text-[10px] tracking-[0.18em] uppercase font-semibold text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)] transition-colors"
        >
          <FolderOpen size={11} /> Reveal in Finder
        </button>
        <button
          onClick={onCopy}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--color-border)] text-[10px] tracking-[0.18em] uppercase font-semibold text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)] transition-colors"
        >
          <Copy size={11} /> Copy path
        </button>
      </div>
    </div>
  );
}

// ─── Edits tab ─────────────────────────────────────────────────────────────
// Lists this track's recent edits from the global history journal with
// per-batch Revert. Filters listHistory() by track path on the client.
function EditsTab({ ctx }: { ctx: TabCtx }) {
  const { track, onEdited } = ctx;
  const [batches, setBatches] = useState<HistoryBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [reverting, setReverting] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const all = await listHistory(500);
      const filtered = all.filter((b) =>
        b.entries.some((e) => e.path === track.path),
      );
      setBatches(filtered);
    } catch {
      setBatches([]);
    } finally {
      setLoading(false);
    }
  }, [track.path]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const onRevert = async (batchId: string) => {
    setReverting(batchId);
    try {
      await revertBatch(batchId);
      onEdited?.();
      await reload();
    } finally {
      setReverting(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-5 space-y-2">
      {loading ? (
        <div className="text-[12px] text-[var(--color-text-dim)] italic">
          Loading edits…
        </div>
      ) : batches.length === 0 ? (
        <div className="text-[12px] text-[var(--color-text-dim)] italic">
          No edits recorded for this track yet.
        </div>
      ) : (
        batches.map((b) => {
          const entries = b.entries.filter((e) => e.path === track.path);
          const when = new Date(b.ts * 1000).toLocaleString();
          return (
            <div
              key={b.batch_id}
              className={`rounded-md border border-[var(--color-border-quiet)] bg-[var(--color-surface-low)] px-3 py-2 ${
                b.fully_undone ? "opacity-60" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-accent)]">
                    {b.source}
                  </span>
                  <span className="text-[11px] text-[var(--color-text-dim)] tabular truncate">
                    {when}
                  </span>
                  {b.fully_undone && (
                    <span className="text-[9px] tracking-[0.18em] uppercase text-[var(--color-text-dim)]">
                      · reverted
                    </span>
                  )}
                </div>
                {!b.fully_undone && (
                  <button
                    onClick={() => onRevert(b.batch_id)}
                    disabled={reverting === b.batch_id}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] tracking-[0.18em] uppercase font-semibold text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)] transition-colors disabled:opacity-50"
                    title="Revert this edit"
                  >
                    <RotateCcw size={10} />
                    {reverting === b.batch_id ? "Reverting…" : "Revert"}
                  </button>
                )}
              </div>
              <div className="mt-1.5 space-y-0.5">
                {entries.map((e) => (
                  <div
                    key={e.id}
                    className="text-[11px] text-[var(--color-text-quiet)] truncate"
                  >
                    <span className="text-[var(--color-text-dim)]">
                      {e.field}:
                    </span>{" "}
                    <span className="line-through opacity-60">
                      {e.old_value ?? "—"}
                    </span>{" "}
                    <span className="text-[var(--color-text-dim)]">→</span>{" "}
                    <span className="text-[var(--color-text)]">
                      {e.new_value ?? "—"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

// ─── Markers tab (stub) ────────────────────────────────────────────────────
function MarkersTab(_props: { ctx: TabCtx }) {
  return (
    <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-2">
      <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
        Coming soon
      </div>
      <div className="text-[14px] font-semibold text-[var(--color-text)]">
        Markers
      </div>
      <div className="text-[12px] text-[var(--color-text-quiet)] max-w-md">
        Serato beatgrid + hot cues + loops. Needs more data wiring — markers
        live in tags we don't yet parse.
      </div>
    </div>
  );
}

// ─── Mix Partners tab ──────────────────────────────────────────────────────
// Two columns: (1) "From your history" — pulled from the same transition
// data ReputationSection shows, but isolated and bigger; (2) "Last.fm
// similar" — placeholder until we add a Last.fm key in Settings.
function MixPartnersTab({ ctx }: { ctx: TabCtx }) {
  const { track } = ctx;
  const [rep, setRep] = useState<TrackReputation | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    computeReputation(track.path).then((r) => {
      if (!cancelled) {
        setRep(r);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [track.path]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center
                      text-[11px] tracking-[0.18em] uppercase
                      text-[var(--color-text-dim)]">
        Loading mix history…
      </div>
    );
  }

  const before = rep?.top_transitions_in?.slice(0, 3) ?? [];
  const after = rep?.top_transitions_out?.slice(0, 3) ?? [];

  if (before.length === 0 && after.length === 0) {
    return (
      <div className="h-full flex items-center justify-center px-8 text-center">
        <div className="max-w-md">
          <div className="text-[10px] tracking-[0.22em] uppercase
                          text-[var(--color-text-dim)] mb-2">
            No mix history yet
          </div>
          <div className="text-[13px] text-[var(--color-text-quiet)]">
            Once you have Serato history imported and this track has played in a
            few sets, the tracks you mixed it with show up here.
          </div>
        </div>
      </div>
    );
  }

  const bpmKey = [
    track.bpm != null ? `BPM ${Math.round(track.bpm)}` : null,
    track.key || null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className="h-full p-5 grid gap-4 overflow-hidden"
      style={{ gridTemplateColumns: "1fr 1.4fr 1fr" }}
    >
      {/* Before column */}
      <div className="flex flex-col justify-center gap-2 min-w-0">
        <div className="text-[9.5px] tracking-[0.24em] uppercase
                        text-[var(--color-text-dim)] font-semibold pb-1">
          ← Played before
        </div>
        {before.length === 0 ? (
          <div className="text-[11px] text-[var(--color-text-dim)] italic">
            No "what came before" data yet.
          </div>
        ) : (
          before.map((t, i) => (
            <MixCard
              key={`b-${t.next_path}-${i}`}
              title={t.next_title}
              artist={t.next_artist}
              count={t.count}
            />
          ))
        )}
      </div>

      {/* Center — focus track hub */}
      <div className="flex items-center justify-center min-w-0">
        <div
          className="w-full max-w-[360px] text-center px-6 py-5 rounded-xl"
          style={{
            background:
              "radial-gradient(ellipse at center, rgba(var(--color-accent-rgb), 0.18) 0%, transparent 70%)",
          }}
        >
          <div className="text-[10.5px] tracking-[0.24em] uppercase
                          text-[var(--color-text-dim)] truncate">
            {track.artist || "—"}
          </div>
          <div
            className="text-[var(--color-accent)] leading-tight mt-1 truncate"
            style={{ fontFamily: "var(--font-display)", fontSize: 22 }}
          >
            {track.title || "—"}
          </div>
          <div className="flex justify-center gap-4 mt-3 text-[11px] text-[var(--color-text-quiet)]">
            <span>
              <strong className="text-[var(--color-text)]">
                {rep?.play_count ?? 0}
              </strong>{" "}
              plays
            </span>
            {rep?.avg_rating != null && (
              <span>
                <strong className="text-[var(--color-text)]">
                  ★ {rep.avg_rating.toFixed(1)}
                </strong>
              </span>
            )}
            {bpmKey && (
              <span className="text-[var(--color-text-dim)]">{bpmKey}</span>
            )}
          </div>
        </div>
      </div>

      {/* After column */}
      <div className="flex flex-col justify-center gap-2 min-w-0">
        <div className="text-[9.5px] tracking-[0.24em] uppercase
                        text-[var(--color-text-dim)] font-semibold pb-1 text-right">
          Played after →
        </div>
        {after.length === 0 ? (
          <div className="text-[11px] text-[var(--color-text-dim)] italic text-right">
            No "what came after" data yet.
          </div>
        ) : (
          after.map((t, i) => (
            <MixCard
              key={`a-${t.next_path}-${i}`}
              title={t.next_title}
              artist={t.next_artist}
              count={t.count}
            />
          ))
        )}
      </div>
    </div>
  );
}

function MixCard({
  title,
  artist,
  count,
}: {
  title: string;
  artist: string;
  count: number;
}) {
  return (
    <div
      className="flex items-center justify-between gap-3 px-3 py-2 rounded-md
                 border border-[var(--color-border-quiet)]
                 bg-[var(--color-surface-low)] min-w-0"
    >
      <div className="min-w-0">
        <div className="text-[12px] text-[var(--color-text)] truncate font-semibold">
          {artist || "—"}
        </div>
        <div className="text-[10.5px] text-[var(--color-text-quiet)] truncate">
          {title || "—"}
        </div>
      </div>
      <div
        className="text-[var(--color-accent)] tabular font-bold shrink-0"
        style={{ fontSize: 14 }}
      >
        ×{count}
      </div>
    </div>
  );
}

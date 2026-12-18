import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { motion } from "motion/react";
import { useMotion } from "../hooks/useMotion";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  FileText,
  FolderOpen,
  Info,
  ListChecks,
  Pause,
  Play,
  Plus,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import type { Track } from "../lib/db";
import { formatDuration } from "../lib/db";
import { highlightTokens } from "../lib/highlight";
import { BpmCell } from "./cells/BpmCell";
import { KeyCell } from "./cells/KeyCell";
import { EnergyCell } from "./cells/EnergyCell";
import { MarkersCell } from "./cells/MarkersCell";
import { ProcessedBadge } from "./ProcessedBadge";
import { queueSend, type SendTarget } from "../lib/send-queue";
import { computeProcessing, getAssumeLegacyClean } from "../lib/processing";
import { Send } from "lucide-react";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { useAudioPreview } from "../hooks/useAudioPreview";
import { toggle as togglePreview } from "../lib/audio-preview";
import { revealInFinder } from "../lib/reveal";
import { basename } from "../lib/format";
import { queueFieldEdit, type FieldName } from "../lib/bulk-edit";
import { BulkTagModal } from "../views/bulk/BulkTagModal";
import { AutofillModal } from "../views/autofill/AutofillModal";
import { BulkRenameModal } from "../views/rename/BulkRenameModal";

const ROW_HEIGHT = 44;
const ROW_GAP = 6;
const TOTAL_ROW_HEIGHT = ROW_HEIGHT + ROW_GAP;

type RenderCtx = {
  query: string;
  /** Per-track crate-name lookup. Provided by App; undefined while
   *  Serato data is still loading (or never present on the drive). */
  cratesForPath?: Map<string, string[]>;
};

type ColDef = {
  id: string;
  header: string;
  size: number;
  align: "left" | "right" | "center";
  numeric?: boolean;
  sort?: keyof Track | null;
  render: (t: Track, ctx: RenderCtx) => React.ReactNode;
};

const COLUMN_DEFS: ColDef[] = [
  // ctx is provided to every render — non-highlighting cells just ignore it.
  {
    id: "markers",
    header: "",
    size: 76,
    align: "left",
    sort: null,
    render: (t) => <MarkersCell track={t} />,
  },
  {
    id: "prep",
    header: "Prep",
    size: 58,
    align: "left",
    sort: null,
    render: (t) => <ProcessedBadge track={t} />,
  },
  {
    id: "artist",
    header: "Artist",
    size: 200,
    align: "left",
    sort: "artist",
    render: (t, ctx) => (
      <span className="text-[var(--color-text)] truncate block">
        {highlightTokens(t.artist || "", ctx.query)}
      </span>
    ),
  },
  {
    id: "title",
    header: "Title",
    size: 280,
    align: "left",
    sort: "title",
    render: (t, ctx) => (
      <span className="text-[var(--color-text)] truncate block">
        {highlightTokens(t.title || "", ctx.query)}
      </span>
    ),
  },
  {
    id: "album",
    header: "Album",
    size: 200,
    align: "left",
    sort: "album",
    render: (t, ctx) => (
      <span className="text-[var(--color-text-quiet)] truncate block">
        {highlightTokens(t.album || "", ctx.query)}
      </span>
    ),
  },
  {
    id: "year",
    header: "Year",
    size: 64,
    align: "right",
    numeric: true,
    sort: "year",
    render: (t) => (
      <span className="tabular text-right block text-[var(--color-text-quiet)]">
        {t.year || "—"}
      </span>
    ),
  },
  {
    id: "genre",
    header: "Genre",
    size: 130,
    align: "left",
    sort: "genre",
    render: (t) => (
      <span className="text-[var(--color-text-quiet)] truncate block text-[13px]">
        {t.genre || ""}
      </span>
    ),
  },
  {
    id: "bpm",
    header: "BPM",
    size: 64,
    align: "center",
    numeric: true,
    sort: "bpm",
    render: (t) => <BpmCell bpm={t.bpm} />,
  },
  {
    id: "key",
    header: "Key",
    size: 56,
    align: "left",
    sort: "key",
    render: (t) => <KeyCell keyStr={t.key} />,
  },
  {
    id: "energy",
    header: "Nrg",
    size: 56,
    align: "left",
    sort: "energy",
    render: (t) => <EnergyCell energy={t.energy} />,
  },
  {
    id: "crates",
    header: "Crates",
    size: 70,
    align: "left",
    numeric: true,
    sort: "crate_count",
    render: (t, ctx) => {
      // `cratesForPath` is the authoritative source — it's loaded
      // live from the drive's _Serato_/Library/location.sqlite on
      // app start / drive switch. The DB-side `crate_count` is a
      // legacy field that only the Python TagDeck v1 populated, so
      // it's always 0 on Tauri-built libraries. Derive count from
      // the live map so the column actually reflects reality.
      const names = ctx.cratesForPath?.get(t.path) ?? [];
      const count = names.length || t.crate_count || 0;
      return <CratesPill count={count} names={names} />;
    },
  },
  {
    id: "duration",
    header: "Time",
    size: 64,
    align: "right",
    numeric: true,
    sort: "duration",
    render: (t) => (
      <span className="tabular text-right block text-[var(--color-text-dim)] text-[13px]">
        {formatDuration(t.duration)}
      </span>
    ),
  },
];

const columns: ColumnDef<Track>[] = COLUMN_DEFS.map((c) => ({
  id: c.id,
  accessorFn: (row) => (c.sort ? row[c.sort] : null),
  enableSorting: !!c.sort,
  size: c.size,
}));

const ALL_COLUMN_IDS = COLUMN_DEFS.map((c) => c.id);
// Cells whose displayed value can be edited inline. Mapped from the
// COLUMN_DEFS.sort key (which already matches the underlying field name).
const EDITABLE_TABLE_FIELDS = new Set<FieldName>([
  "artist",
  "title",
  "album",
  "year",
  "genre",
  "bpm",
  "key",
  "energy",
]);

function cellInitial(track: Track, field: FieldName): string {
  const v = (track as unknown as Record<string, unknown>)[field];
  if (v == null) return "";
  if (typeof v === "number" && field === "bpm") return String(Math.round(v));
  return String(v);
}
// Friendly names for columns whose header text is empty (markers) or that
// read better spelled out in the show/hide menu.
const COLUMN_MENU_LABELS: Record<string, string> = {
  markers: "Markers",
  prep: "Prep",
  artist: "Artist",
  title: "Title",
  album: "Album",
  year: "Year",
  genre: "Genre",
  bpm: "BPM",
  key: "Key",
  energy: "Energy",
  crates: "Crates",
  duration: "Time",
};
const COL_ORDER_KEY = "groovix-tagdeck:library-column-order";
const COL_HIDDEN_KEY = "groovix-tagdeck:library-column-hidden";
const COL_WIDTH_KEY = "groovix-tagdeck:library-column-widths";

// Resize clamps — keep columns clickable + sortable, but allow generous
// widths for paths / titles.
const MIN_COL_WIDTH = 40;
const MAX_COL_WIDTH = 900;

/** "Crates" is the anchor column — track curation is the lens the
 *  whole table is read through, so it's pinned to position 0 and
 *  cannot be dragged elsewhere. Centralized here so the load /
 *  reorder / reset paths all enforce the invariant. */
const PINNED_FIRST = "crates";

function hoistPinned(order: string[]): string[] {
  const i = order.indexOf(PINNED_FIRST);
  if (i <= 0) return order; // already first (or missing — leave alone)
  const next = order.slice();
  const [pinned] = next.splice(i, 1);
  next.unshift(pinned);
  return next;
}

function loadColumnOrder(): string[] {
  try {
    const raw = JSON.parse(
      localStorage.getItem(COL_ORDER_KEY) || "[]",
    ) as string[];
    const valid = raw.filter((id) => ALL_COLUMN_IDS.includes(id));
    // Append any columns added to the app since the order was last saved
    // so a future column never silently disappears.
    const missing = ALL_COLUMN_IDS.filter((id) => !valid.includes(id));
    const merged = valid.length ? [...valid, ...missing] : [...ALL_COLUMN_IDS];
    return hoistPinned(merged);
  } catch {
    return hoistPinned([...ALL_COLUMN_IDS]);
  }
}
function loadHiddenColumns(): Set<string> {
  try {
    const raw = JSON.parse(
      localStorage.getItem(COL_HIDDEN_KEY) || "[]",
    ) as string[];
    return new Set(raw.filter((id) => ALL_COLUMN_IDS.includes(id)));
  } catch {
    return new Set();
  }
}
function loadColumnWidths(): Record<string, number> {
  try {
    const raw = JSON.parse(
      localStorage.getItem(COL_WIDTH_KEY) || "{}",
    ) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const id of ALL_COLUMN_IDS) {
      const v = raw[id];
      if (typeof v === "number" && v >= MIN_COL_WIDTH && v <= MAX_COL_WIDTH) {
        out[id] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

type Props = {
  tracks: Track[];
  selectedPath: string | null;
  onSelect: (track: Track | null) => void;
  /** Search query — used to underline matching substrings in cell text. */
  query: string;
  /** Fires when the table's scroll direction crosses a threshold. true
   * = "the user is browsing tracks, hide non-table chrome." Safari URL
   * bar pattern: scroll down hides, scroll up restores, top always
   * restores. */
  onCompactChange?: (compact: boolean) => void;
  /** Monotonic counter — increments each time the parent wants the
   *  first matching row to flash (Find-in-Library landing). */
  flashFirstRow?: number;
  /** Show a global toast (used for autofill / rename result summaries). */
  onToast?: (msg: string) => void;
  /** Called after a mutation (autofill / rename) so the parent re-pulls
   *  tracks from the DB and the grid reflects the new values. */
  onMutated?: () => void;
  /** Per-track crate-name lookup; powers the Crates column hover popover.
   *  Empty map is fine (cell falls back to just the count). */
  cratesForPath?: Map<string, string[]>;
  /** Monotonic counter — bumped by the parent (App.tsx keyboard handler)
   *  whenever a Up/Down/Enter key changed the selection. On each new
   *  value, the table scrolls `selectedPath`'s row into view via the
   *  internal virtualizer. We use the visible (sorted) row order, so
   *  this stays correct even when a column header is sorting. */
  scrollSelectionSignal?: number;
};

export function LibraryTable({
  tracks,
  selectedPath,
  onSelect,
  query,
  onCompactChange,
  flashFirstRow,
  onToast,
  onMutated,
  cratesForPath,
  scrollSelectionSignal,
}: Props) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [flashing, setFlashing] = useState(false);
  // P2 · multi-selection lives alongside single-select. Shift-click is
  // range-select, click adds/removes from the set, Esc clears.
  const [multi, setMulti] = useState<Set<string>>(new Set());
  const [lastClickedIdx, setLastClickedIdx] = useState<number | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [autofillOpen, setAutofillOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  // Right-click menu — anchored at the cursor for the row under it.
  const [menu, setMenu] = useState<{ x: number; y: number; track: Track } | null>(
    null,
  );
  // Right-click menu on the header strip — column show/hide.
  const [colMenu, setColMenu] = useState<{ x: number; y: number } | null>(null);
  // Inline cell editor — at most one cell is being edited at a time. The
  // ref shadows the state so the row's double-click guard can read the
  // current edit synchronously (state updates haven't flushed yet by the
  // time dblclick fires after the second click).
  const [editingCell, setEditingCell] = useState<{
    path: string;
    field: FieldName;
  } | null>(null);
  const editingRef = useRef<{ path: string; field: FieldName } | null>(null);
  const startEdit = (path: string, field: FieldName) => {
    editingRef.current = { path, field };
    setEditingCell({ path, field });
  };
  const stopEdit = () => {
    editingRef.current = null;
    setEditingCell(null);
  };

  const saveField = async (path: string, field: FieldName, value: string) => {
    stopEdit();
    try {
      await queueFieldEdit([path], field, value === "" ? null : value, {
        source: "manual",
      });
      onMutated?.();
    } catch {
      /* best-effort; a reload would re-sync */
    }
  };

  // Column order + visibility + widths, persisted per machine.
  const [columnOrder, setColumnOrder] = useState<string[]>(loadColumnOrder);
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(loadHiddenColumns);
  const [columnWidths, setColumnWidths] =
    useState<Record<string, number>>(loadColumnWidths);
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  // True while a column edge is being dragged to resize. We use this to
  // suppress the row drag-to-reorder pipeline (which also listens on the
  // header cell) and the sort click.
  const [resizingCol, setResizingCol] = useState<string | null>(null);
  // Pointer-based column drag (works in WKWebView where HTML5 DnD is flaky).
  // We track press origin in a ref so we can defer the actual "drag start"
  // until the pointer has moved enough to distinguish from a click (sort).
  const pointerStartRef = useRef<{ x: number; y: number; id: string } | null>(
    null,
  );
  // Resize drag origin — captured on the column's right-edge handle's
  // pointerDown so subsequent pointermoves can apply a delta from the
  // initial width without losing the anchor as state updates flush.
  const resizeStartRef = useRef<{ x: number; startWidth: number } | null>(
    null,
  );

  useEffect(() => {
    localStorage.setItem(COL_ORDER_KEY, JSON.stringify(columnOrder));
  }, [columnOrder]);
  useEffect(() => {
    localStorage.setItem(COL_HIDDEN_KEY, JSON.stringify(Array.from(hiddenCols)));
  }, [hiddenCols]);
  useEffect(() => {
    localStorage.setItem(COL_WIDTH_KEY, JSON.stringify(columnWidths));
  }, [columnWidths]);

  // The columns actually rendered, in user order, minus hidden ones.
  // We override `size` with any user-resized width so a single source of
  // truth flows through header + body + totalWidth.
  const activeDefs = useMemo<ColDef[]>(
    () =>
      columnOrder
        .map((id) => {
          const c = COLUMN_DEFS.find((def) => def.id === id);
          if (!c) return undefined;
          const w = columnWidths[c.id];
          return w ? { ...c, size: w } : c;
        })
        .filter((c): c is ColDef => !!c && !hiddenCols.has(c.id)),
    [columnOrder, hiddenCols, columnWidths],
  );

  // Move `dragId` to sit just before `targetId` in the full order.
  const reorderColumn = (dragId: string, targetId: string) => {
    if (dragId === targetId) return;
    // Crates is pinned to position 0 — refuse to drag it elsewhere
    // and refuse to drop another column ahead of it.
    if (dragId === PINNED_FIRST) return;
    if (targetId === PINNED_FIRST) return;
    setColumnOrder((prev) => {
      const next = prev.filter((id) => id !== dragId);
      const ti = next.indexOf(targetId);
      if (ti === -1) return prev;
      next.splice(ti, 0, dragId);
      return hoistPinned(next);
    });
  };

  const toggleColumn = (id: string) =>
    setHiddenCols((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // The selected paths resolved to full Track rows — autofill + rename
  // need the current metadata, not just the paths.
  const selectedTracks = useMemo(
    () => tracks.filter((t) => multi.has(t.path)),
    [tracks, multi],
  );

  // Esc clears selection.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // Ignore table shortcuts while the user is typing in a field or any
      // dialog is open — otherwise Cmd+A / Esc fire through modal inputs.
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      const aModalIsOpen =
        bulkOpen ||
        autofillOpen ||
        renameOpen ||
        menu !== null ||
        colMenu !== null ||
        !!document.querySelector('[role="dialog"]');
      if (typing || aModalIsOpen) return;
      if (e.key === "Escape" && multi.size > 0) {
        setMulti(new Set());
        setLastClickedIdx(null);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "a") {
        // Cmd+A select-all VISIBLE (filtered).
        e.preventDefault();
        setMulti(new Set(tracks.map((t) => t.path)));
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [multi.size, bulkOpen, autofillOpen, renameOpen, menu, colMenu, tracks]);

  // Column show/hide menu — every column with a check + a reset entry.
  // Entries keep the menu open (closeOnSelect:false) so several columns can
  // be toggled in one pass. The last visible column can't be hidden.
  const buildColMenuItems = (): MenuItem[] => {
    const items: MenuItem[] = [{ kind: "header", label: "Show columns" }];
    for (const id of columnOrder) {
      if (!COLUMN_DEFS.some((c) => c.id === id)) continue;
      const visible = !hiddenCols.has(id);
      const lastVisible = visible && activeDefs.length === 1;
      items.push({
        id: `col-${id}`,
        label: COLUMN_MENU_LABELS[id] ?? id,
        checked: visible,
        closeOnSelect: false,
        disabled: lastVisible,
        onSelect: () => toggleColumn(id),
      });
    }
    items.push(
      { kind: "separator" },
      {
        id: "col-reset-widths",
        label: "Reset column widths",
        disabled: Object.keys(columnWidths).length === 0,
        onSelect: () => setColumnWidths({}),
      },
      {
        id: "col-reset",
        label: "Reset columns",
        onSelect: () => {
          setColumnOrder(hoistPinned([...ALL_COLUMN_IDS]));
          setHiddenCols(new Set());
          setColumnWidths({});
        },
      },
    );
    return items;
  };

  // Open the right-click menu for a row. Right-clicking a row that's NOT
  // part of the current multi-selection makes it the sole target, so the
  // menu's bulk actions (which read `multi`) operate on what you clicked.
  const openRowMenu = (e: React.MouseEvent, track: Track, index: number) => {
    e.preventDefault();
    if (!multi.has(track.path)) {
      setMulti(new Set([track.path]));
      setLastClickedIdx(index);
    }
    setMenu({ x: e.clientX, y: e.clientY, track });
  };

  // Build the menu entries for the current target. By the time the menu
  // renders, `multi` already includes the right-clicked row (see above),
  // so `selectedTracks` is the authoritative target set.
  const buildMenuItems = (): MenuItem[] => {
    if (!menu) return [];
    const targets = selectedTracks.length > 0 ? selectedTracks : [menu.track];
    const n = targets.length;
    const single = n === 1;
    const suffix = n > 1 ? ` · ${n}` : "";
    const copyPaths = async () => {
      try {
        await navigator.clipboard.writeText(targets.map((t) => t.path).join("\n"));
        onToast?.(`Copied ${n} path${n === 1 ? "" : "s"}`);
      } catch {
        onToast?.("Couldn't copy to clipboard");
      }
    };
    const assume = getAssumeLegacyClean();
    // MixStem is a "creation" step — it wants Processed source material.
    // We don't block, but we warn when some targets aren't ready.
    const notProcessed = targets.filter(
      (t) => !computeProcessing(t, { assumeLegacyClean: assume }).processed,
    ).length;
    const sendTo = async (target: SendTarget) => {
      const label = target === "readyset" ? "ReadySet" : "MixStem";
      try {
        const res = await queueSend(
          targets.map((t) => t.path),
          target,
        );
        const parts = [`Queued ${res.queued} for ${label}`];
        if (res.skipped > 0) parts.push(`${res.skipped} already queued`);
        if (target === "mixstem" && notProcessed > 0)
          parts.push(`${notProcessed} not yet Processed`);
        onToast?.(parts.join(" · "));
      } catch {
        onToast?.(`Plug in the drive to send to ${label}.`);
      }
    };
    const items: MenuItem[] = [
      {
        kind: "header",
        label: single
          ? menu.track.title || basename(menu.track.path)
          : `${n} tracks selected`,
      },
    ];
    if (single) {
      items.push(
        {
          id: "open",
          label: "Open details",
          icon: <Info size={13} />,
          onSelect: () => onSelect(menu.track),
        },
        {
          id: "preview",
          label: "Preview",
          icon: <Play size={13} />,
          onSelect: () => void togglePreview(menu.track.path),
        },
        { kind: "separator" },
      );
    }
    items.push(
      {
        id: "edit",
        label: "Edit fields…",
        icon: <Edit3 size={13} />,
        onSelect: () => setBulkOpen(true),
      },
      {
        id: "autofill",
        label: `Autofill metadata${suffix}`,
        icon: <Sparkles size={13} />,
        onSelect: () => setAutofillOpen(true),
      },
      {
        id: "rename",
        label: "Rename / move…",
        icon: <FileText size={13} />,
        onSelect: () => setRenameOpen(true),
      },
      { kind: "separator" },
    );
    if (single) {
      items.push({
        id: "reveal",
        label: "Reveal in Finder",
        icon: <FolderOpen size={13} />,
        onSelect: () => void revealInFinder(menu.track.path),
      });
    }
    items.push(
      {
        id: "copy",
        label: n > 1 ? `Copy file paths${suffix}` : "Copy file path",
        icon: <Copy size={13} />,
        onSelect: copyPaths,
      },
      { kind: "separator" },
      { kind: "header", label: "Pipeline" },
      {
        id: "send-readyset",
        label: `Send to ReadySet${suffix}`,
        icon: <Send size={13} />,
        onSelect: () => void sendTo("readyset"),
      },
      {
        id: "send-mixstem",
        label:
          notProcessed > 0
            ? `Send to MixStem${suffix} · ${notProcessed} unprepped`
            : `Send to MixStem${suffix}`,
        icon: <Send size={13} />,
        onSelect: () => void sendTo("mixstem"),
      },
      { kind: "separator" },
      {
        id: "selectall",
        label: "Select all",
        icon: <ListChecks size={13} />,
        hint: "⌘A",
        onSelect: () => setMulti(new Set(tracks.map((t) => t.path))),
      },
    );
    if (n > 0) {
      items.push({
        id: "clear",
        label: "Clear selection",
        icon: <X size={13} />,
        onSelect: () => setMulti(new Set()),
      });
    }
    return items;
  };

  // When the parent ticks `flashFirstRow`, briefly highlight the first
  // row so the user notices the result they were sent to.
  useEffect(() => {
    if (flashFirstRow == null) return;
    setFlashing(true);
    const t = setTimeout(() => setFlashing(false), 1400);
    return () => clearTimeout(t);
  }, [flashFirstRow]);

  const table = useReactTable({
    data: tracks,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const rows = table.getRowModel().rows;

  const parentRef = useRef<HTMLDivElement | null>(null);
  // Header strip lives in its own overflow-x-hidden viewport so we can
  // programmatically scrollLeft it in sync with the body — column headers
  // track horizontal scroll without showing a second scrollbar.
  const headerRef = useRef<HTMLDivElement | null>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => TOTAL_ROW_HEIGHT,
    overscan: 12,
  });

  // Scroll-to-top when filter set changes.
  useEffect(() => {
    parentRef.current?.scrollTo({ top: 0 });
  }, [tracks]);

  // Scroll the selected row into view whenever the parent bumps
  // `scrollSelectionSignal`. Uses the visible sorted-rows order so
  // keyboard nav matches what the user sees. Skipped on first mount
  // (signal === undefined) so we don't override the natural scroll
  // position on page load.
  useEffect(() => {
    if (scrollSelectionSignal == null) return;
    if (!selectedPath) return;
    const idx = rows.findIndex((r) => r.original.path === selectedPath);
    if (idx < 0) return;
    virtualizer.scrollToIndex(idx, { align: "auto" });
  }, [scrollSelectionSignal]);

  // Scroll-direction compact toggle. Hide the LibraryHeader + filter
  // chip rail when the user is scrolling DOWN through tracks; restore
  // them when scrolling UP or back to the very top.
  useEffect(() => {
    const el = parentRef.current;
    if (!el || !onCompactChange) return;
    let lastTop = 0;
    let compact = false;
    const handler = () => {
      const st = el.scrollTop;
      if (st <= 8) {
        if (compact) {
          compact = false;
          onCompactChange(false);
        }
      } else if (st > lastTop && st > 40) {
        if (!compact) {
          compact = true;
          onCompactChange(true);
        }
      } else if (st < lastTop - 4) {
        if (compact) {
          compact = false;
          onCompactChange(false);
        }
      }
      lastTop = st;
    };
    el.addEventListener("scroll", handler, { passive: true });
    return () => el.removeEventListener("scroll", handler);
  }, [onCompactChange]);

  const totalWidth = useMemo(
    () => activeDefs.reduce((sum, c) => sum + c.size, 0) + 64 + 44 + 32, // + play + plus + side padding
    [activeDefs],
  );

  const virtualItems = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const paddingTop = virtualItems[0]?.start ?? 0;
  const paddingBottom =
    virtualItems.length > 0
      ? totalSize - (virtualItems[virtualItems.length - 1]?.end ?? 0)
      : 0;

  // Map for sort-header lookups.
  const sortByCol = (id: string) => {
    const def = COLUMN_DEFS.find((c) => c.id === id);
    return def?.sort ?? null;
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header strip — right-click to show/hide columns; drag a header
          to reorder. Wrapped in an overflow-hidden viewport so its
          scrollLeft can be synced to the body's horizontal scroll. */}
      <div
        ref={headerRef}
        className="overflow-hidden border-b border-[var(--color-border)] shrink-0"
      >
      <div
        className="flex items-center text-[10px] tracking-[0.18em] uppercase
                   text-[var(--color-text-dim)] font-semibold"
        style={{ minWidth: totalWidth, paddingLeft: 20, paddingRight: 10 }}
        onContextMenu={(e) => {
          e.preventDefault();
          setColMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <div style={{ width: 44 }} />
        {activeDefs.map((c, i) => {
          const tableCol = table.getColumn(c.id);
          if (!tableCol) return null;
          const sortDir = tableCol.getIsSorted();
          const canSort = !!sortByCol(c.id);
          const isDragging = dragCol === c.id;
          const isDropTarget = dragOverCol === c.id && dragCol !== c.id;
          // Subtle column separator on the left edge of every header
          // cell except the first — matches CrateScrape's "|" rule.
          return (
            <div
              key={c.id}
              data-col-id={c.id}
              onPointerDown={(e) => {
                if (e.button !== 0) return; // left button only
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                pointerStartRef.current = {
                  x: e.clientX,
                  y: e.clientY,
                  id: c.id,
                };
              }}
              onPointerMove={(e) => {
                const start = pointerStartRef.current;
                if (!start) return;
                if (!dragCol) {
                  // 5px threshold — below this, treat as a sort click.
                  if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5)
                    return;
                  setDragCol(start.id);
                }
                const under = document.elementFromPoint(e.clientX, e.clientY);
                const overId =
                  under?.closest<HTMLElement>("[data-col-id]")?.dataset.colId ??
                  null;
                if (overId && overId !== start.id) setDragOverCol(overId);
                else setDragOverCol(null);
              }}
              onPointerUp={() => {
                const start = pointerStartRef.current;
                if (start && dragCol && dragOverCol && dragOverCol !== dragCol) {
                  reorderColumn(dragCol, dragOverCol);
                }
                pointerStartRef.current = null;
                setDragCol(null);
                setDragOverCol(null);
              }}
              onPointerCancel={() => {
                pointerStartRef.current = null;
                setDragCol(null);
                setDragOverCol(null);
              }}
              onClick={
                canSort
                  ? (e) => {
                      // Suppress sort when the user just completed a drag
                      // or a resize.
                      if (dragCol || resizingCol) return;
                      tableCol.getToggleSortingHandler()?.(e);
                    }
                  : undefined
              }
              style={{ width: c.size }}
              className={`relative px-3 py-2.5 flex items-center gap-1.5
                          ${c.align === "right" ? "justify-end" : c.align === "center" ? "justify-center" : "justify-start"}
                          ${canSort ? "hover:text-[var(--color-text-quiet)] transition-colors" : ""}
                          cursor-grab active:cursor-grabbing
                          ${sortDir ? "text-[var(--color-accent)]" : ""}
                          ${isDragging ? "opacity-40" : ""}`}
            >
              {i > 0 && (
                <span
                  aria-hidden
                  className="absolute left-0 top-1/2 -translate-y-1/2 h-3 w-px
                             bg-[var(--color-border)]"
                />
              )}
              {isDropTarget && (
                <span
                  aria-hidden
                  className="absolute left-0 top-0 bottom-0 w-0.5
                             bg-[var(--color-accent)]"
                />
              )}
              <span>{c.header}</span>
              {sortDir === "asc" && <ChevronUp size={11} />}
              {sortDir === "desc" && <ChevronDown size={11} />}
              {sortDir && (
                <button
                  onClick={(e) => {
                    // Stop the column-level onClick from re-toggling the
                    // sort. tableCol.clearSorting() resets just this
                    // column; rows fall back to insertion order (which is
                    // search-relevance when a query is active).
                    e.stopPropagation();
                    tableCol.clearSorting();
                  }}
                  // Suppress reorder + resize pointer pipelines so a click
                  // on this 14px target never accidentally starts a drag.
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                  title={`Clear ${c.header} sort`}
                  aria-label={`Clear ${c.header} sort`}
                  className="w-[14px] h-[14px] rounded-sm
                             flex items-center justify-center
                             text-[var(--color-accent)] opacity-70
                             hover:opacity-100 hover:bg-[var(--color-surface-hi)]
                             transition-opacity"
                >
                  <X size={9} strokeWidth={2.5} />
                </button>
              )}
              {/* Resize handle — right edge. stopPropagation everywhere so
                  the column's reorder/sort pipeline never fires; we drive
                  our own pointer-capture for the resize gesture. */}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={`Resize ${c.header} column`}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => {
                  // Double-click clears any user override so the column
                  // snaps back to the COLUMN_DEFS default size.
                  e.stopPropagation();
                  setColumnWidths((prev) => {
                    if (!(c.id in prev)) return prev;
                    const { [c.id]: _omit, ...rest } = prev;
                    return rest;
                  });
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  e.preventDefault();
                  (e.currentTarget as HTMLElement).setPointerCapture(
                    e.pointerId,
                  );
                  resizeStartRef.current = {
                    x: e.clientX,
                    startWidth: c.size,
                  };
                  setResizingCol(c.id);
                }}
                onPointerMove={(e) => {
                  const r = resizeStartRef.current;
                  if (!r) return;
                  e.stopPropagation();
                  const next = Math.max(
                    MIN_COL_WIDTH,
                    Math.min(
                      MAX_COL_WIDTH,
                      Math.round(r.startWidth + (e.clientX - r.x)),
                    ),
                  );
                  setColumnWidths((prev) =>
                    prev[c.id] === next ? prev : { ...prev, [c.id]: next },
                  );
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  resizeStartRef.current = null;
                  setResizingCol(null);
                }}
                onPointerCancel={(e) => {
                  e.stopPropagation();
                  resizeStartRef.current = null;
                  setResizingCol(null);
                }}
                className={`absolute top-0 bottom-0 right-0 w-1.5 cursor-col-resize
                            group/resize hover:bg-[var(--color-accent-quiet)]
                            ${resizingCol === c.id ? "bg-[var(--color-accent)]" : ""}
                            transition-colors`}
                style={{ touchAction: "none" }}
              />
            </div>
          );
        })}
        <div style={{ width: 44 }} />
      </div>
      </div>

      {/* Body */}
      <div
        ref={parentRef}
        className="flex-1 overflow-auto px-4 pt-2"
        style={{ contain: "strict" }}
        onScroll={(e) => {
          // Sync the header's horizontal position to the body's scroll so
          // column labels stay above their cells. We use `transform` over
          // direct scrollLeft so it doesn't fight WebKit's overflow-hidden
          // scroll-isolation in some Tauri builds.
          const sl = e.currentTarget.scrollLeft;
          const inner = headerRef.current?.firstElementChild as
            | HTMLElement
            | null;
          if (inner) inner.style.transform = `translateX(${-sl}px)`;
        }}
      >
        <div style={{ minWidth: totalWidth }}>
          <div style={{ height: paddingTop }} />
          {virtualItems.map((vi) => {
            const row = rows[vi.index];
            const t = row.original;
            const isSelected = selectedPath === t.path;
            const isMulti = multi.has(t.path);
            const isFlash = flashing && vi.index === 0;
            return (
              <CapsuleRow
                key={row.id}
                track={t}
                columns={activeDefs}
                isSelected={isSelected}
                isMulti={isMulti}
                isFlash={isFlash}
                query={query}
                cratesForPath={cratesForPath}
                editingCell={editingCell}
                onStartEdit={startEdit}
                onCancelEdit={stopEdit}
                onSaveField={saveField}
                onDoubleClick={() => {
                  // Don't play if the user just started editing this row.
                  // We read the ref because the state update from
                  // `startEdit` hasn't flushed yet by the time the browser
                  // dispatches dblclick after the second click.
                  if (editingRef.current?.path === t.path) return;
                  void togglePreview(t.path);
                }}
                onClick={(e) => {
                  // Shift+click — range select between lastClickedIdx
                  // and current. Tracks must be in the rendered (sorted)
                  // order, so derive the range from the sorted rows array.
                  if (e.shiftKey && lastClickedIdx != null) {
                    const lo = Math.min(lastClickedIdx, vi.index);
                    const hi = Math.max(lastClickedIdx, vi.index);
                    const next = new Set(multi);
                    for (let i = lo; i <= hi; i++) {
                      const path = rows[i]?.original.path;
                      if (path) next.add(path);
                    }
                    setMulti(next);
                  } else if (e.metaKey || e.ctrlKey) {
                    // Cmd/Ctrl+click — toggle this row in/out of multi.
                    const next = new Set(multi);
                    if (next.has(t.path)) next.delete(t.path);
                    else next.add(t.path);
                    setMulti(next);
                    setLastClickedIdx(vi.index);
                  } else {
                    // Plain click — single-select + open inspector. Always
                    // selects (no toggle-off) so a double-click to play
                    // doesn't close the inspector mid-gesture. Clears multi.
                    if (multi.size > 0) setMulti(new Set());
                    setLastClickedIdx(vi.index);
                    onSelect(t);
                  }
                }}
                onCheckbox={() => {
                  const next = new Set(multi);
                  if (next.has(t.path)) next.delete(t.path);
                  else next.add(t.path);
                  setMulti(next);
                  setLastClickedIdx(vi.index);
                }}
                onContextMenu={(e) => openRowMenu(e, t, vi.index)}
              />
            );
          })}
          <div style={{ height: paddingBottom }} />
        </div>
      </div>

      {/* P2 · Bulk actions bar — visible when multi-selection is
          non-empty. Sticky to the bottom edge above the footer. */}
      {multi.size > 0 && (
        <motion.div
          initial={{ y: 30, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 30, opacity: 0 }}
          className="border-t border-[var(--color-accent-quiet)]
                     bg-[var(--color-surface-hi)]
                     px-6 py-2.5 flex items-center justify-between"
        >
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-[var(--color-accent)] font-semibold
                              tabular">
              {multi.size.toLocaleString()}
            </span>
            <span className="text-[11px] text-[var(--color-text-quiet)]">
              track{multi.size === 1 ? "" : "s"} selected
            </span>
          </div>
          <div className="flex items-center gap-2">
            <BulkBarButton
              icon={<Tag size={11} />}
              label="Apply tag"
              onClick={() => setBulkOpen(true)}
            />
            <BulkBarButton
              icon={<Edit3 size={11} />}
              label="Edit field"
              onClick={() => setBulkOpen(true)}
            />
            <BulkBarButton
              icon={<Sparkles size={11} />}
              label="Autofill"
              onClick={() => setAutofillOpen(true)}
            />
            <BulkBarButton
              icon={<FileText size={11} />}
              label="Rename"
              onClick={() => setRenameOpen(true)}
            />
            <button
              onClick={() => setMulti(new Set())}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                         text-[10px] tracking-[0.18em] uppercase font-semibold
                         text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                         transition-colors"
            >
              <X size={11} /> Clear
            </button>
          </div>
        </motion.div>
      )}

      <BulkTagModal
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        paths={Array.from(multi)}
      />

      <AutofillModal
        open={autofillOpen}
        onClose={() => setAutofillOpen(false)}
        tracks={selectedTracks}
        onApplied={(summary) => {
          onToast?.(summary);
          onMutated?.();
        }}
      />

      <BulkRenameModal
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        tracks={selectedTracks}
        onApplied={(summary) => {
          onToast?.(summary);
          setMulti(new Set());
          onMutated?.();
        }}
      />

      <ContextMenu
        open={menu !== null}
        x={menu?.x ?? 0}
        y={menu?.y ?? 0}
        items={buildMenuItems()}
        onClose={() => setMenu(null)}
        label="Track actions"
      />

      <ContextMenu
        open={colMenu !== null}
        x={colMenu?.x ?? 0}
        y={colMenu?.y ?? 0}
        items={colMenu ? buildColMenuItems() : []}
        onClose={() => setColMenu(null)}
        label="Columns"
      />
    </div>
  );
}

function EditCellInput({
  initial,
  numeric,
  align,
  onCommit,
  onCancel,
}: {
  initial: string;
  numeric: boolean;
  align: "left" | "right" | "center";
  onCommit: (v: string) => void;
  onCancel: () => void;
}) {
  const [val, setVal] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      type="text"
      inputMode={numeric ? "decimal" : undefined}
      value={val}
      onChange={(e) => setVal(e.target.value)}
      onBlur={() => onCommit(val.trim())}
      // Suppress row click/dblclick handlers so editing never accidentally
      // triggers selection logic or playback.
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Stop bubbling so the table's window-level Cmd+A / Esc shortcuts
        // don't fire while editing.
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        } else if (e.key === "Enter") {
          e.preventDefault();
          onCommit(val.trim());
        }
      }}
      className={`w-full bg-[var(--color-surface-low)] outline-none rounded
                  px-1 py-0.5 ring-1 ring-[var(--color-accent)]
                  text-[14px] text-[var(--color-text)]
                  ${align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left"}`}
    />
  );
}

function BulkBarButton({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                 border border-[var(--color-accent-quiet)]
                 text-[var(--color-accent)]
                 text-[10px] tracking-[0.18em] uppercase font-semibold
                 hover:bg-[var(--color-accent)]/12 transition-colors"
    >
      {icon}
      {label}
    </motion.button>
  );
}

function CapsuleRow({
  track,
  columns,
  isSelected,
  isMulti = false,
  isFlash = false,
  query,
  cratesForPath,
  onClick,
  onDoubleClick,
  onCheckbox,
  onContextMenu,
  editingCell,
  onStartEdit,
  onCancelEdit,
  onSaveField,
}: {
  track: Track;
  columns: ColDef[];
  isSelected: boolean;
  isMulti?: boolean;
  isFlash?: boolean;
  query: string;
  cratesForPath?: Map<string, string[]>;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
  onCheckbox?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  editingCell: { path: string; field: FieldName } | null;
  onStartEdit: (path: string, field: FieldName) => void;
  onCancelEdit: () => void;
  onSaveField: (path: string, field: FieldName, value: string) => void;
}) {
  const { playingPath, isPlaying, toggle } = useAudioPreview();
  const isThisPlaying = playingPath === track.path && isPlaying;
  const m = useMotion();
  return (
    <motion.div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      whileHover={{ scale: 1.001 }}
      animate={
        isFlash
          ? {
              boxShadow: [
                "0 0 0 0 rgba(var(--color-accent-rgb), 0.0)",
                "0 0 0 4px rgba(var(--color-accent-rgb), 0.45)",
                "0 0 0 0 rgba(var(--color-accent-rgb), 0.0)",
              ],
            }
          : { boxShadow: "0 0 0 0 rgba(var(--color-accent-rgb), 0)" }
      }
      /* Bespoke 1.2s attention pulse — intentionally longer than any tier
         (a one-shot "ping" when a row is jumped-to). Tokenized easing +
         reduced-motion guard; not part of the standard duration scale. */
      transition={
        m.reduce ? { duration: 0 } : { duration: 1.2, ease: [...m.ease.outQuart] }
      }
      className={`group flex items-center rounded-lg cursor-default mb-[6px]
                  select-none transition-colors
                  ${
                    isMulti
                      ? "bg-[var(--color-accent)]/10"
                      : isSelected
                      ? "bg-[var(--color-surface-hi)]"
                      : "bg-[var(--color-surface)] hover:bg-[var(--color-surface-hi)]"
                  }`}
      style={{
        height: ROW_HEIGHT,
        outline: isMulti
          ? "1.5px solid var(--color-accent-quiet)"
          : isSelected
          ? "1.5px solid var(--color-accent)"
          : "1.5px solid transparent",
        outlineOffset: -1,
      }}
    >
      {/* Checkbox (always reserves a 20px gutter so the row layout is
          stable when multi is empty — the checkbox only paints visibly
          on hover or when this row is in multi). */}
      <div
        className="pl-2 pr-1 flex items-center justify-center"
        onClick={(e) => {
          e.stopPropagation();
          onCheckbox?.();
        }}
      >
        <span
          className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center
                      transition-colors
                      ${
                        isMulti
                          ? "bg-[var(--color-accent)] border-[var(--color-accent)] text-[var(--color-bg)]"
                          : "border-[var(--color-border)] opacity-0 group-hover:opacity-100"
                      }`}
        >
          {isMulti && (
            <svg viewBox="0 0 12 12" width="9" height="9" fill="none">
              <path d="M2 6.5l2.5 2.5L10 3.5"
                    stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
      </div>

      {/* Play */}
      <div className="pr-1 flex items-center justify-center">
        <RowIconButton
          ariaLabel={isThisPlaying ? "Pause preview" : "Preview"}
          active={isThisPlaying}
          onClick={(e) => {
            e.stopPropagation();
            void toggle(track.path);
          }}
        >
          {isThisPlaying ? (
            <Pause size={11} fill="currentColor" />
          ) : (
            <Play size={11} fill="currentColor" />
          )}
        </RowIconButton>
      </div>

      {/* Columns — rendered in the user's order, hidden ones omitted. Each
          editable cell is click-to-edit when the row is already the single
          selection (Finder-rename pattern: first click selects, second click
          on the cell edits). */}
      {columns.map((c) => {
        const field = c.sort as FieldName | null | undefined;
        const editable =
          !!field && EDITABLE_TABLE_FIELDS.has(field as FieldName);
        const isThisEditing =
          editable &&
          editingCell?.path === track.path &&
          editingCell?.field === field;
        const canStartEdit = editable && isSelected && !isMulti;
        return (
          <div
            key={c.id}
            style={{ width: c.size }}
            className={`px-3 truncate text-[14px] min-w-0
                        ${c.align === "right" ? "text-right" : c.align === "center" ? "text-center" : "text-left"}`}
          >
            {isThisEditing ? (
              <EditCellInput
                initial={cellInitial(track, field as FieldName)}
                numeric={!!c.numeric}
                align={c.align}
                onCommit={(v) =>
                  onSaveField(track.path, field as FieldName, v)
                }
                onCancel={onCancelEdit}
              />
            ) : (
              <div
                // When the cell is in click-to-edit mode we constrain the
                // edit-target wrapper to the actual text width (inline-
                // block + max-w-full) so the empty space to the right of
                // short values like "Drake" stays a row-level click,
                // letting double-click there fall through to play. Non-
                // editable cells keep the original block layout.
                className={
                  canStartEdit
                    ? "inline-block max-w-full align-middle cursor-text rounded -mx-0.5 px-0.5 hover:bg-[var(--color-surface-hi)]/60"
                    : ""
                }
                onClick={(e) => {
                  // First click on an unselected row: let it bubble so the
                  // row selects. Once the row is the single selection, the
                  // next click on this cell starts an edit.
                  if (!canStartEdit) return;
                  // Belt and suspenders: even if a future render style
                  // changes the wrapper layout, only treat clicks that
                  // landed on actual rendered content (target ≠ wrapper)
                  // as an edit intent. Clicks on the wrapper itself
                  // fall through to the row handler.
                  if (e.target === e.currentTarget) return;
                  e.stopPropagation();
                  onStartEdit(track.path, field as FieldName);
                }}
                onDoubleClick={(e) => {
                  // On a selected row, suppress the row's dblclick→play
                  // ONLY when the dblclick was on the rendered text
                  // itself. Dblclicks on empty cell space or on the
                  // wrapper still play the track.
                  if (!canStartEdit) return;
                  if (e.target === e.currentTarget) return;
                  e.stopPropagation();
                }}
              >
                {c.render(track, { query, cratesForPath })}
              </div>
            )}
          </div>
        );
      })}

      {/* Add to crate */}
      <div className="pl-1 pr-2.5 ml-auto flex items-center justify-center">
        <RowIconButton
          ariaLabel="Add to crate"
          onClick={(e) => {
            e.stopPropagation();
            // future: open add-to-crate menu
          }}
        >
          <Plus size={12} />
        </RowIconButton>
      </div>
    </motion.div>
  );
}

function RowIconButton({
  children,
  ariaLabel,
  onClick,
  active = false,
}: {
  children: React.ReactNode;
  ariaLabel: string;
  onClick?: (e: React.MouseEvent) => void;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      className={`w-[26px] h-[26px] rounded-full border
                 flex items-center justify-center
                 transition-colors
                 ${
                   active
                     ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-bg)]"
                     : "border-[var(--color-border)] bg-transparent text-[var(--color-text-dim)] hover:text-[var(--color-bg)] hover:bg-[var(--color-accent)] hover:border-[var(--color-accent)]"
                 }`}
    >
      {children}
    </button>
  );
}

// ─── Crates column pill ────────────────────────────────────────────────────
// Tiny count badge with a themed hover popover listing the actual crate
// names. Portals to document.body so the popup escapes the table's
// `contain:strict` clipping. Falls back to a dim em-dash when the track
// isn't in any crate, and to a count-only chip when the crate-names lookup
// hasn't loaded yet (Serato library not present on the drive, or first
// render after a drive switch).
/** Split a crate's full path into renderable parts + assign a tier so
 *  the popover can sort by priority and style each tier differently.
 *  Tiers:
 *    - "root"      — no parent folder (top of the Serato tree). Bold
 *                    accent + leading ★.
 *    - "playlists" — lives under "Playlists/" anywhere in the path.
 *                    Bright text, folder path dimmed.
 *    - "other"     — everything else (Events/, etc). Quiet text,
 *                    folder path dimmed.
 *  Sort order: root → playlists → other; ties broken alphabetically
 *  by full path so the same crate appears in the same spot every time. */
type CrateRow = {
  full: string;
  folder: string; // "" for root crates
  leaf: string;
  tier: "root" | "playlists" | "other";
};
function classifyCrate(full: string): CrateRow {
  // Trim leading/trailing slashes Serato sometimes emits.
  const cleaned = full.replace(/^\/+|\/+$/g, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length <= 1) {
    return { full, folder: "", leaf: parts[0] ?? full, tier: "root" };
  }
  const leaf = parts[parts.length - 1];
  const folder = parts.slice(0, -1).join("/");
  const tier =
    parts[0].toLowerCase() === "playlists" ? "playlists" : "other";
  return { full, folder, leaf, tier };
}
function groupCratesByPriority(names: string[]): CrateRow[] {
  const rows = names.map(classifyCrate);
  const order: Record<CrateRow["tier"], number> = {
    root: 0,
    playlists: 1,
    other: 2,
  };
  rows.sort((a, b) => {
    if (order[a.tier] !== order[b.tier]) return order[a.tier] - order[b.tier];
    return a.full.toLowerCase().localeCompare(b.full.toLowerCase());
  });
  return rows;
}

function CratesPill({
  count,
  names,
}: {
  count: number;
  names: string[];
}) {
  const [hover, setHover] = useState(false);
  // Pre-clamped popover anchor:
  //   `left` is the popover's left edge (already clamped to viewport)
  //   `top`  is the popover's top edge (already flipped above/below the
  //          cell to whichever side has room).
  // Computing both here means the JSX can render with plain `left`/`top`
  // positioning instead of fragile transforms.
  const [pos, setPos] = useState<{
    left: number;
    top: number;
  } | null>(null);

  const openPopover = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    // Worst-case popover dimensions — must match the JSX below.
    const popW = 280;
    // The popover's height grows with crate count; this is a per-pixel
    // ceiling that keeps the flip-above-vs-below decision conservative
    // (a tall popover near the top edge flips correctly even before its
    // real height is known).
    const popH = Math.min(40 + names.length * 22, 320);
    const margin = 8;

    // Horizontal: center on the cell, then clamp into the viewport.
    const cellCenter = r.left + r.width / 2;
    const left = Math.max(
      margin,
      Math.min(cellCenter - popW / 2, window.innerWidth - popW - margin),
    );

    // Vertical: prefer above the cell (with 10px gap). If there isn't
    // room above the viewport top, flip below the cell instead.
    const above = r.top - popH - 10;
    const below = r.bottom + 10;
    const top =
      above >= margin
        ? above
        : Math.min(below, window.innerHeight - popH - margin);

    setPos({ left, top });
    setHover(true);
  };

  if (count === 0) {
    return (
      <span className="text-[12px] tabular text-[var(--color-text-dim)] block">
        —
      </span>
    );
  }

  const hasNames = names.length > 0;
  // Always show on hover so the user sees the affordance even if the
  // crate-name lookup hasn't loaded (Serato library missing on the drive,
  // path-mapping mismatch, etc) — fall back to a "names not loaded" line.
  const showPopover = hover;

  return (
    <>
      <button
        type="button"
        onMouseEnter={openPopover}
        onMouseLeave={() => setHover(false)}
        onClick={(e) => e.stopPropagation()}
        aria-label={
          hasNames
            ? `In ${count} crates: ${names.join(", ")}`
            : `In ${count} crates`
        }
        className="inline-flex items-center justify-center min-w-[28px] h-5 px-1.5 rounded-md
                   bg-[var(--color-surface-low)] border border-[var(--color-border-quiet)]
                   text-[12px] tabular font-semibold text-[var(--color-text-quiet)]
                   hover:text-[var(--color-text)]
                   hover:border-[var(--color-accent-quiet)]
                   hover:bg-[rgba(var(--color-accent-rgb),0.10)]
                   transition-colors cursor-default"
      >
        {count}
      </button>
      {showPopover &&
        pos &&
        createPortal(
          <div
            className="fixed z-[100] pointer-events-none"
            style={{
              left: pos.left,
              top: pos.top,
              width: 280,
            }}
          >
            <div
              className="relative rounded-lg border border-[var(--color-border)]
                         bg-[var(--color-surface)]
                         shadow-[0_18px_50px_rgba(0,0,0,0.55)]
                         py-1.5 min-w-[180px] max-w-[280px]"
            >
              <div
                className="px-3 pb-1 text-[9px] tracking-[0.22em] uppercase font-semibold
                           text-[var(--color-text-dim)]
                           border-b border-[var(--color-border-quiet)] mb-1"
              >
                In {count} {count === 1 ? "crate" : "crates"}
              </div>
              {hasNames ? (
                groupCratesByPriority(names).map((row, i) => (
                  <div
                    key={`${row.full}-${i}`}
                    className="px-3 py-0.5 text-[12px] truncate"
                    title={row.full}
                  >
                    {row.tier === "root" && (
                      <span
                        className="text-[var(--color-accent)] font-semibold mr-1"
                        aria-hidden
                      >
                        ★
                      </span>
                    )}
                    {row.folder && (
                      <span className="text-[var(--color-text-dim)]">
                        {row.folder}{" "}/{" "}
                      </span>
                    )}
                    <span
                      className={
                        row.tier === "root"
                          ? "text-[var(--color-accent)] font-semibold"
                          : row.tier === "playlists"
                          ? "text-[var(--color-text)] font-medium"
                          : "text-[var(--color-text-quiet)]"
                      }
                    >
                      {row.leaf}
                    </span>
                  </div>
                ))
              ) : (
                <div className="px-3 py-1 text-[11px] text-[var(--color-text-dim)] italic">
                  Crate names not loaded — Serato library may not be at this
                  drive's mount point.
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

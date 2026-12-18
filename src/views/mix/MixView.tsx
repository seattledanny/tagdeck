import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Lock,
  Pause,
  Play,
  Sparkles,
  Wand2,
} from "lucide-react";
import { useAudioPreview } from "../../hooks/useAudioPreview";
import {
  sortTracks,
  type MixResult,
  type SortMode,
  type TransitionStyle,
} from "../../lib/mix-algo";
import {
  transitionsAfter,
  type TransitionPair,
} from "../../lib/reputation";
import { BpmCell } from "../../components/cells/BpmCell";
import { EnergyCell } from "../../components/cells/EnergyCell";
import { classifyVariant, dominantVariant } from "../../lib/variants";
import { formatTrackDuration } from "../scrape/mock-playlist";
import { getKeyColor } from "../../lib/colors";
import { useMotion } from "../../hooks/useMotion";

export type MixViewTrack = {
  path: string;
  artist: string;
  title: string;
  filename?: string;
  bpm?: number | null;
  key?: string | null;
  energy?: number | null;
  duration?: number | null;
  crate_count?: number;
};

type Props = {
  tracks: MixViewTrack[];
  /** Source tracks the matcher couldn't find — rendered below the table
   *  as a dashed-border ghost section so the user can see what's been
   *  dropped from the mix. */
  missing?: Array<{ artist: string; title: string }>;
  onBackToMatch?: () => void;
  /** Publishes the user's mix arrangement to Crates. `order` is the
   *  applied permutation of indices into `tracks`, `locks` is the
   *  set of locked positions. Crates persists both into the SavedList
   *  and uses `order` to drive the published-to-Serato track order. */
  onContinueToCrates?: (arrangement: { order: number[]; locks: number[] }) => void;
};

type StackEntry = {
  field: "title" | "artist" | "bpm" | "key" | "energy" | "duration" | "source";
  dir: "asc" | "desc";
};

export function MixView({
  tracks,
  missing = [],
  onBackToMatch,
  onContinueToCrates,
}: Props) {
  const [stack, setStack] = useState<StackEntry[]>([]);
  const [smartMode, setSmartMode] = useState<SortMode | null>(null);
  const [transitionStyle, setTransitionStyle] = useState<TransitionStyle>("smooth");
  const [locks, setLocks] = useState<Set<number>>(new Set());
  const [appliedOrder, setAppliedOrder] = useState<number[] | null>(null);
  // Drag-drop state for manual reordering.
  const [dragFromPos, setDragFromPos] = useState<number | null>(null);
  const [dropTargetPos, setDropTargetPos] = useState<number | null>(null);
  // Position of the last-dropped row — used for a brief flash so the user
  // sees where it landed after the row reflow.
  const [flashPos, setFlashPos] = useState<number | null>(null);
  // Keyboard focus — Shift+ArrowUp/Down nudges the focused row.
  const [focusPos, setFocusPos] = useState<number | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  // P4 · Transitions for the focused row. Computed lazily on focus
  // change so the SQL only fires when the rail actually needs data.
  // The `focusedTrack` derivation is below the `order` declaration —
  // it's wired up there to keep the data flow in declaration order.
  const [transitions, setTransitions] = useState<TransitionPair[]>([]);

  // The "live" order: either the applied-mix order or the current stack-
  // sort order over the input.
  const order = useMemo<number[]>(() => {
    if (appliedOrder) return appliedOrder;
    if (stack.length === 0) return tracks.map((_, i) => i);
    const indices = tracks.map((_, i) => i);
    indices.sort((a, b) => {
      for (const lvl of stack) {
        const ta = tracks[a];
        const tb = tracks[b];
        const av = fieldValue(ta, lvl.field, a);
        const bv = fieldValue(tb, lvl.field, b);
        if (av === bv) continue;
        const cmp = compareValue(av, bv);
        return lvl.dir === "desc" ? -cmp : cmp;
      }
      return 0;
    });
    return indices;
  }, [tracks, stack, appliedOrder]);

  const mixResult = useMemo<MixResult>(() => {
    return {
      order,
      stats: computeStatsForOrder(tracks, order),
    };
  }, [tracks, order]);

  // Resolved focused track + transitions fetch — placed here so `order`
  // is already initialized by the useMemo above.
  const focusedTrack =
    focusPos != null && order[focusPos] != null
      ? tracks[order[focusPos]]
      : null;
  useEffect(() => {
    let cancelled = false;
    if (!focusedTrack?.path) {
      setTransitions([]);
      return;
    }
    transitionsAfter(focusedTrack.path, { limit: 6 }).then((rows) => {
      if (!cancelled) setTransitions(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [focusedTrack?.path]);

  const applySmart = () => {
    if (!smartMode) return;
    const locksList = Array.from(locks).sort((a, b) => a - b);
    const result = sortTracks(tracks, smartMode, transitionStyle, locksList);
    setAppliedOrder(result.order);
  };

  const toggleStack = (field: StackEntry["field"]) => {
    setAppliedOrder(null);
    setStack((prev) => {
      const idx = prev.findIndex((e) => e.field === field);
      if (idx === -1) return [...prev, { field, dir: "asc" }];
      if (prev[idx].dir === "asc") {
        const next = [...prev];
        next[idx] = { field, dir: "desc" };
        return next;
      }
      // Already desc → remove.
      return prev.filter((_, i) => i !== idx);
    });
  };

  const toggleLock = (i: number) => {
    setLocks((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  };

  // Nudge the focused row one slot in `direction`. Used by Shift+Arrow
  // keyboard control. No-op when the move would push past the table
  // bounds or when no row is focused.
  const nudge = (direction: -1 | 1) => {
    if (focusPos == null) return;
    const target = focusPos + direction;
    if (target < 0 || target >= order.length) return;
    const next = [...order];
    [next[focusPos], next[target]] = [next[target], next[focusPos]];

    const newLocks = new Set<number>();
    locks.forEach((lp) => {
      if (lp === focusPos) newLocks.add(target);
      else if (lp === target) newLocks.add(focusPos);
      else newLocks.add(lp);
    });

    setAppliedOrder(next);
    setLocks(newLocks);
    setFocusPos(target);
    setFlashPos(target);
    setTimeout(() => setFlashPos(null), 500);
  };

  // Listen for Shift+ArrowUp / Shift+ArrowDown anywhere in the view.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!e.shiftKey) return;
      if (e.key === "ArrowUp") {
        e.preventDefault();
        nudge(-1);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        nudge(1);
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        // plain arrow without shift — move focus only
        // (handled below)
      }
    };
    const focusOnly = (e: KeyboardEvent) => {
      if (e.shiftKey) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusPos((p) =>
          p == null ? 0 : Math.min(p + 1, order.length - 1),
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusPos((p) => (p == null ? 0 : Math.max(p - 1, 0)));
      }
    };
    window.addEventListener("keydown", handler);
    window.addEventListener("keydown", focusOnly);
    return () => {
      window.removeEventListener("keydown", handler);
      window.removeEventListener("keydown", focusOnly);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPos, order, locks]);

  // Auto-scroll the table when the user drags near the edge. Sampled
  // off the most-recent dragover via a ref so we don't re-bind every
  // frame.
  const edgeScrollRef = useRef({ active: false, dy: 0 });
  useEffect(() => {
    let raf = 0;
    const step = () => {
      if (edgeScrollRef.current.active && tableScrollRef.current) {
        tableScrollRef.current.scrollTop += edgeScrollRef.current.dy;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Drag-drop reordering — works against the live `order` array. The
  // dropped item lands at `dropTargetPos`. Drop on the same position is
  // a no-op. Locks travel with the row that was at that position so the
  // lock pins move with the user's intent.
  const finishDrop = () => {
    if (
      dragFromPos == null ||
      dropTargetPos == null ||
      dragFromPos === dropTargetPos
    ) {
      setDragFromPos(null);
      setDropTargetPos(null);
      return;
    }
    const next = [...order];
    const [item] = next.splice(dragFromPos, 1);
    // Adjust the target index when dragging downward — splicing the
    // source shifts later indices by 1.
    const adjusted =
      dropTargetPos > dragFromPos ? dropTargetPos - 1 : dropTargetPos;
    next.splice(adjusted, 0, item);

    // Carry locks: build a new lock set from the post-move positions.
    const newLocks = new Set<number>();
    locks.forEach((lp) => {
      // Determine the post-move position of this previously-locked row.
      let p = lp;
      if (lp === dragFromPos) p = adjusted;
      else {
        if (dragFromPos < lp) p -= 1;
        if (adjusted <= p) p += 1;
      }
      newLocks.add(p);
    });

    setAppliedOrder(next);
    setLocks(newLocks);
    setFlashPos(adjusted);
    setTimeout(() => setFlashPos(null), 700);
    setDragFromPos(null);
    setDropTargetPos(null);
  };

  if (tracks.length === 0) {
    return (
      <div className="h-full flex items-center justify-center text-[var(--color-text-dim)] text-[13px]">
        <div className="text-center">
          <p className="mb-2">No tracks selected yet.</p>
          <p className="text-[11px]">Match a playlist first, then return here to arrange.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-[var(--color-bg)] overflow-hidden">
      <div className="flex-1 flex overflow-hidden">
        {/* Track table */}
        <div
          ref={tableScrollRef}
          className="flex-1 overflow-y-auto"
          onDragOver={(e) => {
            if (dragFromPos != null) {
              e.preventDefault();
              // Edge auto-scroll. Sample the cursor's distance from the
              // top/bottom of the scrollable area — within 60px = scroll.
              const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
              const topGap = e.clientY - rect.top;
              const bottomGap = rect.bottom - e.clientY;
              const ZONE = 60;
              const MAX_SPEED = 14;
              let dy = 0;
              if (topGap < ZONE) {
                dy = -Math.round((1 - topGap / ZONE) * MAX_SPEED);
              } else if (bottomGap < ZONE) {
                dy = Math.round((1 - bottomGap / ZONE) * MAX_SPEED);
              }
              edgeScrollRef.current = { active: dy !== 0, dy };
            }
          }}
          onDragLeave={() => {
            edgeScrollRef.current = { active: false, dy: 0 };
          }}
          onDrop={() => {
            edgeScrollRef.current = { active: false, dy: 0 };
          }}
        >
          <TrackHeader stack={stack} onToggle={toggleStack} />
          <div className="px-4 py-2">
            {order.map((origIdx, pos) => {
              const t = tracks[origIdx];
              const isLocked = locks.has(pos);
              const isDragging = dragFromPos === pos;
              const isFlashing = flashPos === pos;
              const showIndicatorAbove = dropTargetPos === pos;
              const showIndicatorBelow =
                dropTargetPos === pos + 1 && pos === order.length - 1;
              const isFocused = focusPos === pos;
              return (
                <div key={`${t.path}-${pos}`}>
                  {showIndicatorAbove && <DropIndicator />}
                  <TrackRow
                    pos={pos + 1}
                    track={t}
                    isLocked={isLocked}
                    isDragging={isDragging}
                    isFlashing={isFlashing}
                    isFocused={isFocused}
                    onClick={() => setFocusPos(pos)}
                    onToggleLock={() => toggleLock(pos)}
                    draggable
                    onDragStart={() => {
                      setDragFromPos(pos);
                      setAppliedOrder(order);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      const rect = (
                        e.currentTarget as HTMLDivElement
                      ).getBoundingClientRect();
                      const before = e.clientY < rect.top + rect.height / 2;
                      const target = before ? pos : pos + 1;
                      if (dropTargetPos !== target) setDropTargetPos(target);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      finishDrop();
                    }}
                    onDragEnd={() => {
                      setDragFromPos(null);
                      setDropTargetPos(null);
                    }}
                  />
                  {showIndicatorBelow && <DropIndicator />}
                </div>
              );
            })}
            {missing.length > 0 && <MissingGhostSection missing={missing} />}
          </div>
        </div>

        {/* Side rail */}
        <MixRail
          stack={stack}
          onStackChange={(s) => {
            setAppliedOrder(null);
            setStack(s);
          }}
          smartMode={smartMode}
          onSmartModeChange={setSmartMode}
          transitionStyle={transitionStyle}
          onTransitionStyleChange={setTransitionStyle}
          onApplyMix={applySmart}
          stats={mixResult.stats}
          onReset={() => {
            setAppliedOrder(null);
            setStack([]);
            setLocks(new Set());
          }}
          focusedTrack={focusedTrack}
          transitions={transitions}
        />
      </div>

      <MixFooter
        trackCount={tracks.length}
        onBackToMatch={onBackToMatch}
        onSaveToCrates={() =>
          onContinueToCrates?.({
            order,
            locks: Array.from(locks).sort((a, b) => a - b),
          })
        }
      />
    </div>
  );
}

function fieldValue(
  t: MixViewTrack,
  field: StackEntry["field"],
  sourceIdx: number,
): number | string {
  switch (field) {
    case "title":
      return (t.title ?? "").toLowerCase();
    case "artist":
      return (t.artist ?? "").toLowerCase();
    case "bpm":
      return t.bpm ?? Infinity;
    case "key":
      return camelotSortKey(t.key);
    case "energy":
      return t.energy ?? Infinity;
    case "duration":
      return t.duration ?? Infinity;
    case "source":
      return sourceIdx;
  }
}

// Sort key for Camelot: 1A → 1B → 2A → 2B ... 12B so harmonic neighbors
// stack adjacent in the sorted list.
function camelotSortKey(key: string | null | undefined): number {
  if (!key) return 999;
  const m = /^(\d{1,2})\s*([ab])$/i.exec(key.trim());
  if (!m) return 999;
  const n = parseInt(m[1], 10);
  const letter = m[2].toLowerCase();
  return n * 2 + (letter === "a" ? 0 : 1);
}

function compareValue(a: number | string, b: number | string): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

function computeStatsForOrder(
  tracks: MixViewTrack[],
  order: number[],
): MixResult["stats"] {
  // Lean reuse of the algo's stat formula — duplicate of what
  // sortTracks does internally, applied to whatever the current order
  // is. Stack-sort and pure source-order both run through this.
  const mixTracks = tracks.map((t) => ({
    bpm: t.bpm ?? null,
    key: t.key ?? null,
    energy: t.energy ?? null,
  }));
  // Re-use sortTracks's stats path by invoking it with order pinned via
  // locks isn't clean — instead, recompute inline. We just need pairwise.
  if (order.length < 2)
    return {
      avg_key_distance: 0,
      max_bpm_jump: 0,
      smooth_transitions: 0,
      rough_transitions: 0,
    };
  // Re-use camelotDistance via mix-algo by sending a single-track sort
  // — but that recomputes order. Simplest: inline the math here.
  let keyDists: number[] = [];
  let bpmJumps: number[] = [];
  let smooth = 0;
  let rough = 0;
  for (let i = 0; i < order.length - 1; i++) {
    const a = mixTracks[order[i]];
    const b = mixTracks[order[i + 1]];
    const kd = simpleCamelot(a.key, b.key);
    if (a.key && b.key) keyDists.push(kd);
    let bd: number | null = null;
    if (a.bpm != null && b.bpm != null) {
      bd = Math.abs(a.bpm - b.bpm);
      bpmJumps.push(bd);
    }
    const effBd = bd ?? 5;
    if (kd <= 1 && effBd <= 5) smooth++;
    if (kd >= 3 || effBd >= 10) rough++;
  }
  return {
    avg_key_distance:
      keyDists.length === 0
        ? 0
        : Math.round((keyDists.reduce((a, b) => a + b, 0) / keyDists.length) * 100) /
          100,
    max_bpm_jump:
      bpmJumps.length === 0 ? 0 : Math.round(Math.max(...bpmJumps) * 100) / 100,
    smooth_transitions: smooth,
    rough_transitions: rough,
  };
}

function simpleCamelot(a: string | null, b: string | null): number {
  if (!a || !b) return 3;
  const pa = /^(\d{1,2})\s*([ab])$/i.exec(a.trim());
  const pb = /^(\d{1,2})\s*([ab])$/i.exec(b.trim());
  if (!pa || !pb) return 3;
  let ring = Math.abs(parseInt(pa[1], 10) - parseInt(pb[1], 10));
  ring = Math.min(ring, 12 - ring);
  const swap = pa[2].toLowerCase() === pb[2].toLowerCase() ? 0 : 1;
  return Math.min(ring + swap, 6);
}

// ─── Table header ──────────────────────────────────────────────────────────

function TrackHeader({
  stack,
  onToggle,
}: {
  stack: StackEntry[];
  onToggle: (f: StackEntry["field"]) => void;
}) {
  const levelOf = (f: StackEntry["field"]): number =>
    stack.findIndex((e) => e.field === f);
  const dirOf = (f: StackEntry["field"]): "asc" | "desc" | null => {
    const e = stack.find((x) => x.field === f);
    return e?.dir ?? null;
  };

  const Col = ({
    field,
    label,
    cls,
  }: {
    field: StackEntry["field"];
    label: string;
    cls?: string;
  }) => {
    const level = levelOf(field);
    const dir = dirOf(field);
    return (
      <button
        onClick={() => onToggle(field)}
        className={`flex items-center gap-1.5 px-3 py-2.5 text-[10px] tracking-[0.22em] uppercase font-semibold
                    transition-colors
                    ${level >= 0 ? "text-[var(--color-accent)]" : "text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]"}
                    ${cls ?? ""}`}
      >
        <span>{label}</span>
        {level >= 0 && (
          <>
            <span className="text-[var(--color-text-dim)]">{level + 1}</span>
            <span>{dir === "asc" ? "↑" : "↓"}</span>
          </>
        )}
      </button>
    );
  };

  return (
    <div className="grid grid-cols-[60px_44px_1fr_120px_70px_60px_60px_70px_40px]
                    items-center border-b border-[var(--color-border)]
                    bg-[var(--color-bg)]"
         style={{ position: "sticky", top: 0, zIndex: 1 }}>
      <div className="text-[9.5px] tracking-[0.22em] uppercase
                      text-[var(--color-text-dim)] font-semibold pl-3">#</div>
      <div />
      <Col field="title" label="Title / Artist" />
      <Col field="key" label="Key" cls="justify-center" />
      <Col field="bpm" label="BPM" cls="justify-end" />
      <Col field="energy" label="NRG" cls="justify-end" />
      <Col field="duration" label="Length" cls="justify-end" />
      <Col field="source" label="Source" cls="justify-end" />
      <div />
    </div>
  );
}

function DropIndicator() {
  return (
    <div className="h-[2px] my-[1px] rounded-full bg-[var(--color-accent)]
                    shadow-[0_0_8px_var(--color-accent)]" />
  );
}

function TrackRow({
  pos,
  track,
  isLocked,
  isDragging = false,
  isFlashing = false,
  isFocused = false,
  onClick,
  onToggleLock,
  draggable = false,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  pos: number;
  track: MixViewTrack;
  isLocked: boolean;
  isDragging?: boolean;
  isFlashing?: boolean;
  isFocused?: boolean;
  onClick?: () => void;
  onToggleLock: () => void;
  draggable?: boolean;
  onDragStart?: () => void;
  onDragOver?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDrop?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
}) {
  const v = classifyVariant(track.filename ?? "", track.title ?? "");
  const variant = dominantVariant(v);
  const keyColor = getKeyColor(track.key ?? null);
  const { playingPath, isPlaying, toggle } = useAudioPreview();
  const isThisPlaying = playingPath === track.path && isPlaying;
  const m = useMotion();
  return (
    <motion.div
      initial={{ opacity: 0, y: 2 }}
      animate={{
        opacity: isDragging ? 0.35 : 1,
        y: 0,
        backgroundColor: isFlashing
          ? "rgba(var(--color-accent-rgb), 0.18)"
          : "rgba(0,0,0,0)",
      }}
      transition={{
        ...(isFlashing ? m.tween("cinematic") : m.tween("quick")),
        backgroundColor: m.tween("cinematic"),
      }}
      draggable={draggable}
      onDragStart={(e) => {
        // motion.div's onDragStart is widened across pointer/touch/mouse
        // events because Framer can intercept drag — but we're using
        // HTML5 drag (motion.drag is off here), so it's actually a
        // DragEvent. Cast to grab dataTransfer.
        const ev = e as unknown as React.DragEvent<HTMLDivElement>;
        ev.dataTransfer.effectAllowed = "move";
        ev.dataTransfer.setData("text/plain", String(pos));
        onDragStart?.();
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      onClick={onClick}
      className={`group grid grid-cols-[60px_44px_1fr_120px_70px_60px_60px_70px_40px]
                  items-center px-0 py-1.5 rounded-md mb-1
                  border cursor-grab active:cursor-grabbing
                  ${
                    isFocused
                      ? "border-[var(--color-accent)] bg-[var(--color-accent)]/6"
                      : isLocked
                      ? "border-[var(--color-accent)]/40 bg-[var(--color-accent)]/8"
                      : "border-transparent hover:bg-[var(--color-surface)]"
                  }`}
    >
      {/* #/play hybrid — the position number is shown by default; on
          hover (or when THIS row is actively previewing) it swaps to a
          play/pause control wired to the global audio singleton. */}
      <div className="flex items-center justify-center">
        <span
          className={`tabular text-[12px] text-[var(--color-text-dim)]
                      ${isThisPlaying ? "hidden" : "group-hover:hidden"}`}
        >
          {String(pos).padStart(2, "0")}
        </span>
        <button
          type="button"
          aria-label={isThisPlaying ? "Pause preview" : "Preview"}
          onClick={(e) => {
            e.stopPropagation();
            void toggle(track.path);
          }}
          className={`w-7 h-7 rounded-full border
                     items-center justify-center transition-colors
                     ${
                       isThisPlaying
                         ? "flex border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-bg)]"
                         : "hidden group-hover:flex border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-bg)] hover:bg-[var(--color-accent)] hover:border-[var(--color-accent)]"
                     }`}
        >
          {isThisPlaying ? (
            <Pause size={11} fill="currentColor" />
          ) : (
            <Play size={11} fill="currentColor" />
          )}
        </button>
      </div>
      <div />
      <div className="min-w-0 pr-3">
        <div className="flex items-center gap-2 truncate">
          <span className="text-[var(--color-text)] truncate"
                style={{ fontFamily: "var(--font-serif)", fontSize: 16 }}>
            {track.title || "—"}
          </span>
          {variant && <InlineVariantPill variant={variant} />}
        </div>
        <div className="text-[10.5px] tracking-[0.15em] uppercase text-[var(--color-text-quiet)] mt-0.5"
             style={{ fontFamily: "var(--font-mono)" }}>
          {track.artist || "—"}
        </div>
      </div>
      {/* Key chip — colored by camelot */}
      <div className="flex items-center justify-center">
        {track.key ? (
          <span
            style={{
              background: keyColor ? `${keyColor}22` : undefined,
              color: keyColor ?? "var(--color-text-dim)",
              border: `1px solid ${keyColor ?? "var(--color-border)"}`,
            }}
            className="px-2 py-0.5 rounded-md text-[12px] font-bold tabular"
          >
            {track.key}
          </span>
        ) : (
          <span className="text-[var(--color-text-dim)]">—</span>
        )}
      </div>
      <div className="text-right">
        <BpmCell bpm={track.bpm ?? null} />
      </div>
      <div className="text-right">
        <EnergyCell energy={track.energy ?? null} />
      </div>
      <div className="text-right tabular text-[12px] text-[var(--color-text-dim)] pr-3">
        {track.duration ? formatTrackDuration(track.duration * 1000) : "—"}
      </div>
      <div className="text-right tabular text-[11px] text-[var(--color-text-dim)] pr-3">
        —
      </div>
      <div className="flex items-center justify-center">
        <button
          onClick={onToggleLock}
          aria-pressed={isLocked}
          className={`w-7 h-7 rounded-full border flex items-center justify-center transition-colors
                      ${
                        isLocked
                          ? "border-[var(--color-accent)] text-[var(--color-accent)] bg-[var(--color-accent)]/10"
                          : "border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent-quiet)]"
                      }`}
          title={isLocked ? "Unlock this position" : "Lock at this position"}
        >
          <Lock size={11} />
        </button>
      </div>
    </motion.div>
  );
}

function MissingGhostSection({
  missing,
}: {
  missing: Array<{ artist: string; title: string }>;
}) {
  return (
    <div className="mt-6 mb-2 rounded-md border border-dashed
                    border-[rgba(var(--color-error-rgb),0.3)] bg-[rgba(var(--color-error-rgb),0.04)] p-3">
      <div className="flex items-center gap-2 mb-2">
        <span className="text-[9px] tracking-[0.24em] uppercase font-semibold"
              style={{ color: "var(--color-error)" }}>
          ● Dropped from mix
        </span>
        <span className="text-[10.5px] text-[var(--color-text-dim)] tracking-[0.05em]">
          {missing.length} source {missing.length === 1 ? "track" : "tracks"}
          {" "}weren't matched and aren't in the crate.
        </span>
      </div>
      <div className="space-y-0.5">
        {missing.map((m, i) => (
          <div
            key={`miss-${i}`}
            className="grid grid-cols-[40px_1fr] items-center gap-3 px-2 py-1
                       rounded text-[12px] opacity-60"
          >
            <span className="tabular text-[10px] text-[var(--color-text-dim)]
                              text-center">
              ⃝
            </span>
            <div className="min-w-0 truncate">
              <span className="text-[var(--color-text-quiet)] line-through"
                    style={{ fontFamily: "var(--font-serif)", fontSize: 14 }}>
                {m.title || "—"}
              </span>
              <span className="mx-2 text-[var(--color-text-dim)]">·</span>
              <span className="text-[10.5px] tracking-[0.12em] uppercase
                                text-[var(--color-text-dim)] line-through"
                    style={{ fontFamily: "var(--font-mono)" }}>
                {m.artist || "—"}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function InlineVariantPill({
  variant,
}: {
  variant: "EDIT" | "REMIX" | "QH" | "SHORT" | "TRANSITION" | "TAG";
}) {
  const STYLE: Record<typeof variant, { bg: string; fg: string }> = {
    EDIT: { bg: "rgba(232, 160, 92, 0.22)", fg: "#f0b478" },
    REMIX: { bg: "rgba(153, 136, 227, 0.22)", fg: "#a99ce6" },
    QH: { bg: "rgba(95, 206, 189, 0.22)", fg: "#7fdac9" },
    SHORT: { bg: "rgba(95, 196, 220, 0.20)", fg: "#7fd5e6" },
    TRANSITION: { bg: "rgba(192, 132, 252, 0.20)", fg: "#c084fc" },
    TAG: { bg: "rgba(255, 213, 107, 0.22)", fg: "#ffd56b" },
  };
  const s = STYLE[variant];
  return (
    <span style={{ background: s.bg, color: s.fg }}
          className="px-1.5 h-[16px] rounded-[4px] inline-flex items-center
                     text-[9.5px] font-bold tracking-[0.08em] uppercase leading-none shrink-0">
      {variant}
    </span>
  );
}

// ─── Side rail ──────────────────────────────────────────────────────────────

function MixRail({
  stack,
  onStackChange,
  smartMode,
  onSmartModeChange,
  transitionStyle,
  onTransitionStyleChange,
  onApplyMix,
  stats,
  onReset,
  focusedTrack,
  transitions,
}: {
  stack: StackEntry[];
  onStackChange: (s: StackEntry[]) => void;
  smartMode: SortMode | null;
  onSmartModeChange: (m: SortMode | null) => void;
  transitionStyle: TransitionStyle;
  onTransitionStyleChange: (s: TransitionStyle) => void;
  onApplyMix: () => void;
  stats: MixResult["stats"];
  onReset: () => void;
  focusedTrack: MixViewTrack | null;
  transitions: TransitionPair[];
}) {
  return (
    <aside className="w-[300px] shrink-0 overflow-y-auto
                      border-l border-[var(--color-border)] bg-[var(--color-surface)]/30
                      p-4 space-y-5">
      {/* P4 · Transitions — lights up when a row is focused. */}
      {focusedTrack && (
        <Section label="Mixes well after">
          <div className="text-[11px] text-[var(--color-text-quiet)] mb-2 leading-snug">
            <span className="text-[var(--color-text)]"
                  style={{ fontFamily: "var(--font-serif)", fontSize: 14 }}>
              {focusedTrack.title || "—"}
            </span>
            <span className="text-[var(--color-text-dim)]"> · </span>
            <span className="uppercase tracking-[0.08em] text-[10px]">
              {focusedTrack.artist || "—"}
            </span>
          </div>
          {transitions.length === 0 ? (
            <div className="text-[11px] text-[var(--color-text-dim)] italic">
              No history yet. Play this track a few times to see what
              follows it well.
            </div>
          ) : (
            <div className="space-y-1.5">
              {transitions.map((t, i) => (
                <div key={`${t.next_path}-${i}`}
                     className="flex items-start justify-between gap-2
                                px-2 py-1.5 rounded-md
                                bg-[var(--color-surface-low)]
                                border border-[var(--color-border-quiet)]">
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] text-[var(--color-text)] truncate"
                         style={{ fontFamily: "var(--font-serif)", fontSize: 13 }}>
                      {t.next_title || "—"}
                    </div>
                    <div className="text-[10px] tracking-[0.08em] uppercase
                                    text-[var(--color-text-dim)] truncate">
                      {t.next_artist || "—"}
                    </div>
                  </div>
                  <span className="text-[var(--color-accent)] tabular text-[11px]
                                    flex items-center gap-1 shrink-0">
                    <ArrowRightLeft size={10} />
                    {t.count}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      {/* Stats */}
      <Section label="Mix stats">
        <div className="grid grid-cols-2 gap-2">
          <Stat
            label="Avg Key Δ"
            value={stats.avg_key_distance.toFixed(2)}
            good={stats.avg_key_distance <= 1.5}
            rough={stats.avg_key_distance >= 2.5}
          />
          <Stat
            label="Max BPM jump"
            value={stats.max_bpm_jump.toFixed(0)}
            good={stats.max_bpm_jump <= 6}
            rough={stats.max_bpm_jump >= 12}
          />
          <Stat
            label="Smooth"
            value={String(stats.smooth_transitions)}
            good={stats.smooth_transitions > 0}
          />
          <Stat
            label="Rough"
            value={String(stats.rough_transitions)}
            rough={stats.rough_transitions > 0}
          />
        </div>
      </Section>

      {/* Stack-sort levels */}
      <Section label="Stack sort">
        {stack.length === 0 ? (
          <p className="text-[11px] text-[var(--color-text-dim)] italic">
            Click any column header to add it to the stack.
          </p>
        ) : (
          <div className="space-y-1.5">
            {stack.map((e, i) => (
              <div key={`${e.field}-${i}`}
                   className="flex items-center gap-2 text-[11px]">
                <span className="w-5 h-5 rounded-md bg-[var(--color-accent)] text-[var(--color-bg)]
                                 flex items-center justify-center font-bold tabular">
                  {i + 1}
                </span>
                <span className="flex-1 text-[var(--color-text-quiet)] uppercase tracking-[0.15em]">
                  {e.field}
                </span>
                <button
                  onClick={() => {
                    const next = [...stack];
                    next[i] = { ...e, dir: e.dir === "asc" ? "desc" : "asc" };
                    onStackChange(next);
                  }}
                  className="px-1.5 py-0.5 rounded text-[var(--color-text-dim)]
                             hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)]"
                  title={e.dir}
                >
                  {e.dir === "asc" ? "↑" : "↓"}
                </button>
                <button
                  onClick={() => onStackChange(stack.filter((_, idx) => idx !== i))}
                  className="px-1.5 py-0.5 rounded text-[var(--color-text-dim)]
                             hover:text-[var(--color-error)] hover:bg-[var(--color-surface-hi)]"
                  title="Remove"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* Smart sort */}
      <Section label="Smart mix">
        <div className="space-y-1.5">
          <SmartButton
            label="Harmonic"
            icon={<Sparkles size={12} />}
            active={smartMode === "harmonic"}
            onClick={() =>
              onSmartModeChange(smartMode === "harmonic" ? null : "harmonic")
            }
          />
          <SmartButton
            label="BPM ramp"
            active={smartMode === "bpm_ramp"}
            onClick={() =>
              onSmartModeChange(smartMode === "bpm_ramp" ? null : "bpm_ramp")
            }
          />
          <SmartButton
            label="Energy curve"
            active={smartMode === "energy_curve"}
            onClick={() =>
              onSmartModeChange(
                smartMode === "energy_curve" ? null : "energy_curve",
              )
            }
          />
          <SmartButton
            label="Random"
            active={smartMode === "random"}
            onClick={() =>
              onSmartModeChange(smartMode === "random" ? null : "random")
            }
          />
        </div>
      </Section>

      {/* Transition style */}
      {smartMode && smartMode !== "random" && (
        <Section label="Transition style">
          <div className="space-y-1.5">
            {(
              [
                ["smooth", "Smooth"],
                ["build_to_peak", "Build to peak"],
                ["cool_down", "Cool down"],
                ["wedding_arc", "Wedding arc"],
              ] as Array<[TransitionStyle, string]>
            ).map(([v, l]) => (
              <SmartButton
                key={v}
                label={l}
                active={transitionStyle === v}
                onClick={() => onTransitionStyleChange(v)}
              />
            ))}
          </div>
        </Section>
      )}

      {/* Apply Mix */}
      <button
        onClick={onApplyMix}
        disabled={!smartMode}
        className={`w-full flex items-center justify-center gap-2 py-2.5 rounded-md
                    text-[11px] tracking-[0.22em] uppercase font-semibold
                    transition-colors
                    ${
                      smartMode
                        ? "bg-[var(--color-accent)] text-[var(--color-bg)] hover:brightness-110"
                        : "bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-dim)] cursor-not-allowed"
                    }`}
      >
        <Wand2 size={13} />
        Apply Mix
      </button>

      <Section label="Arrangement">
        <button
          onClick={onReset}
          className="text-[10.5px] tracking-[0.22em] uppercase font-semibold
                     px-3 py-1.5 rounded-md
                     border border-[var(--color-border)]
                     text-[var(--color-text-quiet)]
                     hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                     transition-colors"
        >
          Reset arrangement
        </button>
      </Section>
    </aside>
  );
}

function Section({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="text-[10px] tracking-[0.24em] uppercase text-[var(--color-text-dim)] font-semibold">
        {label}
      </div>
      {children}
    </div>
  );
}

function Stat({
  label,
  value,
  good = false,
  rough = false,
}: {
  label: string;
  value: string;
  good?: boolean;
  rough?: boolean;
}) {
  const color = good ? "var(--color-success)" : rough ? "var(--color-error)" : "var(--color-text)";
  return (
    <div className="rounded-md px-2.5 py-2 bg-[var(--color-surface-low)] border border-[var(--color-border-quiet)]">
      <div className="text-[9.5px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] font-semibold">
        {label}
      </div>
      <div className="tabular mt-0.5"
           style={{ fontFamily: "var(--font-display)", fontSize: 22, color }}>
        {value}
      </div>
    </div>
  );
}

function SmartButton({
  label,
  active,
  onClick,
  icon,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  icon?: React.ReactNode;
}) {
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className={`w-full flex items-center gap-2 px-3 py-2 rounded-md
                  text-[11px] tracking-[0.16em] uppercase font-semibold
                  transition-colors
                  ${
                    active
                      ? "bg-[var(--color-accent)] text-[var(--color-bg)]"
                      : "border border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]"
                  }`}
    >
      {icon}
      {label}
    </motion.button>
  );
}

function MixFooter({
  trackCount,
  onBackToMatch,
  onSaveToCrates,
}: {
  trackCount: number;
  onBackToMatch?: () => void;
  onSaveToCrates?: () => void;
}) {
  return (
    <div className="flex items-center justify-between px-6 py-3
                    border-t border-[var(--color-border)] bg-[var(--color-surface)]">
      <button
        onClick={onBackToMatch}
        className="flex items-center gap-2 px-3 py-1.5 rounded-md
                   border border-[var(--color-border)]
                   text-[11px] tracking-[0.18em] uppercase font-semibold
                   text-[var(--color-text-quiet)]
                   hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                   transition-colors"
      >
        <ArrowLeft size={12} />
        Match
      </button>
      <div className="text-[11px] tracking-[0.18em] uppercase text-[var(--color-text-quiet)] tabular">
        {trackCount} tracks
      </div>
      <motion.button
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.97 }}
        onClick={onSaveToCrates}
        className="flex items-center gap-2 px-4 py-2 rounded-md
                   bg-[var(--color-accent)] text-[var(--color-bg)]
                   text-[11px] tracking-[0.22em] uppercase font-semibold
                   hover:brightness-110 transition-colors"
      >
        Save to Crates
        <ArrowRight size={12} />
      </motion.button>
    </div>
  );
}

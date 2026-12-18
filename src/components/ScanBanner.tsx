import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { useMotion } from "../hooks/useMotion";

/**
 * Scan progress banner — pinball score wheels + label + filename + deltas.
 *
 * Two states drive the visuals via `state.kind`:
 *
 *   • "scanning"  — wheels tick live from `scanned`, filename shows
 *                   `currentFile`, deltas are hidden (we only know the
 *                   final tallies after the Rust scan_drive() returns).
 *   • "complete"  — wheels hold the final files_seen count, deltas
 *                   appear (added / updated / skipped + elapsed). The
 *                   host auto-clears this after ~6s.
 *
 * The wheels are six independent vertical cylinders (0–9). When a digit
 * changes we translate the strip via cubic-bezier overshoot — the classic
 * pinball-score "snap" — so the count ticks tactically instead of just
 * mutating in place.
 */
export type ScanBannerState =
  | {
      kind: "scanning";
      label: string;
      scanned: number;
      /** Total files to process — populated by the first `scan-progress`
       *  event the Rust scanner emits right after the directory walk.
       *  Zero until that event lands; the ETA hides until non-zero. */
      total: number;
      /** Wall-clock at scan start (Date.now()). Lets us derive a live
       *  throughput / ETA without round-tripping numbers from Rust. */
      startedAt: number;
      currentFile: string;
    }
  | {
      kind: "complete";
      label: string;
      scanned: number;
      added: number;
      updated: number;
      removed: number;
      skipped: number;
      elapsedMs: number;
      coversAdded: number;
      coversBytesAdded: number;
    };

export function ScanBanner({
  state,
  onCancel,
}: {
  state: ScanBannerState;
  onCancel?: () => void;
}) {
  const m = useMotion();
  const isComplete = state.kind === "complete";
  const filename =
    state.kind === "scanning"
      ? prettyFilename(state.currentFile) || "Discovering files…"
      : "Scan complete";

  // Smoothly walk the displayed count from where it is toward `state.scanned`
  // via requestAnimationFrame. The Rust scanner only emits a `scan-progress`
  // event every 100 files, so without this the wheels would jump in chunks
  // of 100 — this turns each jump into a smooth ~500ms tween (capped at
  // ~5 files/frame) so the pinball wheels tick continuously.
  const displayed = useSmoothCount(state.scanned);

  // Throughput-based ETA. Only meaningful once we've actually processed
  // some files this scan and we know the total. Surfaces as "est 1m 32s".
  const eta = useEta(state);

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{
        height: m.spring.smooth,
        opacity: m.tween("quick"),
      }}
      style={{ overflow: "hidden" }}
      className="border-b border-[var(--color-border-quiet)]"
    >
      <div
        className="grid items-center gap-x-5 px-6 py-3"
        style={{
          gridTemplateColumns: "auto 1fr auto",
          background:
            "linear-gradient(180deg, rgba(var(--color-accent-rgb), 0.08) 0%, var(--color-bg) 100%)",
        }}
      >
        <PinballScoreboard count={displayed} />

        <div className="min-w-0">
          <div
            className="text-[9.5px] tracking-[0.28em] uppercase font-bold mb-1 flex items-center gap-3"
            style={{
              color: isComplete
                ? "var(--color-success)"
                : "var(--color-accent)",
            }}
          >
            <span>
              {isComplete ? "Scan complete · " : "Scanning · "}
              <span style={{ color: "var(--color-text)" }}>{state.label}</span>
            </span>
            {state.kind === "scanning" && state.total > 0 && (
              <span className="text-[var(--color-text-dim)] font-semibold tabular normal-case tracking-normal">
                {displayed.toLocaleString()}{" "}
                <span style={{ color: "var(--color-text-dim)" }}>/</span>{" "}
                {state.total.toLocaleString()}
                {eta && (
                  <>
                    {" · est "}
                    <span style={{ color: "var(--color-accent)" }}>{eta}</span>
                  </>
                )}
              </span>
            )}
          </div>
          <div className="text-[11px] font-mono text-[var(--color-text-quiet)] truncate">
            {filename}
          </div>
        </div>

        {state.kind === "scanning" && onCancel && (
          <button
            onClick={onCancel}
            title="Cancel scan (partial progress is kept)"
            aria-label="Cancel scan"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                       border border-[var(--color-border)] text-[var(--color-text-quiet)]
                       text-[10px] tracking-[0.22em] uppercase font-semibold
                       hover:text-[var(--color-error)] hover:border-[var(--color-error)]
                       transition-colors"
          >
            <X size={11} />
            Cancel
          </button>
        )}

        {isComplete && (
          <div className="flex flex-col gap-1 text-right font-mono text-[11px] tabular">
            <DeltaRow k="Added"   n={state.added}   className="text-[var(--color-success)]" />
            <DeltaRow k="Updated" n={state.updated} className="text-[var(--color-accent)]" />
            {state.removed > 0 && (
              <DeltaRow k="Removed" n={state.removed} className="text-[var(--color-error)]" />
            )}
            <DeltaRow k="Skipped" n={state.skipped} className="text-[var(--color-text-dim)]" />
            {state.coversAdded > 0 && (
              <div className="flex items-center justify-end gap-2">
                <span className="text-[8.5px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
                  Covers
                </span>
                <span className="text-[var(--color-accent)]">
                  +{state.coversAdded.toLocaleString()}
                  <span className="text-[var(--color-text-dim)] ml-1">
                    · {humanBytes(state.coversBytesAdded)}
                  </span>
                </span>
              </div>
            )}
            <div className="text-[9px] text-[var(--color-text-dim)] tracking-[0.22em] uppercase mt-1">
              {(state.elapsedMs / 1000).toFixed(1)}s
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}

function DeltaRow({
  k,
  n,
  className,
}: {
  k: string;
  n: number;
  className: string;
}) {
  return (
    <div className="flex items-center justify-end gap-2">
      <span className="text-[8.5px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
        {k}
      </span>
      <span className={className}>{n.toLocaleString()}</span>
    </div>
  );
}

/** Strip absolute prefix + extension noise so the ticker reads as a song
 *  title rather than a path. Falls back to the raw value on weird input. */
function prettyFilename(p: string): string {
  if (!p) return "";
  const slash = p.lastIndexOf("/");
  return slash >= 0 ? p.slice(slash + 1) : p;
}

/** Walk an internal counter toward `target` at ~60fps via rAF. The
 *  Rust scanner only emits a `scan-progress` event every 100 files,
 *  so without this the pinball wheels would jump in 100s. We catch up
 *  in proportion to the gap (min 1 file/frame, max ~10% of the gap)
 *  so small jumps are crisp and big jumps don't take seconds to settle. */
function useSmoothCount(target: number): number {
  const [displayed, setDisplayed] = useState(target);
  const displayedRef = useRef(target);
  const targetRef = useRef(target);
  targetRef.current = target;

  // A fresh banner mount or a banner reset to 0 (new scan begun) should
  // snap, not animate, to avoid a 30-frame rewind from a prior count.
  useEffect(() => {
    if (target === 0) {
      displayedRef.current = 0;
      setDisplayed(0);
    }
  }, [target]);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const cur = displayedRef.current;
      const tgt = targetRef.current;
      if (cur < tgt) {
        const gap = tgt - cur;
        // Catch up in ~30 frames (≈ half a second) regardless of gap
        // size, with a 1-file floor so small gaps still resolve.
        const step = Math.max(1, Math.ceil(gap / 30));
        const next = Math.min(tgt, cur + step);
        displayedRef.current = next;
        setDisplayed(next);
      } else if (cur > tgt) {
        // Target moved backward (new scan started). Snap.
        displayedRef.current = tgt;
        setDisplayed(tgt);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  return displayed;
}

/** Throughput-based ETA — returns "1m 32s" or null when we don't have
 *  enough data yet (no `total` from the discovery event, or no files
 *  processed yet this scan). Recomputes every second so the user sees
 *  the estimate refine as the scan settles. */
function useEta(state: ScanBannerState): string | null {
  // Tick every second so the ETA recomputes against `Date.now()`.
  const [, setNow] = useState(0);
  useEffect(() => {
    if (state.kind !== "scanning") return;
    const id = window.setInterval(() => setNow((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [state.kind]);

  if (state.kind !== "scanning") return null;
  if (state.total <= 0) return null;
  const elapsedMs = Date.now() - state.startedAt;
  if (elapsedMs < 1500) return null; // too noisy to trust before ~1.5s
  const remaining = state.total - state.scanned;
  if (remaining <= 0) return null;
  const rate = state.scanned / (elapsedMs / 1000); // files/sec
  if (!isFinite(rate) || rate <= 0) return null;
  const etaSec = Math.round(remaining / rate);
  return formatDuration(etaSec);
}

function formatDuration(totalSec: number): string {
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m < 60) return s ? `${m}m ${s}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? `${h}h ${mm}m` : `${h}h`;
}

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// ─── Pinball score wheels ──────────────────────────────────────────
// Six fixed-width digit cylinders. We zero-pad the count so the strip
// never shifts horizontally as the number grows. Each digit independently
// scrolls 0-9 vertically with overshoot when the displayed digit changes.

const WHEEL_COUNT = 6;
const WHEEL_HEIGHT = 50; // px per digit cell

function PinballScoreboard({ count }: { count: number }) {
  const digits = useMemo(() => zeroPad(count, WHEEL_COUNT), [count]);
  return (
    <div
      className="inline-flex gap-[3px] p-2 rounded-md"
      style={{
        background:
          "linear-gradient(180deg, rgba(var(--color-accent-rgb), 0.18) 0%, var(--color-bg) 100%)",
        boxShadow:
          "inset 0 0 16px rgba(0,0,0,0.8), 0 0 0 1px var(--color-border), 0 0 24px rgba(var(--color-accent-rgb), 0.20)",
      }}
    >
      {digits.split("").map((d, i) => (
        <Wheel key={i} digit={parseInt(d, 10)} />
      ))}
    </div>
  );
}

function Wheel({ digit }: { digit: number }) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  // Track the last digit we *displayed* (independent of `digit` prop) so
  // we can decide whether to animate. On first mount we snap (no animation).
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <div
      className="relative overflow-hidden rounded-[3px]"
      style={{
        width: 30,
        height: WHEEL_HEIGHT,
        background: "var(--color-bg)",
        boxShadow: "inset 0 0 6px rgba(0,0,0,0.7)",
        borderTop: "1px solid rgba(var(--color-accent-rgb), 0.18)",
        borderBottom: "1px solid rgba(var(--color-accent-rgb), 0.18)",
      }}
    >
      <div
        ref={stripRef}
        style={{
          transform: `translateY(${-digit * WHEEL_HEIGHT}px)`,
          transition: mounted
            ? "transform 0.32s cubic-bezier(0.2, 0.9, 0.3, 1.4)"
            : "none",
          willChange: "transform",
        }}
      >
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
          <div
            key={d}
            className="flex items-center justify-center"
            style={{
              height: WHEEL_HEIGHT,
              fontFamily: "var(--font-display)",
              fontSize: 32,
              lineHeight: 1,
              color: "var(--color-accent)",
              textShadow: "0 0 10px rgba(var(--color-accent-rgb), 0.6)",
            }}
          >
            {d}
          </div>
        ))}
      </div>
      {/* Glass highlight */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "linear-gradient(180deg, rgba(255,255,255,0.10) 0%, rgba(255,255,255,0) 30%, rgba(0,0,0,0.5) 100%)",
        }}
      />
    </div>
  );
}

function zeroPad(n: number, width: number): string {
  const s = String(Math.max(0, Math.floor(n)));
  return s.length >= width ? s.slice(-width) : "0".repeat(width - s.length) + s;
}

/** Convenience wrapper around AnimatePresence — host can render <ScanBanner>
 *  conditionally and get an in/out spring without re-typing the shell. */
export function ScanBannerSlot({
  state,
  onCancel,
}: {
  state: ScanBannerState | null;
  onCancel?: () => void;
}) {
  return (
    <AnimatePresence initial={false}>
      {state && (
        <ScanBanner key="scan-banner" state={state} onCancel={onCancel} />
      )}
    </AnimatePresence>
  );
}

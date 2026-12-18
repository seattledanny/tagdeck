/**
 * Processed / Sections badges for the Groovix suite-integration slice.
 *
 * Visual language (house tokens):
 *   • Processed  — Clean AND Cues. Green `--color-success` check pill,
 *                  matching the "C" (Clean) marker chip elsewhere.
 *   • assumed    — when Clean rests only on the legacy PN+MIK assumption
 *                  (no `_PN` suffix / measured loudness), the pill is
 *                  outline-only so *verified* reads brighter than *assumed*.
 *   • Sections   — a separate, subtle "S" chip (accent tint). Its ABSENCE
 *                  never affects Processed — it's the new pipeline step.
 *   • Unprocessed— a dim dot so the freshly-ripped inbox stands out.
 *
 * A hover pop-tip (portalled, like MarkersCell's) breaks down Clean · Cues ·
 * Sections individually. The Inspector uses <ProcessingBreakdown> for the
 * same three lines inline.
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import type { Track } from "../lib/db";
import {
  computeProcessing,
  getAssumeLegacyClean,
  type ProcessingStatus,
} from "../lib/processing";

function statusFor(track: Track): ProcessingStatus {
  return computeProcessing(track, {
    assumeLegacyClean: getAssumeLegacyClean(),
  });
}

const CLEAN_LABEL: Record<ProcessingStatus["cleanReason"], string> = {
  "pn-suffix": "Platinum Notes (PN suffix)",
  "loudness-flag": "Platinum Notes (measured loudness)",
  "legacy-assumed": "Assumed (legacy PN + MIK)",
  none: "Not cleaned",
};

// ── Portal hover-tip (mirrors MarkersCell.HoverTip) ─────────────────────────
function HoverPanel({
  panel,
  children,
}: {
  panel: React.ReactNode;
  children: React.ReactNode;
}) {
  const [hover, setHover] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <span
        onMouseEnter={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setPos({ x: r.left + r.width / 2, y: r.top });
          setHover(true);
        }}
        onMouseLeave={() => setHover(false)}
        className="inline-flex items-center"
      >
        {children}
      </span>
      {hover &&
        pos &&
        createPortal(
          <div
            className="fixed z-[100] pointer-events-none"
            style={{
              left: pos.x,
              top: pos.y,
              transform: "translate(-50%, calc(-100% - 8px))",
            }}
          >
            <div
              className="relative rounded-lg border border-[var(--color-border)]
                         bg-[var(--color-surface)]
                         shadow-[0_12px_36px_rgba(0,0,0,0.5)]
                         px-3 py-2 min-w-[168px]"
            >
              {panel}
              <span
                aria-hidden
                className="absolute left-1/2 -translate-x-1/2 -bottom-1
                           w-2 h-2 rotate-45
                           bg-[var(--color-surface)]
                           border-r border-b border-[var(--color-border)]"
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

function BreakdownRow({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "good" | "assumed" | "muted";
}) {
  const color =
    tone === "good"
      ? "var(--color-success)"
      : tone === "assumed"
        ? "var(--color-accent)"
        : "var(--color-text-dim)";
  return (
    <div className="flex items-center justify-between gap-4 py-0.5">
      <span className="text-[10px] tracking-[0.18em] uppercase text-[var(--color-text-dim)]">
        {label}
      </span>
      <span
        className="text-[11px] font-semibold text-right"
        style={{ color }}
      >
        {value}
      </span>
    </div>
  );
}

function BreakdownPanel({ s }: { s: ProcessingStatus }) {
  return (
    <div>
      <div
        className="text-[9px] tracking-[0.22em] uppercase font-semibold mb-1.5 pb-1
                   border-b border-[var(--color-border-quiet)]"
        style={{ color: s.processed ? "var(--color-success)" : "var(--color-text-dim)" }}
      >
        {s.processed ? "Processed" : "Not processed"}
      </div>
      <BreakdownRow
        label="Clean"
        value={
          s.clean ? (s.cleanAssumed ? "assumed" : "yes") : "no"
        }
        tone={s.clean ? (s.cleanAssumed ? "assumed" : "good") : "muted"}
      />
      <div className="text-[9px] text-[var(--color-text-dim)] -mt-0.5 mb-1 text-right italic">
        {CLEAN_LABEL[s.cleanReason]}
      </div>
      <BreakdownRow
        label="Cues"
        value={s.cues ? `${s.cueCount}` : "none"}
        tone={s.cues ? "good" : "muted"}
      />
      <BreakdownRow
        label="Sections"
        value={s.sections ? "yes" : "–"}
        tone={s.sections ? "good" : "muted"}
      />
    </div>
  );
}

// ── Compact pill for the library table's "Prep" column ──────────────────────
export function ProcessedBadge({ track }: { track: Track }) {
  const s = statusFor(track);
  return (
    <HoverPanel panel={<BreakdownPanel s={s} />}>
      <span className="inline-flex items-center gap-1">
        {s.processed ? (
          <span
            className={`inline-flex items-center justify-center gap-0.5 h-[18px] px-1 rounded-[5px]
                        text-[9px] font-bold leading-none
                        ${
                          s.cleanAssumed
                            ? "border border-[var(--color-success)]/50 text-[var(--color-success)]"
                            : "text-[var(--color-success)]"
                        }`}
            style={
              s.cleanAssumed
                ? undefined
                : { background: "rgba(var(--color-success-rgb), 0.18)" }
            }
            aria-label={s.cleanAssumed ? "Processed (assumed)" : "Processed"}
          >
            <Check size={11} strokeWidth={3} />
          </span>
        ) : (
          <span
            className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--color-text-dim)] opacity-50"
            aria-label="Unprocessed"
          />
        )}
        {s.sections && (
          <span
            className="inline-flex items-center justify-center w-[14px] h-[18px] rounded-[5px]
                       text-[9.5px] font-bold leading-none
                       text-[var(--color-accent)]"
            style={{ background: "rgba(var(--color-accent-rgb), 0.16)" }}
            aria-label="Has sections"
          >
            S
          </span>
        )}
      </span>
    </HoverPanel>
  );
}

// ── Inline three-line breakdown for the Inspector overview ───────────────────
export function ProcessingBreakdown({ track }: { track: Track }) {
  const s = statusFor(track);
  return (
    <div className="pt-2 border-t border-[var(--color-border-quiet)]">
      <div className="flex items-center justify-between mb-1">
        <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
          Prep
        </div>
        {s.processed ? (
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px]
                       tracking-[0.18em] uppercase font-semibold text-[var(--color-success)]"
            style={{ background: "rgba(var(--color-success-rgb), 0.16)" }}
          >
            <Check size={10} strokeWidth={3} />
            Processed{s.cleanAssumed ? " ·" : ""}
            {s.cleanAssumed && (
              <span className="opacity-70 tracking-normal normal-case font-normal">
                assumed
              </span>
            )}
          </span>
        ) : (
          <span className="text-[9px] tracking-[0.18em] uppercase font-semibold text-[var(--color-text-dim)]">
            Unprocessed
          </span>
        )}
      </div>
      <div className="space-y-0.5">
        <PrepLine label="Clean" ok={s.clean} assumed={s.cleanAssumed} detail={CLEAN_LABEL[s.cleanReason]} />
        <PrepLine label="Cues" ok={s.cues} detail={s.cues ? `${s.cueCount} cue${s.cueCount === 1 ? "" : "s"}` : "none"} />
        <PrepLine label="Sections" ok={s.sections} detail={s.sections ? "analyzed" : "not yet — new step"} />
      </div>
    </div>
  );
}

function PrepLine({
  label,
  ok,
  assumed = false,
  detail,
}: {
  label: string;
  ok: boolean;
  assumed?: boolean;
  detail: string;
}) {
  const color = ok
    ? assumed
      ? "var(--color-accent)"
      : "var(--color-success)"
    : "var(--color-text-dim)";
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <span
        className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full shrink-0"
        style={{
          background: ok ? `${color}22` : "transparent",
          border: ok ? "none" : "1px solid var(--color-border)",
        }}
      >
        {ok && <Check size={9} strokeWidth={3} style={{ color }} />}
      </span>
      <span className="text-[var(--color-text-quiet)] w-[52px]">{label}</span>
      <span className="text-[var(--color-text-dim)] truncate">{detail}</span>
    </div>
  );
}

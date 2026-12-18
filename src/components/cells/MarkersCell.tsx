import { useState } from "react";
import { createPortal } from "react-dom";
import type { Track } from "../../lib/db";
import { classifyVariant, dominantVariant } from "../../lib/variants";

// Variant chip — single-letter, color-coded per variant. Compact (matches
// the Clean/Dirty letter chips below) so multiple flags don't blow out
// the column. Hover surfaces the full name in a themed pop-tip.
type Variant = "EDIT" | "REMIX" | "QH" | "SHORT" | "TRANSITION" | "TAG";
const VARIANT_STYLE: Record<
  Variant,
  { bg: string; fg: string; letter: string; label: string }
> = {
  EDIT:       { bg: "rgba(232, 160, 92, 0.22)", fg: "#f0b478", letter: "E", label: "Edit" },
  REMIX:      { bg: "rgba(153, 136, 227, 0.22)", fg: "#a99ce6", letter: "R", label: "Remix" },
  QH:         { bg: "rgba(95, 206, 189, 0.22)",  fg: "#7fdac9", letter: "Q", label: "Quick Hit" },
  SHORT:      { bg: "rgba(95, 196, 220, 0.20)",  fg: "#7fd5e6", letter: "S", label: "Short edit" },
  TRANSITION: { bg: "rgba(192, 132, 252, 0.20)", fg: "#c084fc", letter: "T", label: "Transition" },
  TAG:        { bg: "rgba(255, 213, 107, 0.22)", fg: "#ffd56b", letter: "G", label: "DJ Tag" },
};

// Small themed hover-tip — portals to body so the table's contain:strict
// scroll container doesn't clip it. Anchors above the wrapped element.
function HoverTip({
  label,
  children,
}: {
  label: string;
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
              transform: "translate(-50%, calc(-100% - 6px))",
            }}
          >
            <div
              className="relative px-2 py-1 rounded-md
                         border border-[var(--color-border)]
                         bg-[var(--color-surface)]
                         shadow-[0_8px_24px_rgba(0,0,0,0.45)]
                         text-[10px] tracking-[0.18em] uppercase font-semibold
                         text-[var(--color-text-quiet)] whitespace-nowrap"
            >
              {label}
              <span
                aria-hidden
                className="absolute left-1/2 -translate-x-1/2 -bottom-1
                           w-1.5 h-1.5 rotate-45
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

function VariantChip({ variant }: { variant: Variant }) {
  const s = VARIANT_STYLE[variant];
  return (
    <HoverTip label={s.label}>
      <span
        style={{ background: s.bg, color: s.fg }}
        className="w-[18px] h-[18px] rounded-[5px] flex items-center justify-center
                   text-[10px] font-bold leading-none"
        aria-label={s.label}
      >
        {s.letter}
      </span>
    </HoverTip>
  );
}

// Boolean-tag pill for clean/dirty markers — secondary signals next to the
// dominant variant. Smaller letter chip, distinct tints.
type Tag = "C" | "D";
const TAG_STYLE: Record<Tag, { bg: string; fg: string; label: string }> = {
  C: { bg: "rgba(95, 209, 144, 0.20)", fg: "#5fd190", label: "Clean" },
  D: { bg: "rgba(217, 104, 104, 0.20)", fg: "#d96868", label: "Dirty" },
};

function TagChip({ tag }: { tag: Tag }) {
  const s = TAG_STYLE[tag];
  return (
    <HoverTip label={s.label}>
      <span
        style={{ background: s.bg, color: s.fg }}
        className="w-[14px] h-[18px] rounded-[5px] flex items-center justify-center
                   text-[9.5px] font-bold leading-none"
        aria-label={s.label}
      >
        {tag}
      </span>
    </HoverTip>
  );
}

export function MarkersCell({ track }: { track: Track }) {
  // Use the real variant classifier so this cell agrees with the auto-pick
  // logic in the matcher. Fall back to the raw variant_* columns when the
  // classifier returns nothing (rare — only for tracks with no filename
  // markers but a flag set elsewhere).
  const v = classifyVariant(track.filename ?? "", track.title ?? "");
  // Fall back to raw variant_* columns when the filename-based classifier
  // returns nothing. Intro folds into Edit (single dominant variant).
  const variant =
    dominantVariant(v) ??
    (track.variant_remix
      ? "REMIX"
      : track.variant_edit || track.variant_intro
      ? "EDIT"
      : null);

  const showClean = v.clean || !!track.variant_clean;
  const showDirty = v.dirty || !!track.variant_dirty;

  return (
    <div className="flex items-center gap-1">
      {variant ? <VariantChip variant={variant} /> : null}
      {showClean ? <TagChip tag="C" /> : null}
      {showDirty ? <TagChip tag="D" /> : null}
    </div>
  );
}

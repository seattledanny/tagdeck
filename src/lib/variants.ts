/**
 * Variant classification — what kind of DJ-relevant version is this file?
 *
 * Direct TS port of dj_crates/normalize.classify_variant + the marker
 * lists in dj_crates/config. Marker tables are intentionally generous —
 * better to over-tag candidates so they surface alongside originals.
 *
 * Sub-type flags (qh / short / remix / transition) can overlap with each
 * other and with the general "edit" catch-all. UI picks the most specific
 * to display.
 */

// All of edit/remix/transition/short/long/qh are "DJ edits" semantically —
// edit is the parent category, the rest are sub-types. dominantVariant
// picks the most specific for display. Clean/Dirty are orthogonal flags
// that can apply to any edit.
export type VariantFlags = {
  edit: boolean;        // general DJ edit catch-all (parent)
  qh: boolean;          // Quick Hit — short chopped-up DJ versions
  short: boolean;       // radio cut / short version (NOT QH)
  long: boolean;        // extended / long version (peer of short)
  remix: boolean;
  transition: boolean;  // BPM-bridge transition tracks
  clean: boolean;
  dirty: boolean;
  intro: boolean;       // legacy — now folded into edit
  tag: boolean;         // DJ-tag drop (vocal stamp / branded intro)
};

const DJ_EDIT_MARKERS = [
  "marty mar edit", "christyle edit", "kutt edit", "rowshay edit",
  "phase edit", "dj edit", "redrum", "re-edit", "intro-clean", "intro clean",
  "(edit)", " edit)", "(intro)", "intro)", "[intro]", "[intro ", "intro]",
  "tommy simone edit", "greg j edit", "doc adam edit", "elad edit",
  "jd edit", "vm edit", "[vm edit]", "punto g edit", "fuseamania",
];

const REMIX_MARKERS = [
  "(remix)", " remix)", "(mix)", "(rmx)", "vip mix", "extended mix",
];

const CLEAN_MARKERS = ["(clean)", " clean]", "[clean]"];
const DIRTY_MARKERS = ["(dirty)", " dirty]", "[dirty]"];

const QH_MARKERS = [
  "(qh)", "(quick hit)", "(quick hitter)", " qh)", "[qh]",
];

const SHORT_EDIT_MARKERS = [
  "(short edit)", "(short version)", "(short cut)", " short edit)",
  "(short)", "[short edit]", "[short]",
];

const LONG_EDIT_MARKERS = [
  "(long edit)", "(long version)", " long edit)",
  "(long)", "[long edit]", "[long]", "(extended edit)", "[extended]",
];

// "DJ tag" — vocal-stamp / branded intro versions. Some services ship
// these as separate files alongside the clean cut.
const TAG_MARKERS = [
  "(tag)", "[tag]", "(tagged)", "[tagged]", " tag)", " tagged)",
  "(dj tag)", "[dj tag]",
];

function isTransition(hay: string): boolean {
  if (hay.includes("transition")) return true;
  // BPM-bridge pattern: e.g. "(128-97 BPM)" or "(120-124)".
  const re = /\b(\d{2,3})\s*[-–]\s*(\d{2,3})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(hay)) !== null) {
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    if (a >= 60 && a <= 200 && b >= 60 && b <= 200) {
      const ctxStart = Math.max(0, m.index - 6);
      const ctx = hay.slice(ctxStart, m.index + m[0].length + 6);
      if (ctx.includes("(") || ctx.includes("[") || ctx.includes("bpm")) {
        return true;
      }
    }
  }
  return false;
}

function any(hay: string, markers: string[]): boolean {
  for (const m of markers) {
    if (hay.includes(m)) return true;
  }
  return false;
}

export function classifyVariant(
  filename: string,
  titleTag: string = "",
): VariantFlags {
  const hay = `${filename} ${titleTag}`.toLowerCase();
  const is_qh = any(hay, QH_MARKERS);
  const is_short = any(hay, SHORT_EDIT_MARKERS);
  const is_long = any(hay, LONG_EDIT_MARKERS);
  const is_remix = any(hay, REMIX_MARKERS);
  const is_transition = isTransition(hay);
  const is_clean = any(hay, CLEAN_MARKERS);
  const is_dirty = any(hay, DIRTY_MARKERS);
  const is_tag = any(hay, TAG_MARKERS);
  // Intro folds into edit (an intro mix IS an edit). All sub-types
  // (qh / short / long / remix / transition) also set the parent edit
  // flag so "is this a DJ edit?" answers yes for any of them.
  const is_intro =
    (hay.includes("intro") && hay.includes("(intro")) ||
    hay.includes(" intro)") ||
    hay.includes("[intro");
  const is_edit =
    any(hay, DJ_EDIT_MARKERS) ||
    is_intro ||
    is_qh ||
    is_short ||
    is_long ||
    is_remix ||
    is_transition;
  return {
    edit: is_edit,
    qh: is_qh,
    short: is_short,
    long: is_long,
    remix: is_remix,
    transition: is_transition,
    clean: is_clean,
    dirty: is_dirty,
    intro: is_intro,
    tag: is_tag,
  };
}

/** Pick the most specific variant for a one-letter / short-pill display.
 * Returns null when the track is plain (no variant flags). Intro and
 * Long both fold into EDIT — they're still detected (the flags stay on
 * VariantFlags + contribute to is_edit) but they don't get their own
 * display letter. Short stays separate because the radio-cut shape is
 * meaningfully different at-a-glance from a full edit. */
export function dominantVariant(
  v: VariantFlags,
): "EDIT" | "REMIX" | "QH" | "SHORT" | "TRANSITION" | "TAG" | null {
  if (v.qh) return "QH";
  if (v.transition) return "TRANSITION";
  if (v.remix) return "REMIX";
  if (v.short) return "SHORT";
  if (v.tag) return "TAG";
  if (v.edit) return "EDIT";
  return null;
}

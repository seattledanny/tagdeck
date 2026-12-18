/**
 * Filter system — chip rail + drawers.
 *
 * Restructured 2026-05-27 to match the CrateScrape "Edits" pattern: a
 * single Edits▾ drawer with two structured rows (TYPE + CLEANNESS),
 * replacing the three independent toggle pills (DJ Edit / Clean / Remix).
 * The dual-axis classification reflects how DJs actually think — "give
 * me a clean edit of X" — and lines up with the variant_* columns in
 * the tracks table.
 */
// Edit is the parent / catch-all; QH / Short / Remix / Transition are
// sub-types. Intro folds into Edit (see classifyVariant). Mirrors the
// markers-cell letter set so the filter pills match the row chips.
export type EditType = "edit" | "qh" | "short" | "remix" | "transition";
export type Cleanness = "clean" | "dirty" | "none";

export type FilterState = {
  editTypes: Set<EditType>;
  cleanness: Set<Cleanness>;
  bpmBuckets: Set<string>;
  camelotKeys: Set<string>;
  energy: Set<number>;
  genres: Set<string>;
  decades: Set<string>;
  /** Toggle: when true, only show tracks that belong to at least one crate. */
  inCrates: boolean;
  /** Toggle: when true, show only NOT-Processed tracks — the freshly-ripped
   *  / unprepped inbox (Groovix suite-integration). Processed = Clean AND
   *  Cues; see lib/processing.ts. */
  unprocessedOnly: boolean;
};

export const EMPTY_FILTERS: FilterState = {
  editTypes: new Set(),
  cleanness: new Set(),
  bpmBuckets: new Set(),
  camelotKeys: new Set(),
  energy: new Set(),
  genres: new Set(),
  decades: new Set(),
  inCrates: false,
  unprocessedOnly: false,
};

export function hasAnyFilter(f: FilterState): boolean {
  return (
    f.editTypes.size > 0 ||
    f.cleanness.size > 0 ||
    f.bpmBuckets.size > 0 ||
    f.camelotKeys.size > 0 ||
    f.energy.size > 0 ||
    f.genres.size > 0 ||
    f.decades.size > 0 ||
    f.inCrates ||
    f.unprocessedOnly
  );
}

export { FilterChipRail } from "./FilterChipRail";

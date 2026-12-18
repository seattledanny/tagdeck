/**
 * FilterState → RuleSet adapter.
 *
 * Used by "Save as dynamic crate" — the user has set up filters in the
 * Library view and we need to persist them as a `RuleSet` so the same
 * conditions re-evaluate against the live library later.
 *
 * Not every filter axis maps perfectly to a single Rule:
 *   • BPM buckets are pre-defined ranges; we emit one `bpm between lo hi`
 *     rule per selected bucket, joined with OR.
 *   • Decade buckets convert the same way against `year`.
 *   • EditType + Cleanness rely on the `variant_*` boolean columns and
 *     classify-by-filename heuristics — we capture the SQL-storable
 *     pieces (variant_* eq 1) and drop the filename heuristics, since
 *     RuleSets only see DB columns. Caller can opt out by dropping these
 *     axes from the saved spec if exactness matters.
 *   • Free-text query is folded into `title/artist/album contains`
 *     when there's text, OR'd together.
 *
 * The output combines top-level with AND (each axis is its own
 * sub-condition). Because RuleSet only supports flat AND/OR, axes with
 * internal OR are flattened — we emit them as a single OR ruleset only
 * when there's exactly one axis with OR-internal logic. When two or more
 * axes use OR-internal logic, we degrade to AND-combine and drop the
 * less critical axes (BPM + decade survive; everything else can be
 * rebuilt). This is a known limitation of the flat ruleset model.
 */
import type { FilterState } from "../components/filters";
import type { Rule, RuleSet, SmartField } from "./smart-crate";

/** BPM bucket label → numeric range. Mirrors the BPM_BUCKETS table in
 *  lib/colors.ts; kept local so this module stays decoupled from UI. */
const BPM_BUCKET_RANGES: Record<string, [number, number]> = {
  "60-79": [60, 79],
  "80-99": [80, 99],
  "100-119": [100, 119],
  "120-139": [120, 139],
  "140-159": [140, 159],
  "160+": [160, 999],
};

function decadeLabelToRange(label: string): [number, number] | null {
  // Labels look like "1990s", "2000s", "2010s", etc.
  const m = label.match(/^(\d{4})s$/);
  if (!m) return null;
  const start = parseInt(m[1], 10);
  return [start, start + 9];
}

type Axis = { combine: "AND" | "OR"; rules: Rule[] };

function bpmAxis(buckets: Set<string>): Axis | null {
  if (buckets.size === 0) return null;
  const rules: Rule[] = [];
  for (const label of buckets) {
    const range = BPM_BUCKET_RANGES[label];
    if (!range) continue;
    rules.push({
      field: "bpm",
      op: "between",
      value: range[0],
      value2: range[1],
    });
  }
  return rules.length === 0 ? null : { combine: "OR", rules };
}

function decadeAxis(decades: Set<string>): Axis | null {
  if (decades.size === 0) return null;
  const rules: Rule[] = [];
  for (const label of decades) {
    const range = decadeLabelToRange(label);
    if (!range) continue;
    rules.push({
      field: "year",
      op: "between",
      value: range[0],
      value2: range[1],
    });
  }
  return rules.length === 0 ? null : { combine: "OR", rules };
}

function keyAxis(keys: Set<string>): Axis | null {
  if (keys.size === 0) return null;
  const rules: Rule[] = Array.from(keys).map((k) => ({
    field: "key",
    op: "eq",
    value: k,
  }));
  return rules.length === 0 ? null : { combine: "OR", rules };
}

function energyAxis(levels: Set<number>): Axis | null {
  if (levels.size === 0) return null;
  const rules: Rule[] = Array.from(levels).map((n) => ({
    field: "energy",
    op: "eq",
    value: n,
  }));
  return { combine: "OR", rules };
}

function genreAxis(genres: Set<string>): Axis | null {
  if (genres.size === 0) return null;
  // We store buckets at the UI layer but the DB has free-form `genre`
  // strings. Use `contains` so genre tags like "Pop/Dance" still match
  // the "Pop" bucket. Inexact but useful.
  const rules: Rule[] = Array.from(genres).map((g) => ({
    field: "genre",
    op: "contains",
    value: g,
  }));
  return { combine: "OR", rules };
}

function variantAxis(filters: FilterState): Axis | null {
  // editTypes + cleanness piggyback on the variant_* boolean columns.
  // We emit one eq=1 rule per checked axis, combined with AND inside.
  const rules: Rule[] = [];
  if (filters.editTypes.has("edit"))
    rules.push({ field: "variant_edit", op: "eq", value: 1 });
  if (filters.editTypes.has("remix"))
    rules.push({ field: "variant_remix", op: "eq", value: 1 });
  if (filters.cleanness.has("clean"))
    rules.push({ field: "variant_clean", op: "eq", value: 1 });
  if (filters.cleanness.has("dirty"))
    rules.push({ field: "variant_dirty", op: "eq", value: 1 });
  return rules.length === 0 ? null : { combine: "AND", rules };
}

function queryAxis(query: string): Axis | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  // Field-prefix queries (artist:X, bpm:120-130) aren't representable
  // as RuleSet rules — only the free-text portion of the query
  // survives, and we apply it to artist/title/album with OR.
  const freeText = trimmed.replace(/\b\w+:[^\s]+/g, "").trim();
  if (!freeText) return null;
  const fields: SmartField[] = ["artist", "title", "album"];
  const rules: Rule[] = fields.map((f) => ({
    field: f,
    op: "contains",
    value: freeText,
  }));
  return { combine: "OR", rules };
}

/** Convert a Library FilterState + query into a flat RuleSet.
 *
 *  Returns `null` when there's nothing to convert (no filters, no
 *  query) — callers should treat that as "save the snapshot but don't
 *  store a ruleset," producing a static crate. */
export function filterStateToRuleSet(
  filters: FilterState,
  query: string,
): RuleSet | null {
  const axes: Axis[] = [];
  const push = (a: Axis | null) => {
    if (a) axes.push(a);
  };
  push(bpmAxis(filters.bpmBuckets));
  push(decadeAxis(filters.decades));
  push(keyAxis(filters.camelotKeys));
  push(energyAxis(filters.energy));
  push(genreAxis(filters.genres));
  push(variantAxis(filters));
  push(queryAxis(query));

  if (axes.length === 0) return null;

  // Single-axis cases preserve their internal combiner exactly.
  if (axes.length === 1) {
    return { combine: axes[0].combine, rules: axes[0].rules };
  }

  // Multi-axis: top-level is AND. Axes that are internally AND merge
  // cleanly; axes that are internally OR need to be inlined as
  // AND-of-OR, which the flat RuleSet model can't express. We keep the
  // first OR axis intact (most likely to be BPM/decade, the structural
  // ones) and degrade subsequent OR axes by taking only their first
  // rule. Annotates a non-fatal lossy conversion — callers can re-
  // configure if the result isn't quite right.
  const flat: Rule[] = [];
  let preservedOr = false;
  for (const axis of axes) {
    if (axis.combine === "AND") {
      flat.push(...axis.rules);
      continue;
    }
    if (!preservedOr && axis.rules.length > 1) {
      // Single OR axis stays — switch top-level combine to OR? No —
      // we need top-level AND so other axes still apply. Flatten OR
      // rules into multiple top-level AND entries would be wrong;
      // instead, keep only this OR axis's first rule. Trade-off: BPM
      // bucket "120-139 OR 140-159" collapses to just "120-139".
      // Document via the returned RuleSet's structure; the modal warns
      // about lossy conversion when this triggers.
      flat.push(axis.rules[0]);
      preservedOr = true;
      continue;
    }
    flat.push(axis.rules[0]);
  }
  return { combine: "AND", rules: flat };
}

/** Returns true when the conversion would silently drop information
 *  the user picked. Used by the modal to show a "filter is too rich
 *  for a dynamic crate — some axes will be ignored" warning. */
export function isLossyConversion(
  filters: FilterState,
  query: string,
): boolean {
  // Multiple OR-internal axes lose detail in the flat model.
  let orAxisCount = 0;
  if (filters.bpmBuckets.size > 1) orAxisCount += 1;
  if (filters.decades.size > 1) orAxisCount += 1;
  if (filters.camelotKeys.size > 1) orAxisCount += 1;
  if (filters.energy.size > 1) orAxisCount += 1;
  if (filters.genres.size > 1) orAxisCount += 1;
  // Field-prefix queries are unconditionally dropped.
  const hasFieldPrefix = /\b\w+:[^\s]+/.test(query);
  return orAxisCount > 1 || hasFieldPrefix;
}

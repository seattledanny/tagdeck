/**
 * Smart crates — pure rule-engine for auto-updating crates.
 *
 * A `RuleSet` is a list of `Rule`s combined with AND/OR. `evaluateRuleSet`
 * filters a `Track[]` against the ruleset and returns the matching tracks.
 *
 * Used by the Crates view's "Smart Crate" feature, where rules persist as
 * part of `SavedList.ruleSet` and the user can re-evaluate against the
 * current library at any time.
 *
 * Pure module — no I/O, no side effects. Safe to call on every render
 * (caller decides when to memoize).
 */
import type { Track } from "./db";

// ─── Types ─────────────────────────────────────────────────────────────────

/** Track fields users can write rules against. Kept as a finite union so
 *  the UI dropdowns + op validation stay in sync. */
export type SmartField =
  | "artist"
  | "title"
  | "album"
  | "genre"
  | "year"
  | "bpm"
  | "key"
  | "energy"
  | "duration"
  | "crate_count"
  | "variant_edit"
  | "variant_remix"
  | "variant_clean"
  | "variant_dirty"
  | "variant_intro"
  | "comment";

export type SmartOp =
  | "eq"
  | "neq"
  | "contains"
  | "starts_with"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "is_set"
  | "is_empty";

export type Rule = {
  field: SmartField;
  op: SmartOp;
  value: string | number;
  /** Upper bound for `between` (lower bound is `value`). */
  value2?: number;
};

export type RuleSet = {
  combine: "AND" | "OR";
  rules: Rule[];
};

// ─── Field metadata ────────────────────────────────────────────────────────

const NUMERIC_FIELDS: ReadonlySet<SmartField> = new Set([
  "year",
  "bpm",
  "energy",
  "duration",
  "crate_count",
  "variant_edit",
  "variant_remix",
  "variant_clean",
  "variant_dirty",
  "variant_intro",
]);

const STRING_FIELDS: ReadonlySet<SmartField> = new Set([
  "artist",
  "title",
  "album",
  "genre",
  "key",
  "comment",
]);

function isNumericField(f: SmartField): boolean {
  return NUMERIC_FIELDS.has(f);
}

function isStringField(f: SmartField): boolean {
  return STRING_FIELDS.has(f);
}

// ─── Op validation ─────────────────────────────────────────────────────────

const NUMERIC_OPS: ReadonlySet<SmartOp> = new Set([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "is_set",
  "is_empty",
]);

const STRING_OPS: ReadonlySet<SmartOp> = new Set([
  "eq",
  "neq",
  "contains",
  "starts_with",
  "is_set",
  "is_empty",
]);

/** Whether an op is meaningful for a given field. UI dropdowns should
 *  filter their options through this. */
export function isValidOp(field: SmartField, op: SmartOp): boolean {
  if (isNumericField(field)) return NUMERIC_OPS.has(op);
  if (isStringField(field)) return STRING_OPS.has(op);
  return false;
}

/** Sensible starting op when the user picks a new field. */
export function defaultOpForField(field: SmartField): SmartOp {
  if (isNumericField(field)) return "gte";
  return "contains";
}

// ─── Evaluation ────────────────────────────────────────────────────────────

function getFieldValue(track: Track, field: SmartField): string | number | null {
  // Direct index — all SmartField keys exist on Track. Strings come back
  // as "" when empty (per DB schema), numbers can be null.
  const v = (track as unknown as Record<string, unknown>)[field];
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number") return v;
  return null;
}

function isStringEmpty(v: string | number | null): boolean {
  if (v === null) return true;
  if (typeof v === "string") return v.trim().length === 0;
  return false;
}

function isNumberEmpty(v: string | number | null): boolean {
  if (v === null) return true;
  if (typeof v === "number") return v === 0;
  return true;
}

function toFiniteNumber(v: string | number | null): number | null {
  if (v === null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  return null;
}

function evalRule(track: Track, rule: Rule): boolean {
  const raw = getFieldValue(track, rule.field);
  const numericField = isNumericField(rule.field);
  const stringField = isStringField(rule.field);

  switch (rule.op) {
    case "is_set":
      if (numericField) return !isNumberEmpty(raw);
      if (stringField) return !isStringEmpty(raw);
      return raw !== null;
    case "is_empty":
      if (numericField) return isNumberEmpty(raw);
      if (stringField) return isStringEmpty(raw);
      return raw === null;
  }

  // Beyond is_set/is_empty, numeric ops on string fields and string ops
  // on numeric fields are nonsense — return false instead of throwing
  // so a half-built rule doesn't crash the evaluator.
  switch (rule.op) {
    case "gt":
    case "gte":
    case "lt":
    case "lte":
    case "between": {
      if (!numericField) return false;
      const n = toFiniteNumber(raw);
      if (n === null) return false;
      const target = typeof rule.value === "number" ? rule.value : Number(rule.value);
      if (!Number.isFinite(target)) return false;
      if (rule.op === "gt") return n > target;
      if (rule.op === "gte") return n >= target;
      if (rule.op === "lt") return n < target;
      if (rule.op === "lte") return n <= target;
      // between — inclusive on both bounds, tolerant of reversed bounds
      const upper = rule.value2;
      if (typeof upper !== "number" || !Number.isFinite(upper)) return false;
      const lo = Math.min(target, upper);
      const hi = Math.max(target, upper);
      return n >= lo && n <= hi;
    }
    case "contains":
    case "starts_with": {
      if (!stringField) return false;
      if (raw === null) return false;
      const hay = String(raw).toLowerCase();
      const needle = String(rule.value ?? "").toLowerCase();
      if (needle.length === 0) return false;
      return rule.op === "contains"
        ? hay.includes(needle)
        : hay.startsWith(needle);
    }
    case "eq":
    case "neq": {
      if (numericField) {
        const n = toFiniteNumber(raw);
        const target =
          typeof rule.value === "number" ? rule.value : Number(rule.value);
        if (!Number.isFinite(target)) return rule.op === "neq";
        if (n === null) return rule.op === "neq";
        return rule.op === "eq" ? n === target : n !== target;
      }
      if (stringField) {
        const left = raw === null ? "" : String(raw).toLowerCase();
        const right = String(rule.value ?? "").toLowerCase();
        return rule.op === "eq" ? left === right : left !== right;
      }
      return false;
    }
  }

  return false;
}

/** Filter `tracks` to those matching the ruleset. Empty rule list →
 *  returns all tracks (a smart crate with no rules is everything). */
export function evaluateRuleSet(tracks: Track[], rs: RuleSet): Track[] {
  if (!rs || !rs.rules || rs.rules.length === 0) return tracks.slice();
  const combine = rs.combine ?? "AND";
  return tracks.filter((t) => {
    if (combine === "AND") {
      for (const r of rs.rules) if (!evalRule(t, r)) return false;
      return true;
    }
    // OR
    for (const r of rs.rules) if (evalRule(t, r)) return true;
    return false;
  });
}

// ─── Pretty-printing for chips/labels ─────────────────────────────────────

const FIELD_LABEL: Record<SmartField, string> = {
  artist: "Artist",
  title: "Title",
  album: "Album",
  genre: "Genre",
  year: "Year",
  bpm: "BPM",
  key: "Key",
  energy: "Energy",
  duration: "Duration",
  crate_count: "Crate count",
  variant_edit: "Edit",
  variant_remix: "Remix",
  variant_clean: "Clean",
  variant_dirty: "Dirty",
  variant_intro: "Intro",
  comment: "Comment",
};

const OP_LABEL: Record<SmartOp, string> = {
  eq: "=",
  neq: "≠",
  contains: "contains",
  starts_with: "starts with",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  between: "between",
  is_set: "is set",
  is_empty: "is empty",
};

export function describeRule(r: Rule): string {
  const field = FIELD_LABEL[r.field] ?? r.field;
  const op = OP_LABEL[r.op] ?? r.op;
  if (r.op === "is_set" || r.op === "is_empty") {
    return `${field} ${op}`;
  }
  if (r.op === "between") {
    const lo = r.value;
    const hi = r.value2 ?? "?";
    return `${field} ${op} ${lo}–${hi}`;
  }
  if (r.op === "contains" || r.op === "starts_with") {
    return `${field} ${op} "${r.value}"`;
  }
  return `${field} ${op} ${r.value}`;
}

export function describeRuleSet(rs: RuleSet): string {
  if (!rs.rules || rs.rules.length === 0) return "All tracks";
  const sep = rs.combine === "OR" ? " OR " : " AND ";
  return rs.rules.map(describeRule).join(sep);
}

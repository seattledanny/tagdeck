/**
 * A7 part 2 · Search-query parser. Splits user input into free-text
 * tokens (substring-matched against artist/title/album/comment) and
 * structured constraints (`bpm:120-130`, `key:8A`, `year:>2020`).
 *
 * Constraints AND together. Multiple of the same field also AND
 * (`bpm:120-130 bpm:>125` is valid, narrows further).
 *
 * Supported fields:
 *   - Strings (substring match, case-insensitive):
 *       artist, title, album, genre, comment, key
 *   - Numeric (eq / gt / gte / lt / lte / range):
 *       bpm, year, energy
 *
 * Numeric operator syntax:
 *       bpm:120          → eq 120
 *       bpm:>=120        → gte 120
 *       bpm:>120         → gt  120
 *       bpm:<130         → lt  130
 *       bpm:<=130        → lte 130
 *       bpm:120-130      → range [120,130]
 *
 * Free-text scoring (`scoreTrack`) ports CrateScrape's smart search:
 * per-token coverage across artist + title + album + featured-artist,
 * field-weighted (title 100, artist 92, feat 80, album 78), with a
 * full-phrase bonus, clean-split bonus, title-density penalty, and
 * DJ-curation boosts (crate count, edit/remix variant). Tracks are
 * ranked primarily by COUNT of strong-hit tokens, with total score
 * as the tiebreaker.
 */
import type { Track } from "./db";
import { extractFeat, normalizeText } from "./normalize";

export type StringField = "artist" | "title" | "album" | "genre" | "comment" | "key";
export type NumericField = "bpm" | "year" | "energy";

export type StringConstraint = {
  kind: "string";
  field: StringField;
  value: string;
};
export type NumericConstraint = {
  kind: "numeric";
  field: NumericField;
  op: "eq" | "gt" | "gte" | "lt" | "lte" | "range";
  a: number;
  b?: number;
};
export type Constraint = StringConstraint | NumericConstraint;

export type ParsedQuery = {
  freeText: string;
  constraints: Constraint[];
};

const STRING_FIELDS: ReadonlyArray<StringField> = [
  "artist",
  "title",
  "album",
  "genre",
  "comment",
  "key",
];
const NUMERIC_FIELDS: ReadonlyArray<NumericField> = ["bpm", "year", "energy"];

function isStringField(s: string): s is StringField {
  return (STRING_FIELDS as readonly string[]).includes(s);
}
function isNumericField(s: string): s is NumericField {
  return (NUMERIC_FIELDS as readonly string[]).includes(s);
}

/** Split a string into tokens, respecting double-quoted phrases. */
function tokenize(input: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    out.push(m[1] !== undefined ? m[1] : m[2]);
  }
  return out;
}

function parseNumericValue(raw: string):
  | { op: "eq" | "gt" | "gte" | "lt" | "lte" | "range"; a: number; b?: number }
  | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(">=")) {
    const n = parseFloat(trimmed.slice(2));
    return Number.isFinite(n) ? { op: "gte", a: n } : null;
  }
  if (trimmed.startsWith("<=")) {
    const n = parseFloat(trimmed.slice(2));
    return Number.isFinite(n) ? { op: "lte", a: n } : null;
  }
  if (trimmed.startsWith(">")) {
    const n = parseFloat(trimmed.slice(1));
    return Number.isFinite(n) ? { op: "gt", a: n } : null;
  }
  if (trimmed.startsWith("<")) {
    const n = parseFloat(trimmed.slice(1));
    return Number.isFinite(n) ? { op: "lt", a: n } : null;
  }
  // Range: 120-130 — but mind negative ranges like -5, not used here.
  const rangeMatch = /^(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)$/.exec(
    trimmed,
  );
  if (rangeMatch) {
    const a = parseFloat(rangeMatch[1]);
    const b = parseFloat(rangeMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      return { op: "range", a: Math.min(a, b), b: Math.max(a, b) };
    }
  }
  const n = parseFloat(trimmed);
  if (Number.isFinite(n)) return { op: "eq", a: n };
  return null;
}

export function parseQuery(input: string): ParsedQuery {
  const tokens = tokenize(input);
  const freeParts: string[] = [];
  const constraints: Constraint[] = [];
  for (const tok of tokens) {
    const colon = tok.indexOf(":");
    if (colon <= 0 || colon === tok.length - 1) {
      freeParts.push(tok);
      continue;
    }
    const field = tok.slice(0, colon).toLowerCase();
    const value = tok.slice(colon + 1);
    if (isStringField(field)) {
      constraints.push({ kind: "string", field, value: value.toLowerCase() });
    } else if (isNumericField(field)) {
      const parsed = parseNumericValue(value);
      if (parsed) {
        constraints.push({ kind: "numeric", field, ...parsed });
      } else {
        // Unparseable numeric — treat token as free text to be safe.
        freeParts.push(tok);
      }
    } else {
      // Unknown field — fall through to free text.
      freeParts.push(tok);
    }
  }
  return { freeText: freeParts.join(" ").trim(), constraints };
}

/** Does a track satisfy the parsed query? AND across constraints. */
export function trackMatchesQuery(t: Track, q: ParsedQuery): boolean {
  const lq = q.freeText.toLowerCase();
  if (lq) {
    const hay = (
      (t.artist || "") +
      " " +
      (t.title || "") +
      " " +
      (t.album || "") +
      " " +
      (t.comment || "")
    ).toLowerCase();
    if (!hay.includes(lq)) return false;
  }
  for (const c of q.constraints) {
    if (c.kind === "string") {
      const v = ((t[c.field] as string | null) || "").toLowerCase();
      if (!v.includes(c.value)) return false;
    } else {
      const raw = t[c.field];
      if (raw == null) return false;
      const n = Number(raw);
      if (!Number.isFinite(n)) return false;
      switch (c.op) {
        case "eq":
          if (n !== c.a) return false;
          break;
        case "gt":
          if (!(n > c.a)) return false;
          break;
        case "gte":
          if (!(n >= c.a)) return false;
          break;
        case "lt":
          if (!(n < c.a)) return false;
          break;
        case "lte":
          if (!(n <= c.a)) return false;
          break;
        case "range":
          if (c.b == null || !(n >= c.a && n <= c.b)) return false;
          break;
      }
    }
  }
  return true;
}

/** Human-readable summary for a parsed query — used in the help popover
 *  preview when typing. */
export function describeQuery(q: ParsedQuery): string {
  const parts: string[] = [];
  if (q.freeText) parts.push(`"${q.freeText}"`);
  for (const c of q.constraints) {
    if (c.kind === "string") {
      parts.push(`${c.field}~${c.value}`);
    } else {
      const opSym =
        c.op === "eq"
          ? "="
          : c.op === "gt"
          ? ">"
          : c.op === "gte"
          ? "≥"
          : c.op === "lt"
          ? "<"
          : c.op === "lte"
          ? "≤"
          : "↔";
      if (c.op === "range") {
        parts.push(`${c.field} ${c.a}–${c.b}`);
      } else {
        parts.push(`${c.field}${opSym}${c.a}`);
      }
    }
  }
  return parts.join(" · ") || "(empty)";
}

// ─── Smart search scoring (port of CrateScrape) ────────────────────────

/** Field weights — how much an exact-substring token hit is worth. */
const FIELD_EXACT = { title: 100, artist: 92, feat: 80, album: 78 };
/** A token scoring at/above this counts toward the "strong hits"
 *  ranking (the primary sort key). Equal to a clean substring in album,
 *  the weakest field — anything below is treated as noise. */
const STRONG_HIT_THRESHOLD = 70;

/** Length below which a token must match at word boundaries instead of
 *  bare substring. Short common particles ("in", "of", "to", "da",
 *  "the") otherwise match noise inside unrelated words — e.g. "in"
 *  matches "wind" and a search for "in da club" surfaces Earth, Wind
 *  and Fire. Tokens at or above this length keep substring matching so
 *  prefix searches still work ("clubb" still finds "clubbing"). */
const WORD_BOUNDARY_TOKEN_MAX = 3;

/** Common English particles dropped from the query before scoring
 *  (unless they're ALL the user typed). Without this, "in the club"
 *  matches "Fishing in the Dark" on the "in" + "the" word-boundary
 *  hits — two stop-word hits clear the noise floor even though
 *  nothing meaningful matched. Stop words ARE still allowed to
 *  contribute to the phrase bonus when the full query appears
 *  verbatim. Slang short tokens like "da" (50 Cent's "In Da Club")
 *  are deliberately NOT in this list — the user typed them on
 *  purpose. */
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "be",
  "but",
  "by",
  "for",
  "from",
  "if",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "with",
]);

/** Whether a normalized field contains `tok`. Short tokens (≤
 *  WORD_BOUNDARY_TOKEN_MAX chars) require word-boundary equality;
 *  longer tokens allow substring matching for stem behavior. Inputs
 *  are assumed to be `normalizeText` output (lowercase, whitespace-
 *  separated alphanumeric), so word boundary == bounded by space or
 *  string edge. */
function fieldHasToken(fieldNorm: string, tok: string): boolean {
  if (!fieldNorm) return false;
  if (tok.length > WORD_BOUNDARY_TOKEN_MAX) return fieldNorm.includes(tok);
  // Pad with spaces on both sides so the start/end of the string also
  // count as word boundaries — without this, "club" in "in da club"
  // (at the very end) wouldn't match when treated as a short token.
  return ` ${fieldNorm} `.includes(` ${tok} `);
}
/**
 * Score a single track against a parsed query. Returns:
 *   0  — track is filtered out (failed a constraint, or query has
 *        free-text and the track scored below the noise floor)
 *   >0 — track passes; bigger = more relevant
 *
 * Encodes the score as `strongHits * 10000 + total`, so the caller can
 * sort by the returned number and get coverage-first ranking for free
 * (a track matching 2 tokens always outranks one matching 1, regardless
 * of how high the 1-token score is). The +1 base when free-text is
 * empty makes the no-query path a pure boolean filter.
 */
export function scoreTrack(t: Track, q: ParsedQuery): number {
  // Constraints are pure boolean filters — same semantics as before.
  for (const c of q.constraints) {
    if (!matchesConstraint(t, c)) return 0;
  }

  const freeText = q.freeText.trim();
  if (!freeText) {
    // No free-text scoring requested — treat as a boolean pass.
    return 1;
  }

  const normQ = normalizeText(freeText);
  const rawTokens = normQ.split(/\s+/).filter((tok) => tok.length >= 2);
  if (rawTokens.length === 0) {
    // User typed a single character or pure punctuation — pass everything
    // that survives the constraint filter rather than blanking the table.
    return 1;
  }
  // Strip stop words from the scoring pass unless removing them would
  // leave nothing to match against. Phrase bonus below still uses the
  // full normalized query, so "the beatles" still gets the verbatim
  // boost in track titles that start with "The Beatles".
  const meaningful = rawTokens.filter((t) => !STOP_WORDS.has(t));
  const tokens = meaningful.length > 0 ? meaningful : rawTokens;

  // Hot path: prefer scanner-cached normalized fields (NFKD + lowercase
  // + alphanumeric-collapsed, written by Rust) and the load-time
  // featured-artist parse. Falls back to runtime normalize for rows
  // older than the migration or for the browser-mode synthetic library
  // where the scanner never ran.
  const artistN = t.norm_artist ?? normalizeText(t.artist || "");
  const titleN = t.norm_title ?? normalizeText(t.title || "");
  const albumL = (t.album || "").toLowerCase();
  const featN = t.feat_norm ?? extractFeat(t.title || "");

  let tokenTotal = 0;
  let strongHits = 0;
  // Split-bonus accounting — where each token landed.
  let artistOnly = 0;
  let titleOnly = 0;
  let bothCount = 0;

  for (const tok of tokens) {
    const inA = fieldHasToken(artistN, tok);
    const inFt = fieldHasToken(featN, tok);
    const inTi = fieldHasToken(titleN, tok);
    const inAl = fieldHasToken(albumL, tok);

    let best = 0;
    if (inTi) best = Math.max(best, FIELD_EXACT.title);
    if (inA) best = Math.max(best, FIELD_EXACT.artist);
    if (inFt) best = Math.max(best, FIELD_EXACT.feat);
    if (inAl) best = Math.max(best, FIELD_EXACT.album);
    // (No fuzzy fallback for now — exact substring covers ~95% of cases
    // and avoids pulling rapidfuzz / Levenshtein into the bundle. Easy
    // to add later as a `best === 0` branch.)

    tokenTotal += best;
    if (best >= STRONG_HIT_THRESHOLD) strongHits += 1;

    const artistSide = inA || inFt;
    if (artistSide && inTi) bothCount += 1;
    else if (artistSide) artistOnly += 1;
    else if (inTi) titleOnly += 1;
  }

  // Full-phrase bonus — the entire query (≥3 chars) appearing verbatim
  // in a single field is a rare, strong signal.
  let phraseBonus = 0;
  if (normQ.length >= 3) {
    if (titleN.includes(normQ)) phraseBonus = 250;
    else if (artistN.includes(normQ)) phraseBonus = 180;
    else if (albumL.includes(normQ)) phraseBonus = 120;
  }

  // Clean-split: tokens cleanly partition into artist-side + title-side
  // with no overlap. Means the user found a real song match (artist =
  // "50 Cent", title = "In Da Club") not a compilation/mash-up where
  // both names are stuffed into one field.
  let splitBonus = 0;
  if (artistOnly >= 1 && titleOnly >= 1 && bothCount === 0) {
    splitBonus = 220;
  }

  // Title-density penalty — long titles with lots of unrelated words
  // get a small per-extra-word cost so a precise match in a 3-word
  // title beats a partial hit in a 12-word title.
  let densityPenalty = 0;
  const titleWords = titleN ? titleN.split(/\s+/).length : 0;
  const titleMatched = titleOnly + bothCount;
  if (titleWords > 6 && titleMatched > 0) {
    const extras = Math.max(0, titleWords - titleMatched - 3);
    densityPenalty = Math.min(120, extras * 8);
  }

  let total = tokenTotal + phraseBonus + splitBonus - densityPenalty;

  // Noise floor — a track with no strong hit and no phrase bonus is
  // pure noise; drop it before the DJ boosts can lift it back up.
  if (strongHits === 0 && phraseBonus === 0) return 0;

  // DJ-curation boosts (additive, post-match). Caps prevent a heavily-
  // curated marginal match from bulldozing a clean precise match.
  const cc = t.crate_count || 0;
  if (cc > 0) {
    total += Math.min(100, 40 + Math.max(0, cc - 1) * 12);
  }
  if (
    t.variant_edit ||
    t.variant_intro
  ) {
    total += 50;
  } else if (t.variant_remix) {
    total += 18;
  }

  // Pack coverage + score into one number so callers can sort by it
  // directly. Coverage dominates (×10000 separator); total is the
  // tiebreaker. The phrase-only case still gets a non-zero score so
  // it ranks above filtered-out tracks.
  const coverage = strongHits > 0 ? strongHits : phraseBonus > 0 ? 1 : 0;
  return coverage * 10000 + Math.max(0, Math.round(total));
}

function matchesConstraint(t: Track, c: Constraint): boolean {
  if (c.kind === "string") {
    const v = ((t[c.field] as string | null) || "").toLowerCase();
    return v.includes(c.value);
  }
  const raw = t[c.field];
  if (raw == null) return false;
  const n = Number(raw);
  if (!Number.isFinite(n)) return false;
  switch (c.op) {
    case "eq":
      return n === c.a;
    case "gt":
      return n > c.a;
    case "gte":
      return n >= c.a;
    case "lt":
      return n < c.a;
    case "lte":
      return n <= c.a;
    case "range":
      return c.b != null && n >= c.a && n <= c.b;
  }
}

/** Examples for the in-app help popover. */
export const QUERY_SYNTAX_EXAMPLES: Array<{
  example: string;
  meaning: string;
}> = [
  { example: "drake", meaning: "Free text — matches artist / title / album / comment" },
  { example: '"one dance"', meaning: "Quoted phrase keeps the words together" },
  { example: "artist:drake", meaning: "Constrain by artist field" },
  { example: "bpm:120-130", meaning: "BPM range" },
  { example: "bpm:>=124", meaning: ">= operator (also >, <, <=)" },
  { example: "key:8A", meaning: "Constrain by Camelot key" },
  { example: "year:2020-2024", meaning: "Year range" },
  { example: "energy:>=7", meaning: "Energy ≥ 7" },
  { example: "genre:hip-hop bpm:90-100", meaning: "Multiple constraints AND together" },
];

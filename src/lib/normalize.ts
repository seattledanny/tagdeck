/**
 * Text normalization for matching. Direct TS port of dj_crates/normalize.py.
 *
 * Aggressive: lowercase, strip diacritics, drop parenthesized content,
 * drop "feat. ___" tails, strip key/BPM tags like "9A 101", collapse
 * non-alphanumerics. Result is a clean tokenized string that fuzz scoring
 * can rely on.
 */

const PAREN_RE = /[(\[{][^)\]}]*[)\]}]/g;
const FEAT_RE = /\b(feat\.?|featuring|ft\.?|with)\s+[^()\[\]-]+/gi;
const NONWORD_RE = /[^a-z0-9]+/g;
const KEY_BPM_RE = /\b\d{1,2}[ab]\s*\d{2,3}\b/gi;
const TRAILING_TAGS = ["_pn"];

export function stripDiacritics(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "");
}

export function normalizeText(s: string): string {
  if (!s) return "";
  let out = stripDiacritics(s.toLowerCase());
  out = out.replace(PAREN_RE, " ");
  out = out.replace(FEAT_RE, " ");
  out = out.replace(KEY_BPM_RE, " ");
  for (const tag of TRAILING_TAGS) {
    out = out.split(tag).join(" ");
  }
  out = out.replace(NONWORD_RE, " ");
  return out.trim().split(/\s+/).join(" ");
}

/** Pulls "feat. X" / "ft. X" / "featuring X" / "with X" names out of
 *  a title and returns the normalized result — what the smart search
 *  scorer uses to surface "Calvin Harris ft. Rihanna" on a "rihanna"
 *  query. Returns "" when no feat marker is present. Pre-compute once
 *  per track in loadAllTracks rather than re-regexing per keystroke. */
const TITLE_FEAT_RE = /(?:feat\.?|ft\.?|featuring|with)\s+([^)\]\-]+)/gi;
export function extractFeat(title: string): string {
  if (!title) return "";
  const names: string[] = [];
  const re = new RegExp(TITLE_FEAT_RE.source, TITLE_FEAT_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(title)) !== null) {
    names.push(m[1].trim());
  }
  return names.length > 0 ? normalizeText(names.join(" ")) : "";
}

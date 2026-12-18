/**
 * Track-list parser — pasted free-form text → structured tracks.
 *
 * Direct TS port of dj_crates/parse_list.py. Handles every shape we
 * commonly see in pasted lists (numbered, bulleted, em/en-dashes, by-
 * format, CSV-style, title-only) plus title cleanup so the matcher
 * doesn't trip on year tags / BPM-key suffixes / audio extensions.
 *
 * Format-template parsing (the Parsing Options popup with token
 * grammar) is NOT ported here — that's a separate feature.
 */

export type ParsedTrack = {
  artist: string;
  title: string;
  source_line: string;
};

// Lines that look like section headers — usually short, often ending with a colon.
const HEADER_RE = new RegExp(
  "^(must\\s*play|cocktails?|reception|ceremony|dinner|dancing|first\\s*dance|" +
    "do\\s*not\\s*play|dnp|requests?|bridal\\s*party|intro|warm[- ]?up|peak|wind[- ]?down|" +
    "slow|fast|songs?|playlist|track\\s*list)\\b",
  "i",
);

const LEADING_MARKER_RE =
  /^\s*(?:\d{1,3}[.)]\s*|\d{1,3}\s+-\s+|[\-•*→·]\s*)+/;

const AUDIO_EXT_RE = /\.(mp3|m4a|wav|flac|aiff|aif|aac|ogg|wma|alac|opus)\b\s*$/i;

const SEPARATORS = [" — ", " – ", " - ", " | ", " · "];

const KEEP_PARENS_KEYWORDS =
  /\b(feat|ft|featuring|with|remix|edit|intro|outro|clean|dirty|extended|short|quick\s*hit|qh|transition|trans|bootleg|mashup|mash-up|acapella|instrumental|radio|version|mix|redrum|m\/s|m\\s|mashed|original|extended\s*mix)\b/i;

const TRAILING_BPM_KEY_RE =
  /\s+(?:\d{1,2}[AB]\s+\d{2,3}|\d{2,3}\s+\d{1,2}[AB]|\d{2,3}\s*bpm)\s*$/i;

const PARENS_TAIL_RE = /\s*[(\[]([^()\[\]]+)[)\]]\s*$/;

function stripQuotes(s: string): string {
  s = s.trim();
  if (s.length >= 2 && (s[0] === '"' || s[0] === "'") && (s[s.length - 1] === '"' || s[s.length - 1] === "'")) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function splitBySeparator(line: string): [string, string] | null {
  for (const sep of SEPARATORS) {
    const idx = line.indexOf(sep);
    if (idx >= 0) {
      return [line.slice(0, idx).trim(), line.slice(idx + sep.length).trim()];
    }
  }
  return null;
}

function splitByDashNoSpaces(line: string): [string, string] | null {
  // Only fires when there's exactly one bare '-' roughly in the middle —
  // protects "Wake Me Up Before You Go-Go" from being split.
  if ((line.match(/-/g) ?? []).length !== 1) return null;
  const pos = line.indexOf("-");
  if (pos < 3 || pos > line.length - 4) return null;
  return [line.slice(0, pos).trim(), line.slice(pos + 1).trim()];
}

/** Strip trailing parenthesized/bracketed content from a title when it's
 * clearly NOT a music descriptor (year, generic short descriptor). DJ-
 * meaningful markers like (Phase Edit), (Clean), (Intro) are preserved. */
export function cleanTitleSuffix(title: string): string {
  if (!title) return title;
  title = title.replace(AUDIO_EXT_RE, "").trimEnd();
  title = title.replace(TRAILING_BPM_KEY_RE, "").trimEnd();
  while (true) {
    const m = PARENS_TAIL_RE.exec(title);
    if (!m) break;
    const content = m[1].trim();
    // Year: starts with 4 digits → strip.
    if (/^\d{4}\b/.test(content)) {
      title = title.slice(0, m.index).trimEnd();
      continue;
    }
    // Music-meaningful keyword present → keep, stop.
    if (KEEP_PARENS_KEYWORDS.test(content)) break;
    // Generic short descriptor (≤5 words) → strip.
    if (content.split(/\s+/).length <= 5) {
      title = title.slice(0, m.index).trimEnd();
      continue;
    }
    // Long, no keyword — probably a real subtitle. Keep it.
    break;
  }
  return title;
}

export function parseTrackLine(line: string): ParsedTrack | null {
  const raw = line.replace(/\n$/, "").replace(/\s+$/, "");
  if (!raw.trim()) return null;

  let cleaned = raw.replace(LEADING_MARKER_RE, "").trim();
  cleaned = stripQuotes(cleaned);
  if (!cleaned) return null;

  // Section headers.
  if (HEADER_RE.test(cleaned) && (cleaned.endsWith(":") || cleaned.length < 30)) {
    return null;
  }
  // Generic header: short line ending with ':' and no separator.
  if (
    cleaned.endsWith(":") &&
    cleaned.length < 50 &&
    !SEPARATORS.some((s) => cleaned.includes(s)) &&
    !/\sby\s/i.test(cleaned)
  ) {
    return null;
  }

  // "Title by Artist" pattern.
  const byMatch = /^(.+?)\s+by\s+(.+)$/i.exec(cleaned);
  if (byMatch && !cleaned.includes(" - ")) {
    return {
      artist: byMatch[2].trim(),
      title: cleanTitleSuffix(byMatch[1].trim()),
      source_line: raw,
    };
  }

  const pair = splitBySeparator(cleaned) ?? splitByDashNoSpaces(cleaned);
  if (pair) {
    const [artist, title] = pair;
    return {
      artist: artist.trim(),
      title: cleanTitleSuffix(title.trim()),
      source_line: raw,
    };
  }

  // No separator found — title-only match.
  return {
    artist: "",
    title: cleanTitleSuffix(cleaned),
    source_line: raw,
  };
}

function normalizeInputLines(text: string): string[] {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.includes("\n")) return trimmed.split("\n");
  // Single line — check CSV-style.
  if (trimmed.includes(", ")) {
    const parts = trimmed
      .split(", ")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      const hasSep = (s: string) =>
        s.includes(" - ") || s.includes(" — ") || s.includes(" – ");
      if (parts.every(hasSep)) return parts;
    }
  }
  return [trimmed];
}

function normalizeLookalikes(s: string): string {
  return s
    .replace(/—/g, "-")
    .replace(/–/g, "-")
    .replace(/’/g, "'")
    .replace(/‘/g, "'")
    .replace(/“/g, '"')
    .replace(/”/g, '"');
}

export function parseTrackList(
  text: string,
  template?: string,
): ParsedTrack[] {
  const lines = normalizeInputLines(normalizeLookalikes(text));
  const templateRe = template ? compileTemplate(template) : null;
  const out: ParsedTrack[] = [];
  for (const ln of lines) {
    const parsed = templateRe
      ? parseLineWithTemplate(ln, templateRe) ?? parseTrackLine(ln)
      : parseTrackLine(ln);
    if (parsed) out.push(parsed);
  }
  return out;
}

/** Token names the format template understands. Anything else is treated
 *  as a literal. */
const TEMPLATE_TOKENS = ["artist", "title", "year", "album", "bpm", "key"] as const;
type TemplateToken = (typeof TEMPLATE_TOKENS)[number];

type CompiledTemplate = {
  regex: RegExp;
  tokens: TemplateToken[];
};

function compileTemplate(template: string): CompiledTemplate | null {
  if (!template.trim()) return null;
  // Split on {token} keeping the tokens. Reduce to a regex source and a
  // parallel `tokens` list so we know which capture group is which field.
  const parts = template.split(/(\{[a-zA-Z]+\})/g);
  const tokens: TemplateToken[] = [];
  let pattern = "^\\s*";
  for (const p of parts) {
    if (!p) continue;
    const m = /^\{([a-zA-Z]+)\}$/.exec(p);
    if (m && (TEMPLATE_TOKENS as readonly string[]).includes(m[1].toLowerCase())) {
      tokens.push(m[1].toLowerCase() as TemplateToken);
      pattern += "(.+?)";
    } else {
      // Escape regex metachars in literal segments.
      pattern += p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  pattern += "\\s*$";
  try {
    return { regex: new RegExp(pattern, "i"), tokens };
  } catch {
    return null;
  }
}

function parseLineWithTemplate(
  line: string,
  compiled: CompiledTemplate,
): ParsedTrack | null {
  const cleaned = line.replace(LEADING_MARKER_RE, "").trim();
  if (!cleaned) return null;
  const m = compiled.regex.exec(cleaned);
  if (!m) return null;
  let artist = "";
  let title = "";
  for (let i = 0; i < compiled.tokens.length; i++) {
    const tok = compiled.tokens[i];
    const val = (m[i + 1] ?? "").trim();
    if (tok === "artist") artist = val;
    else if (tok === "title") title = val;
    // {year}, {album}, {bpm}, {key} captured but ignored for now — they
    // don't influence matching today, but parsing succeeds.
  }
  if (!artist && !title) return null;
  return {
    artist,
    title: cleanTitleSuffix(title),
    source_line: line,
  };
}

/** Peel off a leading "title" line when the first non-empty line of the
 * pasted text doesn't look like a track. Returns [maybeTitle, remaining]. */
export function extractTitleAndTracks(text: string): [string | null, string] {
  if (!text) return [null, text];
  const lines = text.split("\n");
  let leading = 0;
  for (const ln of lines) {
    if (ln.trim()) break;
    leading++;
  }
  if (leading >= lines.length) return [null, text];
  const first = lines[leading].trim();
  const parsed = parseTrackLine(first);
  // If parser found an artist, it's a track — not a crate title.
  if (parsed && parsed.artist) return [null, text];
  const remainder = lines.slice(leading + 1).join("\n");
  return [first, remainder];
}

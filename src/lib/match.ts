/**
 * Fuzzy matcher — direct TS port of dj_crates/match.py.
 *
 * Same scoring weights, same hard rejects, same variant bonuses, same
 * crate-count quality signal, same dual-pass (strict + relaxed for best-
 * guess fallback), same exact-filename short-circuit, same custom-match
 * promotion path. The only difference is the language and the library
 * (rapidfuzz → fuzzball).
 *
 * Authoritative spec lives in CrateScrape's match.py. When tuning, update
 * BOTH files together — DJs flowing between CrateScrape and TagDeck
 * shouldn't see different match results.
 */
import * as fuzzball from "fuzzball";
import { normalizeText } from "./normalize";
import { classifyVariant, type VariantFlags } from "./variants";
import type { Track } from "./db";

// ─── Scoring weights ────────────────────────────────────────────────────────
const W_TITLE = 0.55;
const W_ARTIST = 0.35;
const W_DURATION = 0.1;

// Variant bonuses
const BONUS_DJ_EDIT = 8.0;
const BONUS_INTRO = 2.0;
const BONUS_CLEAN = 1.0;
const PENALTY_REMIX_NO_REQ = -10.0;

// Crate-count quality signal (1.5/crate, capped at 8 crates = +12).
const BONUS_CRATE_COUNT_PER = 1.5;
const BONUS_CRATE_COUNT_MAX = 12.0;

// Strict-scorer thresholds.
export const MIN_SCORE = 60.0;
const MIN_TITLE_INDIVIDUAL = 75.0;
const MIN_ARTIST_INDIVIDUAL = 55.0;
const COVER_TITLE_THRESHOLD = 92.0;

// Best-guess (relaxed) thresholds.
const BEST_GUESS_MIN = 35.0;
const BEST_GUESS_TOP_N = 3;

// ─── Types ──────────────────────────────────────────────────────────────────

export type SourceTrack = {
  artist: string;
  title: string;
  /** Original pasted line text (for filename short-circuit) — empty for
   * Spotify tracks. */
  source_line?: string;
  /** Spotify track length in ms — used in the duration component score. */
  duration_ms?: number;
};

export type Candidate = Track & {
  score: number;
  /** Always present — derived from filename + title via classifyVariant. */
  variant: VariantFlags;
  /** True when this candidate came from a previous "Find in Library" pick. */
  is_custom_match?: boolean;
  /** True when this candidate came from the exact-filename short-circuit. */
  is_exact_filename?: boolean;
  /** True when this candidate is a relaxed-pass suggestion (best-guess). */
  is_best_guess?: boolean;
  /** 35–99 confidence shown next to best-guess candidates. */
  confidence_pct?: number;
};

export type MatchNote =
  | "no match"
  | "exact filename"
  | "remembered pick"
  | "single match"
  | "edit + original";

export type MatchResult = {
  spotify_track: SourceTrack;
  /** Ranked candidates (best first). Up to top_n. */
  candidates: Candidate[];
  /** What the auto-chooser picked (1 or 2 candidates). Empty when missing. */
  chosen: Candidate[];
  note: MatchNote;
  /** Up to 3 relaxed-pass best-guess suggestions. Populated only when
   * chosen is empty (missing track). */
  best_guess: Candidate[];
};

// ─── Helpers ────────────────────────────────────────────────────────────────

const AUDIO_EXT_RE = /\.(mp3|m4a|wav|flac|aiff|aif|aac|ogg|wma|alac|opus)$/i;
const WS_RUN = /\s+/g;

function normForExact(s: string): string {
  if (!s) return "";
  let out = s.trim().toLowerCase();
  out = out.replace(AUDIO_EXT_RE, "");
  out = out.replace(/_/g, " ");
  out = out
    .replace(/—/g, "-")
    .replace(/–/g, "-")
    .replace(/’/g, "'")
    .replace(/‘/g, "'")
    .replace(/“/g, '"')
    .replace(/”/g, '"');
  return out.replace(WS_RUN, " ").trim();
}

/** Index every library track under three keys: bare filename, "artist -
 * title", and title alone. Dedupes per key so a file whose filename IS
 * "Artist - Title.mp3" doesn't land in the bucket 3 times. */
function buildFilenameIndex(library: Track[]): Map<string, number[]> {
  const idx = new Map<string, number[]>();
  const seenPerKey = new Map<string, Set<number>>();
  library.forEach((t, i) => {
    const probes: string[] = [];
    if (t.filename) probes.push(t.filename);
    const artist = (t.artist ?? "").trim();
    const title = (t.title ?? "").trim();
    if (artist && title) probes.push(`${artist} - ${title}`);
    if (title) probes.push(title);
    for (const p of probes) {
      const key = normForExact(p);
      if (!key) continue;
      let seen = seenPerKey.get(key);
      if (!seen) {
        seen = new Set();
        seenPerKey.set(key, seen);
      }
      if (seen.has(i)) continue;
      seen.add(i);
      let bucket = idx.get(key);
      if (!bucket) {
        bucket = [];
        idx.set(key, bucket);
      }
      bucket.push(i);
    }
  });
  return idx;
}

function findExactMatches(
  sp: SourceTrack,
  fnameIdx: Map<string, number[]>,
): number[] {
  const artist = (sp.artist ?? "").trim();
  const title = (sp.title ?? "").trim();
  const probes: string[] = [];
  if (artist && title) probes.push(`${artist} - ${title}`);
  const src = (sp.source_line ?? "").trim();
  if (src) probes.push(src);
  if (title) probes.push(title);
  for (const p of probes) {
    const key = normForExact(p);
    if (key && fnameIdx.has(key)) return fnameIdx.get(key)!;
  }
  return [];
}

/** Coarse artist-bucket index keyed on first word of normalized artist
 * (and a fallback first-word of title). Cheap pre-filter for the fuzzy
 * scorer — we only run fuzz on candidates whose first word matches. */
function buildArtistIndex(library: Track[]): Map<string, number[]> {
  const idx = new Map<string, number[]>();
  library.forEach((t, i) => {
    const firstArt = normalizeText(t.artist ?? "").split(" ")[0];
    if (firstArt) {
      let b = idx.get(firstArt);
      if (!b) {
        b = [];
        idx.set(firstArt, b);
      }
      b.push(i);
    }
    const firstTit = normalizeText(t.title ?? "").split(" ")[0];
    if (firstTit && firstTit !== firstArt) {
      let b = idx.get(firstTit);
      if (!b) {
        b = [];
        idx.set(firstTit, b);
      }
      b.push(i);
    }
  });
  return idx;
}

function durationScore(spotifyMs: number, fileSeconds: number): number {
  if (!spotifyMs || !fileSeconds) return 50.0;
  const diff = Math.abs(spotifyMs / 1000 - fileSeconds);
  if (diff <= 3) return 100.0;
  if (diff >= 30) return 0.0;
  return Math.max(0.0, 100.0 - (diff - 3) * (100.0 / 27));
}

function spotifyIsRemix(track: SourceTrack): boolean {
  const blob = `${track.title ?? ""}`.toLowerCase();
  return blob.includes("remix") || blob.includes(" mix)") || blob.includes("rmx");
}

function tokenSetRatio(a: string, b: string): number {
  return fuzzball.token_set_ratio(a, b);
}
function ratio(a: string, b: string): number {
  return fuzzball.ratio(a, b);
}

function variantOf(t: Track): VariantFlags {
  return classifyVariant(t.filename ?? "", t.title ?? "");
}

// ─── Scoring ────────────────────────────────────────────────────────────────

export function scoreCandidate(sp: SourceTrack, file: Track): number {
  const spArtist = normalizeText(sp.artist ?? "");
  const spTitle = normalizeText(sp.title ?? "");
  const fileTitle = normalizeText(file.title ?? "");

  // Reject suspiciously short file titles vs long Spotify titles.
  if (spTitle.length >= 8 && fileTitle.length < 6) return 0;

  // Title: both token-set (lenient) AND strict ratio. Use min(set,
  // strict+15) so a single shared word can't carry the score on
  // token_set alone.
  const titleSet = tokenSetRatio(spTitle, fileTitle);
  const titleStrict = ratio(spTitle, fileTitle);
  const titleScore = Math.min(titleSet, titleStrict + 15);

  const artistScore = tokenSetRatio(
    spArtist,
    normalizeText(file.artist ?? ""),
  );
  const durScore = durationScore(
    sp.duration_ms ?? 0,
    file.duration ?? 0,
  );

  // Hard rejects.
  if (titleScore < MIN_TITLE_INDIVIDUAL) return 0;
  if (
    artistScore < MIN_ARTIST_INDIVIDUAL &&
    titleScore < COVER_TITLE_THRESHOLD
  ) {
    return 0;
  }

  const base =
    W_TITLE * titleScore + W_ARTIST * artistScore + W_DURATION * durScore;

  const variant = variantOf(file);
  let bonus = 0;
  if (variant.edit) bonus += BONUS_DJ_EDIT;
  if (variant.intro) bonus += BONUS_INTRO;
  if (variant.clean) bonus += BONUS_CLEAN;
  if (variant.remix && !spotifyIsRemix(sp)) bonus += PENALTY_REMIX_NO_REQ;

  const crateCount = file.crate_count ?? 0;
  if (crateCount > 0) {
    bonus += Math.min(crateCount * BONUS_CRATE_COUNT_PER, BONUS_CRATE_COUNT_MAX);
  }

  return base + bonus;
}

/** Same as scoreCandidate but without the hard rejects on title/artist
 * component thresholds — used for the best-guess fallback. */
export function scoreCandidateRelaxed(sp: SourceTrack, file: Track): number {
  const spArtist = normalizeText(sp.artist ?? "");
  const spTitle = normalizeText(sp.title ?? "");
  const fileTitle = normalizeText(file.title ?? "");

  if (spTitle.length >= 8 && fileTitle.length < 6) return 0;

  const titleSet = tokenSetRatio(spTitle, fileTitle);
  const titleStrict = ratio(spTitle, fileTitle);
  const titleScore = Math.min(titleSet, titleStrict + 15);

  const artistScore = tokenSetRatio(
    spArtist,
    normalizeText(file.artist ?? ""),
  );
  const durScore = durationScore(
    sp.duration_ms ?? 0,
    file.duration ?? 0,
  );

  const base =
    W_TITLE * titleScore + W_ARTIST * artistScore + W_DURATION * durScore;

  const variant = variantOf(file);
  let bonus = 0;
  if (variant.edit) bonus += BONUS_DJ_EDIT;
  if (variant.intro) bonus += BONUS_INTRO;
  if (variant.clean) bonus += BONUS_CLEAN;
  if (variant.remix && !spotifyIsRemix(sp)) bonus += PENALTY_REMIX_NO_REQ;

  const crateCount = file.crate_count ?? 0;
  if (crateCount > 0) {
    bonus += Math.min(crateCount * BONUS_CRATE_COUNT_PER, BONUS_CRATE_COUNT_MAX);
  }
  return base + bonus;
}

// ─── Auto-chooser ───────────────────────────────────────────────────────────

function chooseCandidates(
  candidates: Candidate[],
): { chosen: Candidate[]; note: MatchNote } {
  if (candidates.length === 0) return { chosen: [], note: "no match" };
  const top = candidates[0];
  const topScore = top.score;
  const topVariant = variantOf(top);
  const isTopEdit = !!topVariant.edit;

  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.path === top.path) continue;
    if (topScore - c.score > 12) break;
    const cVariant = variantOf(c);
    if (!!cVariant.edit !== isTopEdit) {
      return { chosen: [top, c], note: "edit + original" };
    }
  }
  return { chosen: [top], note: "single match" };
}

// ─── Public entry point ─────────────────────────────────────────────────────

export type MatchOpts = {
  topN?: number;
  /** Map from custom-match normalized key → file path. Pass the loaded
   * custom-matches store. */
  customLookup?: (artist: string, title: string) => string | null;
};

export function matchPlaylist(
  sources: SourceTrack[],
  library: Track[],
  opts: MatchOpts = {},
): MatchResult[] {
  const topN = opts.topN ?? 5;
  const customLookup = opts.customLookup;

  const artistIdx = buildArtistIndex(library);
  const fnameIdx = buildFilenameIndex(library);
  const pathToIdx = new Map<string, number>();
  library.forEach((t, i) => {
    if (t.path) pathToIdx.set(t.path, i);
  });

  const results: MatchResult[] = [];
  for (const sp of sources) {
    const spArtist = normalizeText(sp.artist ?? "");
    const spTitle = normalizeText(sp.title ?? "");

    // Custom-match short-circuit.
    let customIdx: number | undefined;
    if (customLookup) {
      const customPath = customLookup(sp.artist ?? "", sp.title ?? "");
      if (customPath) customIdx = pathToIdx.get(customPath);
    }

    // Exact-filename short-circuit.
    const exactIdxs = findExactMatches(sp, fnameIdx);

    // Coarse artist bucket.
    const keys = new Set<string>();
    const firstArt = spArtist.split(" ")[0];
    if (firstArt) keys.add(firstArt);
    const firstTit = spTitle.split(" ")[0];
    if (firstTit) keys.add(firstTit);

    let candidateIdxs = new Set<number>();
    for (const k of keys) {
      const bucket = artistIdx.get(k);
      if (bucket) for (const i of bucket) candidateIdxs.add(i);
    }
    if (candidateIdxs.size < 5) {
      candidateIdxs = new Set(library.map((_, i) => i));
    }

    // Score.
    const scored: Array<{ s: number; i: number }> = [];
    for (const i of candidateIdxs) {
      const s = scoreCandidate(sp, library[i]);
      if (s >= MIN_SCORE) scored.push({ s, i });
    }
    scored.sort((a, b) => b.s - a.s);

    // Build initial candidates list.
    type CandEntry = {
      s: number;
      i: number;
      isExact?: boolean;
      isCustom?: boolean;
    };
    let candList: CandEntry[] = scored.map((x) => ({ s: x.s, i: x.i }));

    // Promote exact-filename hits to score 100, deduped.
    if (exactIdxs.length > 0) {
      const exactSet = new Set(exactIdxs);
      candList = candList.filter((c) => !exactSet.has(c.i));
      const exactEntries: CandEntry[] = exactIdxs.map((i) => ({
        s: 100,
        i,
        isExact: true,
      }));
      candList = exactEntries.concat(candList);
    }

    // Promote custom-match pick ahead of everything else.
    if (customIdx !== undefined) {
      candList = candList.filter((c) => c.i !== customIdx);
      candList.unshift({ s: 100, i: customIdx, isCustom: true });
    }

    const candidates: Candidate[] = candList.slice(0, topN).map((x) => {
      const t = library[x.i];
      return {
        ...t,
        score: Math.round(x.s * 10) / 10,
        variant: variantOf(t),
        is_exact_filename: x.isExact,
        is_custom_match: x.isCustom,
      };
    });

    let { chosen, note } = chooseCandidates(candidates);
    if (customIdx !== undefined && note !== "no match") note = "remembered pick";
    else if (exactIdxs.length > 0 && note !== "no match") note = "exact filename";

    // Best-guess fallback when chosen is empty.
    const bestGuess: Candidate[] = [];
    if (chosen.length === 0 && candidateIdxs.size > 0) {
      const relaxed: Array<{ s: number; i: number }> = [];
      for (const i of candidateIdxs) {
        const s = scoreCandidateRelaxed(sp, library[i]);
        if (s >= BEST_GUESS_MIN) relaxed.push({ s, i });
      }
      relaxed.sort((a, b) => b.s - a.s);
      for (const { s, i } of relaxed.slice(0, BEST_GUESS_TOP_N)) {
        const t = library[i];
        bestGuess.push({
          ...t,
          score: Math.round(s * 10) / 10,
          variant: variantOf(t),
          is_best_guess: true,
          confidence_pct: Math.round(Math.min(99, s)),
        });
      }
    }

    results.push({
      spotify_track: sp,
      candidates,
      chosen,
      note,
      best_guess: bestGuess,
    });
  }
  return results;
}

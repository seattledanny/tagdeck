/**
 * Per-track "processed" detection — the first slice of Groovix suite
 * integration that turns TagDeck into the front door of the pipeline
 *   TagDeck organizes → ReadySet preps → MixStem creates.
 *
 * A track is **Processed** when it is both **Clean** and **Cued**:
 *
 *   Clean ✓  — the audio has been through Platinum Notes. We detect this
 *              from the strongest signal available:
 *                1. an explicit `_PN` / ` PN` filename suffix (the owner's
 *                   track-prep convention — `Song - Artist PN.mp3`), OR
 *                2. a measured loudness flag written by ReadySet's PN-match
 *                   (`loudness_lufs`, populated later — nullable today), OR
 *                3. the legacy assumption: the owner's whole current library
 *                   was built PN → MIK → Serato, so a track that carries
 *                   MIK/Serato cues almost certainly went through PN even
 *                   though PN did not rename the file. This is on by default
 *                   (see `getAssumeLegacyClean`) and is what makes the
 *                   existing library read Processed on first run, per the
 *                   product decision. When it fires, `cleanReason` is
 *                   `"legacy-assumed"` so the UI can show it as *assumed*
 *                   rather than *verified*.
 *
 *   Cues ✓   — the file carries hot cues. We reuse the `cue_count` the Rust
 *              scanner already extracts from the Serato Markers2 GEOB frame
 *              (see `src-tauri/src/serato_markers.rs`). MIK writes its cues
 *              into that same frame, so `cue_count > 0` covers both.
 *
 *   Processed = Clean AND Cues.
 *
 * **Sections** is a SEPARATE flag, NOT part of Processed. It's true only when
 * allin1 / ReadySet section data exists for the track (`sections_json`,
 * populated later). Most legacy tracks read `–` because Sections is the new
 * step the pipeline adds — a missing Sections must never make a track read
 * "unprocessed".
 *
 * This module is pure + framework-free so it's unit-testable and can run in
 * the `filtered` hot loop over 30K tracks without allocating.
 */
import type { Track } from "./db";

export type CleanReason =
  | "pn-suffix" // verified: `_PN` / ` PN` filename suffix
  | "loudness-flag" // verified: measured loudness written by ReadySet
  | "legacy-assumed" // assumed: legacy PN+MIK library (has cues)
  | "none";

export type ProcessingStatus = {
  /** Clean AND Cues — the headline "ready for the pipeline" flag. */
  processed: boolean;
  /** Platinum-Notes loudness done (verified or legacy-assumed). */
  clean: boolean;
  /** Why `clean` is true — lets the UI distinguish verified from assumed. */
  cleanReason: CleanReason;
  /** Whether `clean` rests only on the legacy assumption (soft signal). */
  cleanAssumed: boolean;
  /** Has hot cues (Serato Markers2 / MIK). */
  cues: boolean;
  /** Raw cue count (0 when none / unknown). */
  cueCount: number;
  /** allin1 / ReadySet section data present. Separate from `processed`. */
  sections: boolean;
};

export type ProcessingOpts = {
  /** Treat a legacy MIK-cued track as Clean even without a `_PN` suffix.
   *  Default true — the owner's whole current library is PN+MIK. */
  assumeLegacyClean?: boolean;
};

/** Matches the owner's Platinum-Notes suffix: `..._PN.mp3` or `... PN.mp3`
 *  (case-insensitive), with or without a file extension. The separator is a
 *  space or underscore so we don't false-positive on a title ending in
 *  "...PN" glued to the previous word. */
export const PN_SUFFIX_RE = /[ _]PN(\.[A-Za-z0-9]+)?$/i;

/** True when the filename carries the Platinum-Notes suffix. */
export function hasPnSuffix(filename: string | null | undefined): boolean {
  if (!filename) return false;
  return PN_SUFFIX_RE.test(filename.trim());
}

const ASSUME_LEGACY_CLEAN_KEY = "groovix-tagdeck:assume-legacy-clean";

/** Whether the legacy-clean assumption is enabled (default true). Persisted
 *  to localStorage so power users can turn it off to see the *verified*-only
 *  picture (PN suffix / measured loudness). Safe in non-browser contexts. */
export function getAssumeLegacyClean(): boolean {
  try {
    return localStorage.getItem(ASSUME_LEGACY_CLEAN_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setAssumeLegacyClean(on: boolean): void {
  try {
    localStorage.setItem(ASSUME_LEGACY_CLEAN_KEY, on ? "1" : "0");
  } catch {
    /* private mode / quota — non-fatal, detection falls back to default */
  }
}

/**
 * Compute the processing status for a track. Pure — reads only the track's
 * own fields (`filename`, `cue_count`, and the optional `loudness_lufs` /
 * `sections_json` enrichments) so it can't diverge from what's on disk and
 * never touches the audio file.
 */
export function computeProcessing(
  track: Pick<Track, "filename" | "cue_count"> & {
    loudness_lufs?: number | null;
    sections_json?: string | null;
  },
  opts: ProcessingOpts = {},
): ProcessingStatus {
  const assumeLegacyClean = opts.assumeLegacyClean ?? true;

  const cueCount = track.cue_count ?? 0;
  const cues = cueCount > 0;

  const pn = hasPnSuffix(track.filename);
  const loudness =
    track.loudness_lufs != null && Number.isFinite(track.loudness_lufs);
  const legacyClean = assumeLegacyClean && cues;

  let cleanReason: CleanReason = "none";
  if (pn) cleanReason = "pn-suffix";
  else if (loudness) cleanReason = "loudness-flag";
  else if (legacyClean) cleanReason = "legacy-assumed";

  const clean = cleanReason !== "none";
  const cleanAssumed = cleanReason === "legacy-assumed";

  const sections =
    typeof track.sections_json === "string" &&
    track.sections_json.trim().length > 0;

  return {
    processed: clean && cues,
    clean,
    cleanReason,
    cleanAssumed,
    cues,
    cueCount,
    sections,
  };
}

/** Convenience: is this track processed, using the persisted assumption
 *  setting? Used by the library filter's hot loop. */
export function isProcessed(
  track: Pick<Track, "filename" | "cue_count"> & {
    loudness_lufs?: number | null;
  },
  assumeLegacyClean: boolean = getAssumeLegacyClean(),
): boolean {
  const cueCount = track.cue_count ?? 0;
  if (cueCount <= 0) return false; // no cues ⇒ never processed
  if (hasPnSuffix(track.filename)) return true;
  if (track.loudness_lufs != null && Number.isFinite(track.loudness_lufs))
    return true;
  return assumeLegacyClean; // legacy PN+MIK assumption
}

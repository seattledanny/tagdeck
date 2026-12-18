/**
 * Clean-coverage detector — finds library gaps where you have an
 * explicit/dirty version of a song but no clean sibling.
 *
 * Why this matters for an event DJ: school dances, bar/bat mitzvahs,
 * and most corporate gigs need the clean version. Showing up with only
 * the dirty cut is a recoverable mistake during prep — but only if you
 * see it before the gig.
 *
 * The variant flags (`variant_clean` / `variant_dirty`) are set by the
 * Rust scanner from filename patterns ("[Clean]", "(Dirty)", etc.) and
 * by the matcher / manual edits. A "gap" is defined as:
 *
 *   - at least one library file has `variant_dirty = 1`, AND
 *   - no library file with the same normalized artist + title has
 *     `variant_clean = 1`.
 *
 * Tracks with neither flag aren't gaps — they could be radio edits with
 * clean lyrics that were never labeled. We err on the side of NOT
 * flagging false positives.
 */
import type { Track } from "./db";

export type CleanGap = {
  /** Display artist/title (taken from the first dirty file, since the
   *  group is keyed by normalized values). */
  artist: string;
  title: string;
  /** All files in the library that are the dirty variant of this song —
   *  usually one but DJs do collect multiple cuts. */
  dirty_files: Track[];
  /** Sibling files that aren't flagged either way. Surfaced as "maybe
   *  one of these is actually clean?" — user can confirm by tagging. */
  unflagged_files: Track[];
};

/** Same normalize the inspiration overlap uses — collapses parens,
 *  diacritics, punctuation so "Beyoncé" matches "Beyonce" and
 *  "WAP (feat. Megan Thee Stallion)" matches "WAP". */
function normalize(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s*[\(\[][^)\]]*[\)\]]/g, "")
    .replace(/[''‘’`]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/[^a-z0-9'&\s-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function key(artist: string, title: string): string {
  const primary = (artist || "").split(",")[0] ?? "";
  return `${normalize(primary)}|${normalize(title)}`;
}

export function findCleanGaps(library: Track[]): CleanGap[] {
  // Group by normalized artist+title in one pass.
  type Bucket = {
    artist: string;
    title: string;
    clean: Track[];
    dirty: Track[];
    unflagged: Track[];
  };
  const buckets = new Map<string, Bucket>();

  for (const t of library) {
    if (!t.artist || !t.title) continue;
    const k = key(t.artist, t.title);
    let b = buckets.get(k);
    if (!b) {
      b = {
        artist: t.artist,
        title: t.title,
        clean: [],
        dirty: [],
        unflagged: [],
      };
      buckets.set(k, b);
    }
    if (t.variant_clean) b.clean.push(t);
    else if (t.variant_dirty) b.dirty.push(t);
    else b.unflagged.push(t);
  }

  const gaps: CleanGap[] = [];
  for (const b of buckets.values()) {
    // Gap only if there's at least one dirty file AND zero clean files.
    if (b.dirty.length === 0) continue;
    if (b.clean.length > 0) continue;
    gaps.push({
      artist: b.artist,
      title: b.title,
      dirty_files: b.dirty,
      unflagged_files: b.unflagged,
    });
  }

  // Sort alphabetically by artist so the panel reads as a checklist
  // rather than a random-order pile.
  gaps.sort((a, b) => {
    const ar = a.artist.localeCompare(b.artist, undefined, {
      sensitivity: "base",
    });
    if (ar !== 0) return ar;
    return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
  });

  return gaps;
}

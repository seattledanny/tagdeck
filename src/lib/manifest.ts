/**
 * C1 · Crate / mix sharing manifest format.
 *
 * Manifests are lightweight JSON — track *references*, not audio. A
 * recipient DJ imports the manifest and TagDeck resolves each ref
 * against their own library. If they own the same track (by ISRC,
 * fuzz-matched title+artist, or duration±BPM), the crate loads
 * instantly. Otherwise the ref shows as "missing" so they can hunt
 * it down.
 *
 * Schema v1 — designed to be human-readable enough to paste in a
 * Discord message, and stable enough to round-trip without loss.
 *
 *   {
 *     "$schema": "groovix://manifest/v1",
 *     "kind": "crate" | "mix",
 *     "name": "Bar Mitzvah Bangers 2024",
 *     "description": "Pre-cocktails warmup",
 *     "curator": "@danny",
 *     "created_at": 1715000000,
 *     "tracks": [
 *       {
 *         "artist": "Drake",
 *         "title": "One Dance",
 *         "isrc": "GBUM71600312",     // when known
 *         "duration_seconds": 173,    // when known
 *         "bpm": 104,                 // when known
 *         "key": "8A"                 // when known
 *       },
 *       ...
 *     ]
 *   }
 *
 * Matching strategy (per recipient track):
 *   1. ISRC exact (when both sides have it) — definitive
 *   2. Normalized title + artist equality — strong
 *   3. Normalized title + artist + duration±2s — backup for common
 *      title clashes ("Cruel Summer" exists by 7 different artists)
 *   4. Otherwise: mark missing
 */
import type { Track } from "./db";

export const MANIFEST_SCHEMA = "groovix://manifest/v1";

export type ManifestTrack = {
  artist: string;
  title: string;
  isrc?: string;
  duration_seconds?: number;
  bpm?: number;
  key?: string;
  album?: string;
};

export type Manifest = {
  $schema: string;
  kind: "crate" | "mix";
  name: string;
  description?: string;
  curator?: string;
  created_at: number;
  tracks: ManifestTrack[];
};

export type ResolvedManifestTrack = {
  source: ManifestTrack;
  match: Track | null;
  confidence: "isrc" | "title-artist" | "fuzz" | "none";
};

export type ResolveReport = {
  manifest: Manifest;
  resolved: ResolvedManifestTrack[];
  matched_count: number;
  missing_count: number;
};

function normalize(s: string): string {
  if (!s) return "";
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // diacritics
    .replace(/\(.*?\)/g, " ") // parens content
    .replace(/\[.*?\]/g, " ")
    .replace(/\s+(feat|featuring|ft|with)\.?\s+.+$/i, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Build a manifest from an in-app crate (a SavedList's selectedPaths
 *  + the resolved tracks). Caller passes the actual Track objects so
 *  we can include rich metadata for resolution on the receiver side. */
export function buildManifest(opts: {
  kind: "crate" | "mix";
  name: string;
  description?: string;
  curator?: string;
  tracks: Track[];
}): Manifest {
  return {
    $schema: MANIFEST_SCHEMA,
    kind: opts.kind,
    name: opts.name,
    description: opts.description,
    curator: opts.curator,
    created_at: Math.floor(Date.now() / 1000),
    tracks: opts.tracks.map((t) => {
      const out: ManifestTrack = {
        artist: t.artist || "",
        title: t.title || "",
      };
      // Some tracks have ISRC in their comment field (Mixed In Key
      // writes it there). Don't try to parse — just skip.
      if (t.duration != null) out.duration_seconds = t.duration;
      if (t.bpm != null) out.bpm = Math.round(t.bpm);
      if (t.key) out.key = t.key;
      if (t.album) out.album = t.album;
      return out;
    }),
  };
}

/** Validate + parse a JSON blob into a typed Manifest. Throws on
 *  malformed input — caller catches + shows the message. */
export function parseManifest(json: string): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    throw new Error(`Not valid JSON: ${(e as Error).message}`);
  }
  if (!raw || typeof raw !== "object") {
    throw new Error("Manifest must be a JSON object");
  }
  const m = raw as Partial<Manifest>;
  if (m.$schema !== MANIFEST_SCHEMA) {
    throw new Error(
      `Unknown schema: ${String(m.$schema)} (expected ${MANIFEST_SCHEMA})`,
    );
  }
  if (m.kind !== "crate" && m.kind !== "mix") {
    throw new Error("Manifest kind must be 'crate' or 'mix'");
  }
  if (typeof m.name !== "string" || !m.name.trim()) {
    throw new Error("Manifest must have a name");
  }
  if (!Array.isArray(m.tracks)) {
    throw new Error("Manifest must have a tracks[] array");
  }
  return {
    $schema: MANIFEST_SCHEMA,
    kind: m.kind,
    name: m.name,
    description: m.description,
    curator: m.curator,
    created_at: typeof m.created_at === "number" ? m.created_at : Date.now(),
    tracks: m.tracks
      .filter((t): t is ManifestTrack => !!t && typeof t === "object")
      .map((t) => ({
        artist: String(t.artist ?? ""),
        title: String(t.title ?? ""),
        isrc: t.isrc ? String(t.isrc) : undefined,
        duration_seconds:
          typeof t.duration_seconds === "number"
            ? t.duration_seconds
            : undefined,
        bpm: typeof t.bpm === "number" ? t.bpm : undefined,
        key: t.key ? String(t.key) : undefined,
        album: t.album ? String(t.album) : undefined,
      })),
  };
}

/** Resolve a manifest's tracks against an in-memory library. */
export function resolveManifest(
  manifest: Manifest,
  library: Track[],
): ResolveReport {
  // Pre-index the library by (normalized artist + normalized title) and
  // a separate (norm+norm+round(duration)) index for the fuzz step.
  const byTitleArtist = new Map<string, Track[]>();
  const byTitleArtistDur = new Map<string, Track[]>();
  for (const t of library) {
    const key = `${normalize(t.artist)}|${normalize(t.title)}`;
    if (!byTitleArtist.has(key)) byTitleArtist.set(key, []);
    byTitleArtist.get(key)!.push(t);
    if (t.duration != null) {
      const dk = `${key}|${Math.round(t.duration)}`;
      if (!byTitleArtistDur.has(dk)) byTitleArtistDur.set(dk, []);
      byTitleArtistDur.get(dk)!.push(t);
    }
  }

  const resolved: ResolvedManifestTrack[] = manifest.tracks.map((src) => {
    const titleArtistKey = `${normalize(src.artist)}|${normalize(src.title)}`;
    const candidates = byTitleArtist.get(titleArtistKey) ?? [];

    // 1. ISRC exact — Track type doesn't currently expose ISRC, so this
    //    branch is reserved for when we add it. (Most files don't have
    //    it in tags so this would need a scanner enhancement to surface.)
    //    For now: skip ISRC matching.

    // 2. Title + artist equality. If exactly one library candidate,
    //    that's the match. If multiple, fall through to fuzz step.
    if (candidates.length === 1) {
      return { source: src, match: candidates[0], confidence: "title-artist" };
    }

    // 3. Duration disambiguation — pick the candidate within ±2s of
    //    the source duration, if the source has one.
    if (candidates.length > 1 && src.duration_seconds != null) {
      const dur = src.duration_seconds;
      const best = candidates
        .filter((c) => c.duration != null && Math.abs(c.duration - dur) <= 2)
        .sort((a, b) =>
          Math.abs((a.duration ?? 0) - dur) -
          Math.abs((b.duration ?? 0) - dur),
        )[0];
      if (best) {
        return { source: src, match: best, confidence: "fuzz" };
      }
    }
    // No duration to disambiguate but still got candidates? Pick the
    // first as a best-effort match with low confidence.
    if (candidates.length > 1) {
      return { source: src, match: candidates[0], confidence: "fuzz" };
    }

    return { source: src, match: null, confidence: "none" };
  });

  const matched_count = resolved.filter((r) => r.match != null).length;
  return {
    manifest,
    resolved,
    matched_count,
    missing_count: resolved.length - matched_count,
  };
}

/** Serialize a manifest to pretty JSON for sharing. */
export function manifestToJson(m: Manifest): string {
  return JSON.stringify(m, null, 2);
}

/** A filesystem-safe filename for a manifest. */
export function manifestFilename(m: Manifest): string {
  const safe = m.name
    .replace(/[^A-Za-z0-9 _\-()&.']/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();
  return `${safe || "crate"}.groovix.json`;
}

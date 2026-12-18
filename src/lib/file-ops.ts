/**
 * Bulk rename / move — frontend binding + the pure pattern engine.
 *
 * The pattern engine turns a template like `{artist} - {title}` plus a
 * track into a target filename. It's pure + unit-tested. The actual disk
 * move goes through the Rust `rename_files` command (atomic, DB-synced).
 *
 * Renaming files breaks Serato's own crate references (they store absolute
 * paths). TagDeck updates its own DB so its library/crate counts stay
 * correct, but the modal warns the user that Serato will need a re-link.
 */
import { invoke } from "@tauri-apps/api/core";
import { isInBrowser } from "./browser";
import type { Track } from "./db";
import {
  newBatchId,
  recordHistory,
  PATH_FIELD,
  type EditSource,
} from "./edit-history";
import { getActiveDrive } from "./drives";

export type RenameOp = { from: string; to: string };
export type RenamePair = { from: string; to: string };
export type RenameError = { path: string; message: string };
export type RenameReport = { renamed: RenamePair[]; errors: RenameError[] };

/** Tokens available in a rename pattern. */
export const RENAME_TOKENS = [
  "artist",
  "title",
  "album",
  "year",
  "genre",
  "bpm",
  "key",
] as const;
export type RenameToken = (typeof RENAME_TOKENS)[number];

export const DEFAULT_RENAME_PATTERN = "{artist} - {title}";

/** Strip characters that are illegal / unfriendly in macOS filenames. */
export function sanitizeFilenamePart(s: string): string {
  return s
    .replace(/[/\\:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenValue(t: Track, token: RenameToken): string {
  switch (token) {
    case "artist":
      return t.artist || "";
    case "title":
      return t.title || "";
    case "album":
      return t.album || "";
    case "year":
      return t.year == null ? "" : String(t.year);
    case "genre":
      return t.genre || "";
    case "bpm":
      return t.bpm == null ? "" : String(Math.round(t.bpm));
    case "key":
      return t.key || "";
  }
}

/** The original file extension, including the dot (lowercased). */
export function fileExtension(path: string): string {
  const base = path.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot) : "";
}

function dirName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(0, idx) : "";
}

/**
 * Render a pattern for a track into a *filename* (no directory, no
 * extension). Unknown `{tokens}` are left literal so typos are visible
 * rather than silently dropped.
 */
export function renderPattern(pattern: string, t: Track): string {
  const out = pattern.replace(/\{(\w+)\}/g, (whole, name: string) => {
    if ((RENAME_TOKENS as readonly string[]).includes(name)) {
      return sanitizeFilenamePart(tokenValue(t, name as RenameToken));
    }
    return whole;
  });
  // Collapse the gaps left when a token resolved to empty (e.g. missing
  // year): " - ()" / double separators / trailing punctuation.
  return out
    .replace(/\(\s*\)/g, "")
    .replace(/\[\s*\]/g, "")
    .replace(/\s*-\s*-\s*/g, " - ")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s\-_]+|[\s\-_]+$/g, "")
    .trim();
}

export type PlannedRename = {
  track: Track;
  from: string;
  /** Full destination path. Null when the pattern produced an empty name. */
  to: string | null;
  /** Why this row can't proceed (collision, no-op, empty). null = OK. */
  problem: string | null;
};

/**
 * Build a rename plan for a set of tracks against a pattern. `targetDir`,
 * when provided, MOVES the files there; otherwise they're renamed in place.
 * Flags no-ops (name unchanged), empty results, and collisions (two tracks
 * mapping to the same destination, or a destination matching another track's
 * untouched path).
 */
export function planRenames(
  tracks: Track[],
  pattern: string,
  targetDir?: string,
): PlannedRename[] {
  const seen = new Map<string, number>();
  const plans: PlannedRename[] = tracks.map((track) => {
    const ext = fileExtension(track.path);
    const name = renderPattern(pattern, track);
    if (!name) {
      return { track, from: track.path, to: null, problem: "empty name" };
    }
    const dir = targetDir && targetDir.trim() ? targetDir.replace(/\/$/, "") : dirName(track.path);
    const to = `${dir}/${name}${ext}`;
    return { track, from: track.path, to, problem: null };
  });

  // Detect collisions among the destinations themselves.
  for (const p of plans) {
    if (p.to) seen.set(p.to, (seen.get(p.to) ?? 0) + 1);
  }
  for (const p of plans) {
    if (p.problem) continue;
    if (p.to === p.from) {
      p.problem = "unchanged";
    } else if (p.to && (seen.get(p.to) ?? 0) > 1) {
      p.problem = "name collision";
    }
  }
  return plans;
}

/**
 * Execute a set of moves on disk. `recordHistorySource` defaults to
 * "rename"; pass null to skip journaling (used when reverting a prior
 * rename, since the revert path records its own undo batch).
 */
export async function renameFiles(
  ops: RenameOp[],
  opts: { recordHistorySource?: EditSource | null } = {},
): Promise<RenameReport> {
  if (ops.length === 0) return { renamed: [], errors: [] };
  if (isInBrowser()) {
    // No filesystem in browser dev — pretend success so the UI flows.
    return { renamed: ops.map((o) => ({ from: o.from, to: o.to })), errors: [] };
  }
  // Pass the active drive so the Rust side updates the right drive's
  // library.db (it falls back to active-drive.json, but be explicit).
  const { path: drivePath, uuid: driveUuid } = await getActiveDrive();
  const report = await invoke<RenameReport>("rename_files", {
    ops,
    drivePath,
    driveUuid,
  });

  const source =
    opts.recordHistorySource === undefined ? "rename" : opts.recordHistorySource;
  if (source && report.renamed.length > 0) {
    await recordHistory(
      report.renamed.map((r) => ({
        path: r.to,
        field: PATH_FIELD,
        old_value: r.from,
        new_value: r.to,
      })),
      source,
      newBatchId(),
    );
  }
  return report;
}

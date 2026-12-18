/**
 * Folder tree derived from a flat list of track paths.
 *
 * Each track's absolute path is broken into directory segments after the
 * /Volumes/<drive>/ prefix is stripped, then folded into a recursive
 * Map-of-FolderNode. Counts are recursive: a parent shows the sum of
 * its children's tracks.
 *
 * Used by DriveFolderDropdown to render the nested folder browser the
 * topbar chip opens.
 */
import type { Track } from "./db";

export type FolderNode = {
  /** Display name — the last segment of fullPath. "" for the root. */
  name: string;
  /** Relative path from the drive root, e.g. "Music Library/Pop".
   * Empty string for the root sentinel. */
  fullPath: string;
  /** Tracks that descend from this folder (including its children). */
  trackCount: number;
  /** Tracks directly in this folder (no subfolder hop). */
  ownCount: number;
  /** Depth from the root. Root is 0, top-level dirs are 1. */
  depth: number;
  /** Children, keyed by their last path segment so order can be sorted
   * for display without re-building. */
  children: Map<string, FolderNode>;
};

/** Return the relative directory path for a track (drive root → file's
 * parent directory). Used by the filter to test "is this track under
 * the selected folder". */
export function relativeDirOf(t: Track): string {
  const parts = t.path.split("/").filter(Boolean);
  if (parts[0] === "Volumes" && parts.length > 2) {
    parts.shift(); // "Volumes"
    parts.shift(); // drive name
  }
  parts.pop(); // filename
  return parts.join("/");
}

export function buildFolderTree(tracks: Track[]): FolderNode {
  const root: FolderNode = {
    name: "",
    fullPath: "",
    trackCount: 0,
    ownCount: 0,
    depth: 0,
    children: new Map(),
  };
  for (const t of tracks) {
    if (!t.path) continue;
    const dir = relativeDirOf(t);
    if (!dir) {
      root.ownCount++;
      root.trackCount++;
      continue;
    }
    const parts = dir.split("/");
    let node = root;
    let acc = "";
    let depth = 0;
    for (const p of parts) {
      depth++;
      acc = acc ? acc + "/" + p : p;
      let child = node.children.get(p);
      if (!child) {
        child = {
          name: p,
          fullPath: acc,
          trackCount: 0,
          ownCount: 0,
          depth,
          children: new Map(),
        };
        node.children.set(p, child);
      }
      child.trackCount++;
      node = child;
    }
    node.ownCount++;
    root.trackCount++;
  }
  return root;
}

/** Return children sorted: those with most tracks first, alpha as
 * tie-breaker. Top folders tend to be the user's primary library so
 * this surfaces them up top. */
export function sortedChildren(node: FolderNode): FolderNode[] {
  return Array.from(node.children.values()).sort((a, b) => {
    if (b.trackCount !== a.trackCount) return b.trackCount - a.trackCount;
    return a.name.localeCompare(b.name);
  });
}

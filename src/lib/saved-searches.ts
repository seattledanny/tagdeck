/**
 * Saved searches — name + persist the current search query + filter
 * state for one-click recall later. Pure localStorage (per-user, not
 * per-drive). Works identically in browser + Tauri modes.
 */
import type { FilterState } from "../components/filters";
import { lsGet, lsSet } from "./browser";

const INDEX_KEY = "saved-searches/list";

export type SavedSearch = {
  id: string;
  name: string;
  query: string;
  /** Flattened FilterState — Set's serialize as arrays. */
  filters: SerializedFilters;
  saved_at: number; // unix seconds
};

export type SerializedFilters = {
  editTypes: string[];
  cleanness: string[];
  bpmBuckets: string[];
  camelotKeys: string[];
  energy: number[];
  genres: string[];
  decades: string[];
  inCrates?: boolean;
  unprocessedOnly?: boolean;
};

function uuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function serializeFilters(f: FilterState): SerializedFilters {
  return {
    editTypes: Array.from(f.editTypes),
    cleanness: Array.from(f.cleanness),
    bpmBuckets: Array.from(f.bpmBuckets),
    camelotKeys: Array.from(f.camelotKeys),
    energy: Array.from(f.energy),
    genres: Array.from(f.genres),
    decades: Array.from(f.decades),
    inCrates: f.inCrates,
    unprocessedOnly: f.unprocessedOnly,
  };
}

export function deserializeFilters(s: SerializedFilters): FilterState {
  return {
    editTypes: new Set(
      s.editTypes as unknown as FilterState["editTypes"] extends Set<infer T>
        ? T[]
        : never,
    ),
    cleanness: new Set(
      s.cleanness as unknown as FilterState["cleanness"] extends Set<infer T>
        ? T[]
        : never,
    ),
    bpmBuckets: new Set(s.bpmBuckets),
    camelotKeys: new Set(s.camelotKeys),
    energy: new Set(s.energy),
    genres: new Set(s.genres),
    decades: new Set(s.decades),
    inCrates: s.inCrates ?? false,
    unprocessedOnly: s.unprocessedOnly ?? false,
  };
}

export function isFilterStateEmpty(f: FilterState): boolean {
  return (
    f.editTypes.size === 0 &&
    f.cleanness.size === 0 &&
    f.bpmBuckets.size === 0 &&
    f.camelotKeys.size === 0 &&
    f.energy.size === 0 &&
    f.genres.size === 0 &&
    f.decades.size === 0 &&
    !f.inCrates &&
    !f.unprocessedOnly
  );
}

export function listSavedSearches(): SavedSearch[] {
  return lsGet<SavedSearch[]>(INDEX_KEY, []).sort(
    (a, b) => b.saved_at - a.saved_at,
  );
}

export function saveSearch(
  name: string,
  query: string,
  filters: FilterState,
): SavedSearch {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Saved search name can't be empty");
  const all = listSavedSearches();
  // Replace existing by name (case-insensitive) so re-saving updates.
  const existing = all.find(
    (s) => s.name.toLowerCase() === trimmed.toLowerCase(),
  );
  const next: SavedSearch = existing
    ? {
        ...existing,
        query,
        filters: serializeFilters(filters),
        saved_at: Math.floor(Date.now() / 1000),
      }
    : {
        id: uuid(),
        name: trimmed,
        query,
        filters: serializeFilters(filters),
        saved_at: Math.floor(Date.now() / 1000),
      };
  const updated = existing
    ? all.map((s) => (s.id === existing.id ? next : s))
    : [next, ...all];
  lsSet(INDEX_KEY, updated);
  return next;
}

export function deleteSavedSearch(id: string): void {
  const all = listSavedSearches();
  lsSet(
    INDEX_KEY,
    all.filter((s) => s.id !== id),
  );
}

/** Compact human description for menu hover hints. */
export function describeFilters(s: SerializedFilters): string {
  const parts: string[] = [];
  if (s.editTypes.length) parts.push(`edits:${s.editTypes.length}`);
  if (s.cleanness.length) parts.push(`clean:${s.cleanness.length}`);
  if (s.bpmBuckets.length) parts.push(`bpm:${s.bpmBuckets.length}`);
  if (s.camelotKeys.length) parts.push(`key:${s.camelotKeys.length}`);
  if (s.energy.length) parts.push(`nrg:${s.energy.length}`);
  if (s.genres.length) parts.push(`genre:${s.genres.length}`);
  if (s.decades.length) parts.push(`dec:${s.decades.length}`);
  if (s.inCrates) parts.push("in-crates");
  return parts.length === 0 ? "no filters" : parts.join(" · ");
}

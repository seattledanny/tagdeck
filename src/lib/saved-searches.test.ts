// Saved searches use localStorage — provide a tiny in-memory shim so
// the node-env vitest run has a working storage.
import { beforeEach, describe, expect, it } from "vitest";
import { EMPTY_FILTERS } from "../components/filters";

class MemStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}
if (typeof globalThis.localStorage === "undefined") {
  (globalThis as unknown as { localStorage: MemStorage }).localStorage =
    new MemStorage();
}
import {
  deleteSavedSearch,
  deserializeFilters,
  describeFilters,
  isFilterStateEmpty,
  listSavedSearches,
  saveSearch,
  serializeFilters,
} from "./saved-searches";

beforeEach(() => {
  // Wipe localStorage between tests so suite order doesn't matter.
  if (typeof localStorage !== "undefined") localStorage.clear();
});

describe("serializeFilters / deserializeFilters", () => {
  it("round-trips an empty filter state", () => {
    const round = deserializeFilters(serializeFilters(EMPTY_FILTERS));
    expect(isFilterStateEmpty(round)).toBe(true);
  });

  it("round-trips populated filters", () => {
    const fs = {
      ...EMPTY_FILTERS,
      bpmBuckets: new Set(["120-129"]),
      genres: new Set(["Pop", "Rock"]),
      energy: new Set([7, 8, 9]),
    };
    const round = deserializeFilters(serializeFilters(fs));
    expect(Array.from(round.bpmBuckets).sort()).toEqual(["120-129"]);
    expect(Array.from(round.genres).sort()).toEqual(["Pop", "Rock"]);
    expect(Array.from(round.energy).sort()).toEqual([7, 8, 9]);
  });
});

describe("save / list / delete", () => {
  it("saves a new entry then lists it", () => {
    saveSearch("wedding-bangers", "wedding", EMPTY_FILTERS);
    const all = listSavedSearches();
    expect(all.length).toBe(1);
    expect(all[0].name).toBe("wedding-bangers");
    expect(all[0].query).toBe("wedding");
  });

  it("updates existing entry when saved with the same name (case-insensitive)", () => {
    const first = saveSearch("club-night", "high energy", EMPTY_FILTERS);
    const second = saveSearch("CLUB-NIGHT", "different query", EMPTY_FILTERS);
    expect(second.id).toBe(first.id);
    expect(listSavedSearches().length).toBe(1);
    expect(listSavedSearches()[0].query).toBe("different query");
  });

  it("rejects an empty name", () => {
    expect(() => saveSearch("   ", "x", EMPTY_FILTERS)).toThrow();
  });

  it("delete removes the entry", () => {
    const s = saveSearch("scratch", "", EMPTY_FILTERS);
    deleteSavedSearch(s.id);
    expect(listSavedSearches().length).toBe(0);
  });

  it("orders newest-first", () => {
    saveSearch("a", "", EMPTY_FILTERS);
    // Force a different saved_at timestamp.
    const orig = Date.now;
    Date.now = () => orig() + 5_000;
    try {
      saveSearch("b", "", EMPTY_FILTERS);
    } finally {
      Date.now = orig;
    }
    const all = listSavedSearches();
    expect(all[0].name).toBe("b");
    expect(all[1].name).toBe("a");
  });
});

describe("describeFilters", () => {
  it("says 'no filters' for empty", () => {
    expect(describeFilters(serializeFilters(EMPTY_FILTERS))).toBe(
      "no filters",
    );
  });

  it("summarizes populated", () => {
    const s = serializeFilters({
      ...EMPTY_FILTERS,
      bpmBuckets: new Set(["120-129", "130-139"]),
      genres: new Set(["Pop"]),
    });
    expect(describeFilters(s)).toBe("bpm:2 · genre:1");
  });
});

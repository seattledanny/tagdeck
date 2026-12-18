import { beforeEach, describe, expect, it, vi } from "vitest";

// Same stubbing pattern as tags.test.ts — the tauri plugins error when
// imported in Node, so we mock them up-front before importing ratings.ts.
// All tests exercise the browser/localStorage code paths (isInBrowser()
// is true under vitest because `window.__TAURI_INTERNALS__` is unset).
vi.mock("@tauri-apps/plugin-sql", () => ({
  default: { load: vi.fn() },
}));
vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn(),
  join: vi.fn(),
}));

import {
  _unmatchedKey,
  averageRating,
  listGigDates,
  listLastGigPlays,
  listPlaysForGig,
  listRatingsForTrack,
  listUnratedRecentPlays,
  playStorageKey,
  rateTrack,
  resetRatingsDbCache,
  _resetRatingsModuleForTests,
} from "./ratings";

// Minimal in-memory localStorage shim.
class MemStorage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  key(i: number): string | null {
    return Array.from(this.store.keys())[i] ?? null;
  }
  getItem(k: string): string | null {
    return this.store.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.store.set(k, v);
  }
  removeItem(k: string): void {
    this.store.delete(k);
  }
  clear(): void {
    this.store.clear();
  }
}

beforeEach(() => {
  const ls = new MemStorage();
  (globalThis as unknown as { localStorage: MemStorage }).localStorage = ls;
  (globalThis as unknown as { window: { localStorage: MemStorage } }).window = {
    localStorage: ls,
  };
  _resetRatingsModuleForTests();
});

describe("rateTrack (browser mode)", () => {
  it("appends a rating row and returns the persisted value", async () => {
    const r = await rateTrack("/Volumes/X/a.mp3", 4);
    expect(r.id).toBeGreaterThan(0);
    expect(r.track_path).toBe("/Volumes/X/a.mp3");
    expect(r.rating).toBe(4);
    expect(r.source).toBe("walkthrough");
    expect(r.context).toBeNull();
    expect(r.rated_at).toBeGreaterThan(0);

    const all = await listRatingsForTrack("/Volumes/X/a.mp3");
    expect(all).toHaveLength(1);
    expect(all[0].rating).toBe(4);
  });

  it("respects the optional context + source", async () => {
    const r = await rateTrack("/Volumes/X/a.mp3", 5, {
      context: "gig:2024-06-15",
      source: "manual",
    });
    expect(r.context).toBe("gig:2024-06-15");
    expect(r.source).toBe("manual");
  });

  it("rejects ratings outside 1–5", async () => {
    await expect(rateTrack("/Volumes/X/a.mp3", 0 as 1)).rejects.toThrow();
    await expect(rateTrack("/Volumes/X/a.mp3", 6 as 5)).rejects.toThrow();
    await expect(rateTrack("/Volumes/X/a.mp3", 3.5 as 3)).rejects.toThrow();
  });

  it("rejects empty paths", async () => {
    await expect(rateTrack("", 3)).rejects.toThrow();
  });

  it("keeps multiple ratings for the same track in history", async () => {
    await rateTrack("/Volumes/X/a.mp3", 3);
    // Force a different timestamp so we exercise the append (not collision).
    await new Promise((r) => setTimeout(r, 2));
    await rateTrack("/Volumes/X/a.mp3", 4);
    await new Promise((r) => setTimeout(r, 2));
    await rateTrack("/Volumes/X/a.mp3", 5);

    const all = await listRatingsForTrack("/Volumes/X/a.mp3");
    expect(all).toHaveLength(3);
    // Newest first.
    expect(all.map((r) => r.rating)).toEqual([5, 4, 3]);
  });

  it("collision-bumps when two writes land in the same millisecond", async () => {
    // Pin Date.now so both calls produce identical rated_at and the
    // module has to bump the second one by +1ms internally.
    const fixed = 1_700_000_000_000;
    const spy = vi.spyOn(Date, "now").mockReturnValue(fixed);
    try {
      const a = await rateTrack("/Volumes/X/a.mp3", 4);
      const b = await rateTrack("/Volumes/X/a.mp3", 5);
      expect(a.rated_at).toBe(fixed);
      expect(b.rated_at).toBe(fixed + 1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("averageRating", () => {
  it("returns null for an unrated track", async () => {
    expect(await averageRating("/Volumes/X/never-rated.mp3")).toBeNull();
  });

  it("averages every recorded rating", async () => {
    const path = "/Volumes/X/a.mp3";
    await rateTrack(path, 5);
    await new Promise((r) => setTimeout(r, 2));
    await rateTrack(path, 3);
    await new Promise((r) => setTimeout(r, 2));
    await rateTrack(path, 4);

    expect(await averageRating(path)).toBeCloseTo(4, 5);
  });

  it("ignores ratings on other tracks", async () => {
    await rateTrack("/Volumes/X/a.mp3", 5);
    await rateTrack("/Volumes/X/b.mp3", 1);
    expect(await averageRating("/Volumes/X/a.mp3")).toBe(5);
    expect(await averageRating("/Volumes/X/b.mp3")).toBe(1);
  });
});

describe("listRatingsForTrack", () => {
  it("returns [] for a track that has never been rated", async () => {
    expect(await listRatingsForTrack("/Volumes/X/empty.mp3")).toEqual([]);
  });
});

describe("plays-table queries (browser fallback)", () => {
  // Plays live in a SQLite table the browser can't touch, so the
  // browser-mode contract is: every plays-driven helper returns [].
  it("listGigDates returns []", async () => {
    expect(await listGigDates()).toEqual([]);
  });
  it("listPlaysForGig returns []", async () => {
    expect(await listPlaysForGig("2024-06-15")).toEqual([]);
  });
  it("listLastGigPlays returns []", async () => {
    expect(await listLastGigPlays()).toEqual([]);
  });
  it("listUnratedRecentPlays returns []", async () => {
    expect(await listUnratedRecentPlays()).toEqual([]);
    expect(await listUnratedRecentPlays({ limit: 10 })).toEqual([]);
    expect(
      await listUnratedRecentPlays({ onlySinceUnix: 1_700_000_000 }),
    ).toEqual([]);
  });
});

describe("unmatched-play storage key", () => {
  it("playStorageKey returns matched_path when present", () => {
    expect(
      playStorageKey({
        play_id: 1,
        gig_date: "2024-06-15",
        artist: "Beyonce",
        title: "Halo",
        matched_path: "/Volumes/X/halo.mp3",
        bpm: 80,
        existing_rating: null,
      }),
    ).toBe("/Volumes/X/halo.mp3");
  });

  it("playStorageKey synthesizes a proxy for unmatched plays", () => {
    const key = playStorageKey({
      play_id: 2,
      gig_date: "2024-06-15",
      artist: "Beyonce",
      title: "Halo",
      matched_path: null,
      bpm: null,
      existing_rating: null,
    });
    expect(key).toBe(_unmatchedKey("beyonce", "halo"));
    expect(key.startsWith("unmatched:")).toBe(true);
  });

  it("rateTrack accepts the unmatched proxy key", async () => {
    const key = _unmatchedKey("beyonce", "halo");
    const r = await rateTrack(key, 5);
    expect(r.track_path).toBe(key);
    expect(await averageRating(key)).toBe(5);
  });
});

describe("resetRatingsDbCache", () => {
  // Cache-reset hook is a no-op in browser mode (there's no DB
  // handle to drop), but it must not throw.
  it("can be called safely in browser mode", () => {
    expect(() => resetRatingsDbCache()).not.toThrow();
  });
});

describe("schema idempotency (Tauri path)", () => {
  // We can't open a real SQLite DB under Node, but we CAN verify the
  // lazy-schema bootstrap fires `CREATE TABLE IF NOT EXISTS` (with the
  // IF NOT EXISTS guard) by raw-importing the module source via Vite's
  // `?raw` query. Catches regressions where someone drops the guard
  // and breaks every cold start after the first.
  it("uses IF NOT EXISTS on every DDL statement", async () => {
    const mod = (await import("./ratings.ts?raw")) as { default: string };
    const src = mod.default;
    const creates = src.match(/CREATE\s+(TABLE|INDEX)[^`]*?`/gi) ?? [];
    expect(creates.length).toBeGreaterThan(0);
    for (const stmt of creates) {
      expect(stmt.toUpperCase()).toContain("IF NOT EXISTS");
    }
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// The tauri plugins error when imported in Node — stub them out before
// importing tags.ts. We only exercise the browser-mode (localStorage)
// code paths from tests, but the imports still need to resolve.
vi.mock("@tauri-apps/plugin-sql", () => ({
  default: { load: vi.fn() },
}));
vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn(),
  join: vi.fn(),
}));

import {
  addTagToTrack,
  createTag,
  deleteTag,
  deterministicColor,
  listAllTags,
  loadTagsForTrack,
  loadTagsForTracks,
  removeTagFromTrack,
  renameTag,
} from "./tags";

// Lightweight in-memory localStorage shim. The browser module reads
// `window.__TAURI_INTERNALS__` to decide whether it's "in browser";
// since that key isn't set on the global, isInBrowser() returns true
// in tests and tags.ts uses the localStorage paths exclusively.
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
  // Fresh storage + window per test so state never leaks between specs.
  const ls = new MemStorage();
  (globalThis as unknown as { localStorage: MemStorage }).localStorage = ls;
  (globalThis as unknown as { window: { localStorage: MemStorage } }).window = {
    localStorage: ls,
  };
});

describe("deterministicColor", () => {
  it("returns the same color for the same name", () => {
    expect(deterministicColor("wedding-banger")).toBe(
      deterministicColor("wedding-banger"),
    );
  });

  it("is case-insensitive (case shouldn't change the chip color)", () => {
    expect(deterministicColor("Banger")).toBe(deterministicColor("BANGER"));
    expect(deterministicColor("Banger")).toBe(deterministicColor("banger"));
  });

  it("returns an HSL color string", () => {
    expect(deterministicColor("club-ready")).toMatch(/^hsl\(\d+ 55% 45%\)$/);
  });

  it("different names usually map to different hues", () => {
    // Probabilistic: across 12 distinct names we expect at least 8 unique
    // hues. The actual hash collisions are deterministic but rare.
    const names = [
      "a",
      "b",
      "c",
      "d",
      "e",
      "wedding-banger",
      "club-ready",
      "transitions-well",
      "first-dance",
      "cocktail-hour",
      "peak-time",
      "warmup",
    ];
    const unique = new Set(names.map(deterministicColor));
    expect(unique.size).toBeGreaterThanOrEqual(8);
  });
});

describe("tag CRUD (browser mode)", () => {
  it("createTag persists and returns the tag", async () => {
    const t = await createTag("wedding-banger");
    expect(t.id).toBeGreaterThan(0);
    expect(t.name).toBe("wedding-banger");
    expect(t.color).toBeNull();

    const all = await listAllTags();
    expect(all).toHaveLength(1);
    expect(all[0].name).toBe("wedding-banger");
  });

  it("createTag dedupes case-insensitively on name", async () => {
    const a = await createTag("Wedding-Banger");
    const b = await createTag("wedding-banger");
    expect(b.id).toBe(a.id);
    const all = await listAllTags();
    expect(all).toHaveLength(1);
  });

  it("createTag rejects empty names", async () => {
    await expect(createTag("   ")).rejects.toThrow();
  });

  it("createTag stores explicit color when provided", async () => {
    const t = await createTag("club-ready", "#ff0080");
    expect(t.color).toBe("#ff0080");
  });

  it("listAllTags returns sorted by name", async () => {
    await createTag("zebra");
    await createTag("alpha");
    await createTag("mango");
    const all = await listAllTags();
    expect(all.map((t) => t.name)).toEqual(["alpha", "mango", "zebra"]);
  });

  it("addTagToTrack + loadTagsForTrack roundtrips", async () => {
    const t1 = await createTag("first-dance");
    const t2 = await createTag("club-ready");
    const path = "/Volumes/X/Music/track.mp3";

    await addTagToTrack(path, t1.id);
    await addTagToTrack(path, t2.id);

    const tags = await loadTagsForTrack(path);
    expect(tags.map((t) => t.name).sort()).toEqual([
      "club-ready",
      "first-dance",
    ]);
  });

  it("addTagToTrack is idempotent (no duplicate links)", async () => {
    const t = await createTag("warmup");
    const path = "/Volumes/X/Music/track.mp3";
    await addTagToTrack(path, t.id);
    await addTagToTrack(path, t.id);
    await addTagToTrack(path, t.id);
    const loaded = await loadTagsForTrack(path);
    expect(loaded).toHaveLength(1);
  });

  it("removeTagFromTrack removes only the specified link", async () => {
    const a = await createTag("a");
    const b = await createTag("b");
    const path = "/Volumes/X/Music/track.mp3";
    await addTagToTrack(path, a.id);
    await addTagToTrack(path, b.id);

    await removeTagFromTrack(path, a.id);
    const tags = await loadTagsForTrack(path);
    expect(tags.map((t) => t.name)).toEqual(["b"]);
  });

  it("deleteTag cascades through all tracks", async () => {
    const t = await createTag("doomed");
    const p1 = "/Volumes/X/a.mp3";
    const p2 = "/Volumes/X/b.mp3";
    await addTagToTrack(p1, t.id);
    await addTagToTrack(p2, t.id);

    await deleteTag(t.id);

    expect(await listAllTags()).toHaveLength(0);
    expect(await loadTagsForTrack(p1)).toEqual([]);
    expect(await loadTagsForTrack(p2)).toEqual([]);
  });

  it("renameTag updates the stored name", async () => {
    const t = await createTag("oldname");
    await renameTag(t.id, "newname");
    const all = await listAllTags();
    expect(all[0].name).toBe("newname");
  });

  it("renameTag rejects collisions", async () => {
    await createTag("alpha");
    const b = await createTag("bravo");
    await expect(renameTag(b.id, "alpha")).rejects.toThrow();
    // Original tags unchanged.
    const names = (await listAllTags()).map((t) => t.name);
    expect(names).toEqual(["alpha", "bravo"]);
  });
});

describe("loadTagsForTracks (bulk lookup)", () => {
  it("returns a map keyed by path", async () => {
    const a = await createTag("a");
    const b = await createTag("b");
    const p1 = "/Volumes/X/one.mp3";
    const p2 = "/Volumes/X/two.mp3";
    const p3 = "/Volumes/X/three.mp3"; // intentionally untagged

    await addTagToTrack(p1, a.id);
    await addTagToTrack(p1, b.id);
    await addTagToTrack(p2, b.id);

    const map = await loadTagsForTracks([p1, p2, p3]);
    expect(map.get(p1)?.map((t) => t.name).sort()).toEqual(["a", "b"]);
    expect(map.get(p2)?.map((t) => t.name)).toEqual(["b"]);
    // Untagged tracks are simply absent from the map (cheap signal for
    // callers iterating over rows: `tags.get(row.path) ?? []`).
    expect(map.has(p3)).toBe(false);
  });

  it("returns an empty map for an empty input", async () => {
    const map = await loadTagsForTracks([]);
    expect(map.size).toBe(0);
  });
});

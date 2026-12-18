import { beforeEach, describe, expect, it, vi } from "vitest";

// Same stub trick as tags.test.ts / events.test.ts — Tauri plugins
// error in Node. Browser-mode is the test code path; the imports just
// need to resolve.
vi.mock("@tauri-apps/plugin-sql", () => ({
  default: { load: vi.fn() },
}));
vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn(),
  join: vi.fn(),
}));

import type { Track } from "./db";
import type { SavedList } from "./saved-lists";
import { createEvent } from "./events";
import {
  computeCrateAnalytics,
  joinPlaysWithEvents,
  rollupDominantKeys,
  summarizeTracks,
} from "./crate-analytics";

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
});

// ─── Test fixtures ─────────────────────────────────────────────────────────

function mkTrack(p: Partial<Track> & { path: string }): Track {
  return {
    path: p.path,
    filename: p.filename ?? p.path.split("/").pop() ?? "",
    source_folder: p.source_folder ?? "Music",
    artist: p.artist ?? "Artist",
    title: p.title ?? "Title",
    album: p.album ?? "",
    year: p.year ?? null,
    genre: p.genre ?? "",
    bpm: p.bpm ?? null,
    key: p.key ?? "",
    energy: p.energy ?? null,
    duration: p.duration ?? null,
    bitrate: p.bitrate ?? null,
    sample_rate: p.sample_rate ?? null,
    file_size: p.file_size ?? null,
    comment: p.comment ?? "",
    variant_edit: p.variant_edit ?? 0,
    variant_remix: p.variant_remix ?? 0,
    variant_clean: p.variant_clean ?? 0,
    variant_dirty: p.variant_dirty ?? 0,
    variant_intro: p.variant_intro ?? 0,
    crate_count: p.crate_count ?? 0,
    cover_hash: p.cover_hash ?? null,
    cue_count: p.cue_count ?? null,
    loop_count: p.loop_count ?? null,
    serato_color: p.serato_color ?? null,
    norm_artist: p.norm_artist ?? null,
    norm_title: p.norm_title ?? null,
  };
}

function mkList(over: Partial<SavedList> & { id: string }): SavedList {
  return {
    name: "Test crate",
    kind: "matched",
    createdAt: 0,
    updatedAt: 0,
    selectedPaths: [],
    ...over,
  };
}

// ─── summarizeTracks ───────────────────────────────────────────────────────

describe("summarizeTracks", () => {
  it("computes avg bpm/energy, bpm_range, and runtime", () => {
    const tracks = [
      mkTrack({ path: "/a", bpm: 100, energy: 4, duration: 180 }),
      mkTrack({ path: "/b", bpm: 120, energy: 6, duration: 240 }),
      mkTrack({ path: "/c", bpm: 140, energy: null, duration: 300 }),
    ];
    const s = summarizeTracks(tracks);
    expect(s.avg_bpm).toBe(120);
    expect(s.avg_energy).toBe(5);
    expect(s.bpm_range).toEqual([100, 140]);
    expect(s.total_runtime_seconds).toBe(720);
  });

  it("returns nulls when no BPM/energy data exists", () => {
    const tracks = [mkTrack({ path: "/a" }), mkTrack({ path: "/b" })];
    const s = summarizeTracks(tracks);
    expect(s.avg_bpm).toBeNull();
    expect(s.avg_energy).toBeNull();
    expect(s.bpm_range).toBeNull();
    expect(s.total_runtime_seconds).toBe(0);
  });

  it("skips zero/negative BPM values (defensive guard)", () => {
    const tracks = [
      mkTrack({ path: "/a", bpm: 0 }),
      mkTrack({ path: "/b", bpm: 120 }),
    ];
    const s = summarizeTracks(tracks);
    expect(s.avg_bpm).toBe(120);
  });
});

// ─── rollupDominantKeys ────────────────────────────────────────────────────

describe("rollupDominantKeys", () => {
  it("returns the top N keys by count, ties broken alphabetically", () => {
    const tracks = [
      mkTrack({ path: "/1", key: "8A" }),
      mkTrack({ path: "/2", key: "8A" }),
      mkTrack({ path: "/3", key: "11B" }),
      mkTrack({ path: "/4", key: "11B" }),
      mkTrack({ path: "/5", key: "5A" }),
      mkTrack({ path: "/6", key: "12A" }),
    ];
    const top = rollupDominantKeys(tracks, 3);
    expect(top).toEqual([
      // 8A and 11B both have 2 — alphabetical tie-break puts 11B first
      // (string compare: "1" < "8").
      { key: "11B", count: 2 },
      { key: "8A", count: 2 },
      // 12A and 5A are tied at 1; "12A" < "5A" lexicographically.
      { key: "12A", count: 1 },
    ]);
  });

  it("ignores empty/blank keys", () => {
    const tracks = [
      mkTrack({ path: "/1", key: "" }),
      mkTrack({ path: "/2", key: "   " }),
      mkTrack({ path: "/3", key: "8A" }),
    ];
    expect(rollupDominantKeys(tracks)).toEqual([{ key: "8A", count: 1 }]);
  });
});

// ─── joinPlaysWithEvents ───────────────────────────────────────────────────

describe("joinPlaysWithEvents", () => {
  const events = [
    {
      id: 1,
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding" as const,
      venue: "Cedar Hall",
      notes: null,
      created_at: 0,
    },
    {
      id: 2,
      date: "2026-05-09",
      name: "Spring Fling",
      type: "club" as const,
      venue: "The Crocodile",
      notes: null,
      created_at: 0,
    },
    {
      id: 3,
      date: "2026-05-16",
      name: "Corporate gig",
      type: "corporate" as const,
      venue: "Cedar Hall",
      notes: null,
      created_at: 0,
    },
  ];

  it("builds a histogram by event type", () => {
    const plays = [
      { matched_path: "/a", gig_date: "2026-05-02" },
      { matched_path: "/a", gig_date: "2026-05-02" },
      { matched_path: "/b", gig_date: "2026-05-09" },
      { matched_path: "/c", gig_date: "2026-05-16" },
      { matched_path: "/d", gig_date: "2099-01-01" }, // no event match
      { matched_path: "/e", gig_date: null }, // no date
    ];
    const out = joinPlaysWithEvents(plays, events);
    expect(out.event_type_histogram).toEqual({
      wedding: 2,
      club: 1,
      corporate: 1,
    });
  });

  it("returns top venues by play count, ties broken alphabetically", () => {
    const plays = [
      { matched_path: "/a", gig_date: "2026-05-02" }, // Cedar Hall
      { matched_path: "/a", gig_date: "2026-05-16" }, // Cedar Hall
      { matched_path: "/b", gig_date: "2026-05-09" }, // The Crocodile
    ];
    const out = joinPlaysWithEvents(plays, events);
    expect(out.top_play_venues).toEqual([
      { venue: "Cedar Hall", count: 2 },
      { venue: "The Crocodile", count: 1 },
    ]);
  });

  it("drops plays whose event has no venue", () => {
    const venuelessEvents = [
      {
        id: 1,
        date: "2026-05-02",
        name: null,
        type: "other" as const,
        venue: null,
        notes: null,
        created_at: 0,
      },
    ];
    const plays = [{ matched_path: "/a", gig_date: "2026-05-02" }];
    const out = joinPlaysWithEvents(plays, venuelessEvents);
    expect(out.event_type_histogram).toEqual({ other: 1 });
    expect(out.top_play_venues).toEqual([]);
  });

  it("returns empty structures when nothing joins", () => {
    const out = joinPlaysWithEvents([], events);
    expect(out.event_type_histogram).toEqual({});
    expect(out.top_play_venues).toEqual([]);
  });
});

// ─── computeCrateAnalytics (browser mode integration) ──────────────────────

describe("computeCrateAnalytics (browser mode)", () => {
  it("rolls up an end-to-end summary using just the in-memory library", async () => {
    const library = [
      mkTrack({ path: "/a", bpm: 100, energy: 4, duration: 200, key: "8A" }),
      mkTrack({ path: "/b", bpm: 120, energy: 6, duration: 240, key: "8A" }),
      mkTrack({ path: "/c", bpm: 140, energy: 8, duration: 180, key: "11B" }),
      // Track in the library but not in the crate — must be ignored.
      mkTrack({ path: "/z", bpm: 999, energy: 10 }),
    ];

    // Seed an event so the join has data to chew on (although in
    // browser mode plays is always empty, so the histogram stays empty).
    await createEvent({
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding",
      venue: "Cedar Hall",
      notes: null,
    });

    const list = mkList({
      id: "abc",
      name: "First-dance pool",
      selectedPaths: ["/a", "/b", "/c", "/missing-from-library"],
    });

    const out = await computeCrateAnalytics(list, library);
    expect(out.crate_id).toBe("abc");
    expect(out.crate_name).toBe("First-dance pool");
    expect(out.track_count).toBe(3); // /missing-from-library dropped
    expect(out.avg_bpm).toBe(120);
    expect(out.avg_energy).toBe(6);
    expect(out.bpm_range).toEqual([100, 140]);
    expect(out.total_runtime_seconds).toBe(620);
    expect(out.dominant_keys).toEqual([
      { key: "8A", count: 2 },
      { key: "11B", count: 1 },
    ]);
    // Browser mode has no plays table — both play-derived sections are
    // empty regardless of the events we seeded.
    expect(out.total_plays).toBe(0);
    expect(out.event_type_histogram).toEqual({});
    expect(out.top_play_venues).toEqual([]);
  });

  it("returns sensible defaults for a crate with zero selected paths", async () => {
    const list = mkList({ id: "empty", name: "Empty crate" });
    const out = await computeCrateAnalytics(list, []);
    expect(out.track_count).toBe(0);
    expect(out.avg_bpm).toBeNull();
    expect(out.avg_energy).toBeNull();
    expect(out.bpm_range).toBeNull();
    expect(out.dominant_keys).toEqual([]);
    expect(out.total_runtime_seconds).toBe(0);
    expect(out.total_plays).toBe(0);
  });
});

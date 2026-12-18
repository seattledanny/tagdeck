import { describe, expect, it } from "vitest";
import {
  findDuplicates,
  normForComparison,
  rankGroup,
  type DupeMode,
} from "./duplicates";
import type { Track } from "./db";

// Tiny factory — fills every required Track field with sane defaults so
// individual tests can override just the columns they care about.
function track(overrides: Partial<Track> & { path: string }): Track {
  return {
    path: overrides.path,
    filename: overrides.filename ?? overrides.path.split("/").pop() ?? "",
    source_folder: overrides.source_folder ?? "",
    artist: overrides.artist ?? "",
    title: overrides.title ?? "",
    album: overrides.album ?? "",
    year: overrides.year ?? null,
    genre: overrides.genre ?? "",
    bpm: overrides.bpm ?? null,
    key: overrides.key ?? "",
    energy: overrides.energy ?? null,
    duration: overrides.duration ?? null,
    bitrate: overrides.bitrate ?? null,
    sample_rate: overrides.sample_rate ?? null,
    file_size: overrides.file_size ?? null,
    comment: overrides.comment ?? "",
    variant_edit: overrides.variant_edit ?? 0,
    variant_remix: overrides.variant_remix ?? 0,
    variant_clean: overrides.variant_clean ?? 0,
    variant_dirty: overrides.variant_dirty ?? 0,
    variant_intro: overrides.variant_intro ?? 0,
    crate_count: overrides.crate_count ?? 0,
    cover_hash: overrides.cover_hash ?? null,
    cue_count: overrides.cue_count ?? null,
    loop_count: overrides.loop_count ?? null,
    serato_color: overrides.serato_color ?? null,
    norm_artist: overrides.norm_artist ?? null,
    norm_title: overrides.norm_title ?? null,
  };
}

describe("normForComparison", () => {
  it("strips NFKD diacritics + lowercases", () => {
    expect(normForComparison("Beyoncé")).toBe("beyonce");
    expect(normForComparison("Sébastien")).toBe("sebastien");
    // Different inputs collapse to the same equality key — exactly
    // what the title_artist mode depends on.
    expect(normForComparison("Beyoncé")).toBe(normForComparison("Beyonce"));
  });

  it("keeps only [a-z0-9 ] and collapses whitespace", () => {
    expect(normForComparison("Hello,,,  World!!!")).toBe("hello world");
    expect(normForComparison("D.J. Snake")).toBe("d j snake");
  });

  it("returns empty string for null/empty input", () => {
    expect(normForComparison(null)).toBe("");
    expect(normForComparison(undefined)).toBe("");
    expect(normForComparison("")).toBe("");
    expect(normForComparison("   ")).toBe("");
  });

  it("is intentionally less aggressive than normalizeText — keeps parens content", () => {
    // We want "Track (Remix)" and "Track" to be different keys here —
    // that's a remix vs original distinction we DO care about under
    // exact-equality dedup. normalizeText would collapse them.
    expect(normForComparison("Track (Remix)")).toBe("track remix");
    expect(normForComparison("Track")).toBe("track");
    expect(normForComparison("Track (Remix)")).not.toBe(
      normForComparison("Track"),
    );
  });
});

describe("rankGroup", () => {
  it("puts highest bitrate first", () => {
    const a = track({ path: "/a.mp3", bitrate: 128 });
    const b = track({ path: "/b.mp3", bitrate: 320 });
    const c = track({ path: "/c.mp3", bitrate: 256 });
    const ranked = rankGroup([a, b, c]);
    expect(ranked.map((t) => t.path)).toEqual(["/b.mp3", "/c.mp3", "/a.mp3"]);
  });

  it("breaks bitrate ties by file_size (larger wins)", () => {
    const a = track({ path: "/a.mp3", bitrate: 320, file_size: 5_000_000 });
    const b = track({ path: "/b.mp3", bitrate: 320, file_size: 8_000_000 });
    const ranked = rankGroup([a, b]);
    expect(ranked[0].path).toBe("/b.mp3");
  });

  it("is non-destructive — does not mutate input", () => {
    const a = track({ path: "/a.mp3", bitrate: 128 });
    const b = track({ path: "/b.mp3", bitrate: 320 });
    const input = [a, b];
    rankGroup(input);
    expect(input[0].path).toBe("/a.mp3");
    expect(input[1].path).toBe("/b.mp3");
  });

  it("uses path lexical order as a final deterministic tiebreak", () => {
    const a = track({ path: "/z.mp3", bitrate: 320, file_size: 1 });
    const b = track({ path: "/a.mp3", bitrate: 320, file_size: 1 });
    const ranked = rankGroup([a, b]);
    expect(ranked[0].path).toBe("/a.mp3");
  });
});

describe("findDuplicates — empty + no-dupe cases", () => {
  it("returns [] for an empty library", () => {
    const modes: DupeMode[] = ["exact_filename", "title_artist", "duration_bpm"];
    for (const m of modes) {
      expect(findDuplicates([], m)).toEqual([]);
    }
  });

  it("returns [] when nothing collides", () => {
    const lib = [
      track({ path: "/a/Song1.mp3", artist: "A", title: "One" }),
      track({ path: "/b/Song2.mp3", artist: "B", title: "Two" }),
    ];
    expect(findDuplicates(lib, "exact_filename")).toEqual([]);
    expect(findDuplicates(lib, "title_artist")).toEqual([]);
  });
});

describe("findDuplicates — exact_filename", () => {
  it("groups same basename across different folders, case-insensitive", () => {
    const lib = [
      track({ path: "/Volumes/A/Music/Song.mp3", filename: "Song.mp3" }),
      track({ path: "/Volumes/B/Backup/SONG.mp3", filename: "SONG.mp3" }),
      track({ path: "/Volumes/C/Unrelated.mp3", filename: "Unrelated.mp3" }),
    ];
    const groups = findDuplicates(lib, "exact_filename");
    expect(groups).toHaveLength(1);
    expect(groups[0].tracks).toHaveLength(2);
    expect(groups[0].mode).toBe("exact_filename");
  });
});

describe("findDuplicates — title_artist", () => {
  it("treats Beyoncé/Beyonce + smart-quote variants as the same key", () => {
    const lib = [
      track({
        path: "/a/halo1.mp3",
        artist: "Beyoncé",
        title: "Halo",
        bitrate: 320,
      }),
      track({
        path: "/b/halo2.mp3",
        artist: "Beyonce",
        title: "Halo",
        bitrate: 192,
      }),
      track({
        path: "/c/halo3.mp3",
        artist: "BEYONCÉ",
        title: "Halo!!!",
        bitrate: 256,
      }),
      track({
        path: "/d/other.mp3",
        artist: "Drake",
        title: "One Dance",
      }),
    ];
    const groups = findDuplicates(lib, "title_artist");
    expect(groups).toHaveLength(1);
    expect(groups[0].tracks).toHaveLength(3);
    // Keeper = highest bitrate = the first variant.
    expect(groups[0].tracks[0].path).toBe("/a/halo1.mp3");
    // Diff arrays mirror the ranked order.
    expect(groups[0].diff.bitrates).toEqual([320, 256, 192]);
  });

  it("excludes tracks missing artist or title from grouping", () => {
    const lib = [
      track({ path: "/a.mp3", artist: "", title: "Halo" }),
      track({ path: "/b.mp3", artist: "Beyonce", title: "" }),
      track({ path: "/c.mp3", artist: "Beyonce", title: "Halo" }),
    ];
    // Only one real candidate left — no group can form.
    expect(findDuplicates(lib, "title_artist")).toEqual([]);
  });
});

describe("findDuplicates — duration_bpm", () => {
  it("collides on rounded duration + integer BPM", () => {
    const lib = [
      track({ path: "/a.mp3", duration: 210.2, bpm: 128.4, bitrate: 320 }),
      track({ path: "/b.mp3", duration: 209.8, bpm: 128.0, bitrate: 192 }),
      // Different BPM — should NOT collide.
      track({ path: "/c.mp3", duration: 210.0, bpm: 130, bitrate: 256 }),
    ];
    const groups = findDuplicates(lib, "duration_bpm");
    expect(groups).toHaveLength(1);
    expect(groups[0].tracks.map((t) => t.path).sort()).toEqual([
      "/a.mp3",
      "/b.mp3",
    ]);
  });

  it("skips tracks with null/zero BPM or duration", () => {
    const lib = [
      track({ path: "/a.mp3", duration: 210, bpm: null }),
      track({ path: "/b.mp3", duration: 210, bpm: 128 }),
      track({ path: "/c.mp3", duration: null, bpm: 128 }),
      track({ path: "/d.mp3", duration: 0, bpm: 128 }),
    ];
    // No two tracks both pass the (duration, bpm) filter on matching
    // values — so no group.
    expect(findDuplicates(lib, "duration_bpm")).toEqual([]);
  });
});

describe("findDuplicates — group ordering", () => {
  it("sorts largest groups first", () => {
    const lib = [
      // Group A — 3 tracks.
      track({ path: "/a1.mp3", filename: "shared.mp3" }),
      track({ path: "/a2.mp3", filename: "shared.mp3" }),
      track({ path: "/a3.mp3", filename: "shared.mp3" }),
      // Group B — 2 tracks.
      track({ path: "/b1.mp3", filename: "other.mp3" }),
      track({ path: "/b2.mp3", filename: "other.mp3" }),
    ];
    const groups = findDuplicates(lib, "exact_filename");
    expect(groups).toHaveLength(2);
    expect(groups[0].tracks).toHaveLength(3);
    expect(groups[1].tracks).toHaveLength(2);
  });
});

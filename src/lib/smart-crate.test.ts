import { describe, expect, it } from "vitest";
import {
  defaultOpForField,
  describeRule,
  describeRuleSet,
  evaluateRuleSet,
  isValidOp,
  type Rule,
  type RuleSet,
} from "./smart-crate";
import type { Track } from "./db";

function track(t: Partial<Track>): Track {
  return {
    path: t.path ?? "/Volumes/X/Music/Untitled.mp3",
    filename: t.filename ?? "Untitled.mp3",
    source_folder: t.source_folder ?? "Music Library",
    artist: t.artist ?? "",
    title: t.title ?? "",
    album: t.album ?? "",
    year: t.year ?? null,
    genre: t.genre ?? "",
    bpm: t.bpm ?? null,
    key: t.key ?? "",
    energy: t.energy ?? null,
    duration: t.duration ?? null,
    bitrate: t.bitrate ?? null,
    sample_rate: t.sample_rate ?? null,
    file_size: t.file_size ?? null,
    comment: t.comment ?? "",
    variant_edit: t.variant_edit ?? 0,
    variant_remix: t.variant_remix ?? 0,
    variant_clean: t.variant_clean ?? 0,
    variant_dirty: t.variant_dirty ?? 0,
    variant_intro: t.variant_intro ?? 0,
    crate_count: t.crate_count ?? 0,
    cover_hash: t.cover_hash ?? null,
    cue_count: t.cue_count ?? null,
    loop_count: t.loop_count ?? null,
    serato_color: t.serato_color ?? null,
    norm_artist: t.norm_artist ?? null,
    norm_title: t.norm_title ?? null,
  };
}

const lib: Track[] = [
  track({
    artist: "Drake",
    title: "One Dance",
    album: "Views",
    genre: "Hip-Hop",
    year: 2016,
    bpm: 104,
    key: "1B",
    energy: 6,
    duration: 173,
    crate_count: 3,
    variant_edit: 1,
    comment: "Wedding favorite",
  }),
  track({
    artist: "Calvin Harris",
    title: "One Kiss",
    album: "",
    genre: "House",
    year: 2018,
    bpm: 124,
    key: "8A",
    energy: 8,
    duration: 214,
    crate_count: 5,
    variant_remix: 1,
  }),
  track({
    artist: "Beyoncé",
    title: "Crazy in Love",
    album: "Dangerously in Love",
    genre: "R&B",
    year: 2003,
    bpm: 99,
    key: "7B",
    energy: 7,
    duration: 235,
    crate_count: 0,
  }),
  track({
    artist: "Skrillex",
    title: "Bangarang",
    genre: "Dubstep",
    year: 2011,
    bpm: 110,
    key: "8A",
    energy: 9,
    duration: 215,
    crate_count: 1,
    variant_clean: 1,
  }),
  track({
    // Missing-data track — null bpm, empty genre.
    artist: "Unknown",
    title: "Mystery Cut",
    bpm: null,
    energy: null,
    year: null,
    genre: "",
  }),
];

describe("evaluateRuleSet — empty / pass-through", () => {
  it("returns all tracks when ruleset has no rules", () => {
    const rs: RuleSet = { combine: "AND", rules: [] };
    expect(evaluateRuleSet(lib, rs)).toHaveLength(lib.length);
  });
});

describe("evaluateRuleSet — string ops", () => {
  it("eq/neq on strings is case-insensitive", () => {
    const out = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "artist", op: "eq", value: "drake" }],
    });
    expect(out.map((t) => t.title)).toEqual(["One Dance"]);

    const neq = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "artist", op: "neq", value: "Drake" }],
    });
    expect(neq.find((t) => t.artist === "Drake")).toBeUndefined();
    expect(neq).toHaveLength(lib.length - 1);
  });

  it("contains matches anywhere, starts_with only at front", () => {
    const c = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "title", op: "contains", value: "one" }],
    });
    expect(c.map((t) => t.title).sort()).toEqual(["One Dance", "One Kiss"]);

    const sw = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "title", op: "starts_with", value: "crazy" }],
    });
    expect(sw.map((t) => t.title)).toEqual(["Crazy in Love"]);
  });
});

describe("evaluateRuleSet — numeric ops", () => {
  it("gt/gte/lt/lte filter numeric fields", () => {
    const gt = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "bpm", op: "gt", value: 110 }],
    });
    expect(gt.map((t) => t.title)).toEqual(["One Kiss"]);

    const gte = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "bpm", op: "gte", value: 110 }],
    });
    expect(gte.map((t) => t.title).sort()).toEqual(["Bangarang", "One Kiss"]);

    const lt = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "energy", op: "lt", value: 7 }],
    });
    expect(lt.map((t) => t.title)).toEqual(["One Dance"]);

    const lte = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "year", op: "lte", value: 2011 }],
    });
    expect(lte.map((t) => t.title).sort()).toEqual(["Bangarang", "Crazy in Love"]);
  });

  it("between is inclusive and tolerant of reversed bounds", () => {
    const inside = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "bpm", op: "between", value: 118, value2: 124 }],
    });
    expect(inside.map((t) => t.title)).toEqual(["One Kiss"]);

    const reversed = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "bpm", op: "between", value: 124, value2: 118 }],
    });
    expect(reversed.map((t) => t.title)).toEqual(["One Kiss"]);
  });

  it("null numeric values never match a numeric comparison", () => {
    const out = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "bpm", op: "gt", value: 0 }],
    });
    expect(out.find((t) => t.artist === "Unknown")).toBeUndefined();
  });
});

describe("evaluateRuleSet — is_set / is_empty", () => {
  it("is_set excludes nulls (numeric) and empty strings (string)", () => {
    const bpmSet = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "bpm", op: "is_set" }] as Rule[] as Rule[],
    });
    expect(bpmSet.find((t) => t.artist === "Unknown")).toBeUndefined();
    expect(bpmSet.length).toBe(lib.length - 1);

    const albumSet = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "album", op: "is_set" }] as Rule[],
    });
    // Calvin Harris has album="" → excluded. Skrillex has album="" too.
    // Unknown has album="" too. So only Drake + Beyoncé.
    expect(albumSet.map((t) => t.title).sort()).toEqual([
      "Crazy in Love",
      "One Dance",
    ]);
  });

  it("is_empty catches nulls, zeros for numerics, blanks for strings", () => {
    const noBpm = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "bpm", op: "is_empty" }] as Rule[],
    });
    expect(noBpm.map((t) => t.title)).toEqual(["Mystery Cut"]);

    const noCrate = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "crate_count", op: "is_empty" }] as Rule[],
    });
    // crate_count of 0 counts as empty for numerics.
    expect(noCrate.map((t) => t.title).sort()).toEqual([
      "Crazy in Love",
      "Mystery Cut",
    ]);

    const noGenre = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "genre", op: "is_empty" }] as Rule[],
    });
    expect(noGenre.map((t) => t.title)).toEqual(["Mystery Cut"]);
  });
});

describe("evaluateRuleSet — variant flags as numeric fields", () => {
  it("variant_edit = 1 filters down to edit tracks", () => {
    const edits = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "variant_edit", op: "eq", value: 1 }],
    });
    expect(edits.map((t) => t.title)).toEqual(["One Dance"]);
  });
});

describe("evaluateRuleSet — AND vs OR combination", () => {
  it("AND requires every rule to match", () => {
    const out = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [
        { field: "bpm", op: "between", value: 100, value2: 130 },
        { field: "key", op: "eq", value: "8A" },
        { field: "energy", op: "gte", value: 7 },
      ],
    });
    expect(out.map((t) => t.title).sort()).toEqual(["Bangarang", "One Kiss"]);
  });

  it("OR requires any rule to match", () => {
    const out = evaluateRuleSet(lib, {
      combine: "OR",
      rules: [
        { field: "genre", op: "eq", value: "House" },
        { field: "artist", op: "contains", value: "drake" },
      ],
    });
    expect(out.map((t) => t.title).sort()).toEqual(["One Dance", "One Kiss"]);
  });
});

describe("evaluateRuleSet — defensive behavior", () => {
  it("returns false (not throw) when numeric op is applied to string field", () => {
    // Nonsense rule shape — engine must not throw.
    const out = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "artist", op: "gt", value: 5 }],
    });
    expect(out).toHaveLength(0);
  });

  it("returns false when string op is applied to numeric field", () => {
    const out = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "bpm", op: "contains", value: "12" }],
    });
    expect(out).toHaveLength(0);
  });

  it("contains with empty needle never matches", () => {
    const out = evaluateRuleSet(lib, {
      combine: "AND",
      rules: [{ field: "title", op: "contains", value: "" }],
    });
    expect(out).toHaveLength(0);
  });
});

describe("isValidOp / defaultOpForField", () => {
  it("string fields reject numeric ops", () => {
    expect(isValidOp("artist", "contains")).toBe(true);
    expect(isValidOp("artist", "gt")).toBe(false);
    expect(isValidOp("artist", "between")).toBe(false);
  });

  it("numeric fields reject string ops", () => {
    expect(isValidOp("bpm", "gte")).toBe(true);
    expect(isValidOp("bpm", "between")).toBe(true);
    expect(isValidOp("bpm", "contains")).toBe(false);
    expect(isValidOp("bpm", "starts_with")).toBe(false);
  });

  it("is_set / is_empty are valid for every field", () => {
    expect(isValidOp("artist", "is_set")).toBe(true);
    expect(isValidOp("artist", "is_empty")).toBe(true);
    expect(isValidOp("bpm", "is_set")).toBe(true);
    expect(isValidOp("bpm", "is_empty")).toBe(true);
  });

  it("defaultOpForField picks gte for numeric, contains for string", () => {
    expect(defaultOpForField("bpm")).toBe("gte");
    expect(defaultOpForField("artist")).toBe("contains");
  });
});

describe("describeRule / describeRuleSet", () => {
  it("formats a between rule with both bounds", () => {
    expect(
      describeRule({ field: "bpm", op: "between", value: 118, value2: 124 }),
    ).toBe("BPM between 118–124");
  });

  it("formats an is_set rule without a value", () => {
    expect(describeRule({ field: "genre", op: "is_set", value: "" })).toBe(
      "Genre is set",
    );
  });

  it("describeRuleSet joins on AND/OR and handles empty", () => {
    expect(
      describeRuleSet({
        combine: "AND",
        rules: [
          { field: "bpm", op: "gte", value: 120 },
          { field: "key", op: "eq", value: "8A" },
        ],
      }),
    ).toBe('BPM ≥ 120 AND Key = 8A');

    expect(describeRuleSet({ combine: "OR", rules: [] })).toBe("All tracks");
  });
});

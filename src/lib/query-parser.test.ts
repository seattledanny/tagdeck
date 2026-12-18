import { describe, expect, it } from "vitest";
import {
  describeQuery,
  parseQuery,
  scoreTrack,
  trackMatchesQuery,
} from "./query-parser";
import type { Track } from "./db";

function track(t: Partial<Track>): Track {
  return {
    path: "/x/foo.mp3",
    filename: "foo.mp3",
    source_folder: "Music",
    artist: t.artist ?? "",
    title: t.title ?? "",
    album: t.album ?? "",
    year: t.year ?? null,
    genre: t.genre ?? "",
    bpm: t.bpm ?? null,
    key: t.key ?? "",
    energy: t.energy ?? null,
    duration: null,
    bitrate: null,
    sample_rate: null,
    file_size: null,
    comment: t.comment ?? "",
    variant_edit: 0,
    variant_remix: 0,
    variant_clean: 0,
    variant_dirty: 0,
    variant_intro: 0,
    crate_count: 0,
    cover_hash: null,
    cue_count: null,
    loop_count: null,
    serato_color: null,
    norm_artist: null,
    norm_title: null,
  };
}

describe("parseQuery — splits free text from constraints", () => {
  it("treats unprefixed tokens as free text", () => {
    const q = parseQuery("drake one dance");
    expect(q.freeText).toBe("drake one dance");
    expect(q.constraints).toEqual([]);
  });

  it("respects quoted phrases", () => {
    const q = parseQuery('"one dance" artist:drake');
    expect(q.freeText).toBe("one dance");
    expect(q.constraints.length).toBe(1);
    expect(q.constraints[0]).toEqual({
      kind: "string",
      field: "artist",
      value: "drake",
    });
  });

  it("parses numeric eq / range / operators", () => {
    expect(parseQuery("bpm:120").constraints[0]).toEqual({
      kind: "numeric",
      field: "bpm",
      op: "eq",
      a: 120,
    });
    expect(parseQuery("bpm:120-130").constraints[0]).toEqual({
      kind: "numeric",
      field: "bpm",
      op: "range",
      a: 120,
      b: 130,
    });
    expect(parseQuery("bpm:>=124").constraints[0]).toEqual({
      kind: "numeric",
      field: "bpm",
      op: "gte",
      a: 124,
    });
    expect(parseQuery("bpm:<100").constraints[0]).toEqual({
      kind: "numeric",
      field: "bpm",
      op: "lt",
      a: 100,
    });
  });

  it("falls back to free text on unparseable values", () => {
    const q = parseQuery("bpm:notanumber");
    expect(q.constraints).toEqual([]);
    expect(q.freeText).toBe("bpm:notanumber");
  });

  it("falls back on unknown field names", () => {
    const q = parseQuery("foo:bar drake");
    expect(q.constraints).toEqual([]);
    expect(q.freeText).toBe("foo:bar drake");
  });

  it("ranges accept flipped bounds", () => {
    const q = parseQuery("bpm:130-120");
    expect(q.constraints[0]).toMatchObject({ op: "range", a: 120, b: 130 });
  });
});

describe("trackMatchesQuery", () => {
  it("free text matches across artist / title / album / comment", () => {
    const t = track({ artist: "Drake", title: "One Dance" });
    expect(trackMatchesQuery(t, parseQuery("drake"))).toBe(true);
    expect(trackMatchesQuery(t, parseQuery("one dance"))).toBe(true);
    expect(trackMatchesQuery(t, parseQuery("beyonce"))).toBe(false);
  });

  it("string constraints AND with free text", () => {
    const t = track({ artist: "Drake", title: "One Dance", genre: "Hip Hop" });
    expect(trackMatchesQuery(t, parseQuery("artist:drake genre:hip"))).toBe(true);
    expect(trackMatchesQuery(t, parseQuery("artist:drake genre:rock"))).toBe(false);
  });

  it("numeric constraints", () => {
    const t = track({ artist: "Drake", bpm: 104, year: 2016, energy: 6 });
    expect(trackMatchesQuery(t, parseQuery("bpm:104"))).toBe(true);
    expect(trackMatchesQuery(t, parseQuery("bpm:100-110"))).toBe(true);
    expect(trackMatchesQuery(t, parseQuery("bpm:>105"))).toBe(false);
    expect(trackMatchesQuery(t, parseQuery("year:2010-2020"))).toBe(true);
    expect(trackMatchesQuery(t, parseQuery("energy:>=5"))).toBe(true);
    expect(trackMatchesQuery(t, parseQuery("energy:>=9"))).toBe(false);
  });

  it("missing numeric field => never matches", () => {
    const t = track({ artist: "Drake", bpm: null });
    expect(trackMatchesQuery(t, parseQuery("bpm:120"))).toBe(false);
  });
});

describe("scoreTrack — stop-word filtering", () => {
  it("'in the club 50 cent' does NOT match Fishing in the Dark", () => {
    // Regression: "in" + "the" are both whole words in this title, so
    // without stop-word filtering the track lights up just from the
    // English particles. Real signal here is "club" / "50" / "cent",
    // none of which match — track should be filtered out.
    const t = track({
      artist: "Nitty Gritty Dirt Band",
      title: "Fishing in the Dark",
    });
    expect(scoreTrack(t, parseQuery("in the club 50 cent"))).toBe(0);
  });

  it("'in the club 50 cent' DOES match In Da Club by 50 Cent", () => {
    const t = track({ artist: "50 Cent", title: "In Da Club" });
    expect(scoreTrack(t, parseQuery("in the club 50 cent"))).toBeGreaterThan(0);
  });

  it("pure-stop-word query still surfaces matches (no zero-token blanking)", () => {
    // User typed only "the" — should still return something rather
    // than blanking the whole table.
    const t = track({ artist: "The Beatles", title: "Let It Be" });
    expect(scoreTrack(t, parseQuery("the"))).toBeGreaterThan(0);
  });

  it("'the beatles' still matches a Beatles track via phrase / artist hit", () => {
    const t = track({ artist: "The Beatles", title: "Hey Jude" });
    expect(scoreTrack(t, parseQuery("the beatles"))).toBeGreaterThan(0);
  });
});

describe("scoreTrack — short-token word-boundary matching", () => {
  it("'in da club' matches 50 Cent — In Da Club", () => {
    const t = track({ artist: "50 Cent", title: "In Da Club" });
    expect(scoreTrack(t, parseQuery("in da club"))).toBeGreaterThan(0);
  });

  it("'in da club' does NOT match Earth, Wind and Fire — September", () => {
    // Regression: "in" is a substring of "wind" but not its own word, so
    // the search must not surface this track. Same for "da" as a stray
    // 2-letter slice anywhere.
    const t = track({ artist: "Earth, Wind and Fire", title: "September" });
    expect(scoreTrack(t, parseQuery("in da club"))).toBe(0);
  });

  it("short tokens still match when they ARE a whole word", () => {
    const t = track({ artist: "Drake", title: "In My Feelings" });
    expect(scoreTrack(t, parseQuery("in feelings"))).toBeGreaterThan(0);
  });

  it("longer tokens (≥4 chars) keep substring matching for stems", () => {
    // "club" should still match a track titled "Clubbing All Night" —
    // word-boundary requirement is only for short particles.
    const t = track({ artist: "Anyone", title: "Clubbing All Night" });
    expect(scoreTrack(t, parseQuery("club"))).toBeGreaterThan(0);
  });
});

describe("describeQuery — preview text", () => {
  it("empty query reports (empty)", () => {
    expect(describeQuery(parseQuery(""))).toBe("(empty)");
  });

  it("renders a mix of free text + constraints", () => {
    const q = parseQuery('drake "one dance" bpm:100-110 key:8A');
    expect(describeQuery(q)).toContain("drake one dance");
    expect(describeQuery(q)).toContain("bpm 100–110");
    expect(describeQuery(q)).toContain("key~8a");
  });
});

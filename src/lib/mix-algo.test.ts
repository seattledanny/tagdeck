import { describe, expect, it } from "vitest";
import { camelotDistance, sortTracks, type MixTrack } from "./mix-algo";

describe("camelotDistance", () => {
  it("returns 0 for identical keys", () => {
    expect(camelotDistance("8A", "8A")).toBe(0);
  });

  it("returns 1 for adjacent ring keys (8A → 9A)", () => {
    expect(camelotDistance("8A", "9A")).toBe(1);
  });

  it("returns 1 for relative major/minor swap (8A → 8B)", () => {
    expect(camelotDistance("8A", "8B")).toBe(1);
  });

  it("wraps the ring (1A → 12A is 1 step, not 11)", () => {
    expect(camelotDistance("1A", "12A")).toBe(1);
  });

  it("returns the neutral fallback (3) when a key is unparseable", () => {
    expect(camelotDistance("garbage", "8A")).toBe(3);
    expect(camelotDistance(null, "8A")).toBe(3);
  });

  it("caps distance at 6", () => {
    // Opposite ring + letter swap
    expect(camelotDistance("1A", "7B")).toBeLessThanOrEqual(6);
  });

  it("case-insensitive (lowercase letter)", () => {
    expect(camelotDistance("8a", "8A")).toBe(0);
  });
});

describe("sortTracks", () => {
  const tracks: MixTrack[] = [
    { bpm: 120, key: "8A", energy: 5 },
    { bpm: 122, key: "9A", energy: 6 },
    { bpm: 100, key: "1A", energy: 3 },
    { bpm: 128, key: "10A", energy: 8 },
  ];

  it("harmonic sort returns a valid permutation of input indices", () => {
    const result = sortTracks(tracks, "harmonic", "smooth");
    expect(result.order.length).toBe(tracks.length);
    expect(new Set(result.order).size).toBe(tracks.length);
    for (const i of result.order) {
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(tracks.length);
    }
  });

  it("BPM ramp sorts ascending by BPM", () => {
    const result = sortTracks(tracks, "bpm_ramp", "smooth");
    const bpms = result.order.map((i) => tracks[i].bpm as number);
    for (let i = 1; i < bpms.length; i++) {
      expect(bpms[i]).toBeGreaterThanOrEqual(bpms[i - 1]);
    }
  });

  it("locks: locked positions keep their original track", () => {
    // Lock position 2 — whatever track was at order[2] must stay at result[2]
    const result = sortTracks(tracks, "harmonic", "smooth", [2]);
    expect(result.order[2]).toBe(2);
  });

  it("returns transition stats with sane bounds", () => {
    const result = sortTracks(tracks, "harmonic", "smooth");
    expect(result.stats.avg_key_distance).toBeGreaterThanOrEqual(0);
    expect(result.stats.avg_key_distance).toBeLessThanOrEqual(6);
    expect(result.stats.max_bpm_jump).toBeGreaterThanOrEqual(0);
    expect(result.stats.smooth_transitions).toBeGreaterThanOrEqual(0);
    expect(result.stats.rough_transitions).toBeGreaterThanOrEqual(0);
  });

  it("handles empty input", () => {
    const result = sortTracks([], "harmonic", "smooth");
    expect(result.order).toEqual([]);
  });

  it("handles single-track input", () => {
    const result = sortTracks([{ bpm: 120, key: "8A" }], "harmonic", "smooth");
    expect(result.order).toEqual([0]);
  });
});

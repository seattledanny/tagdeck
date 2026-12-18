import { describe, expect, it } from "vitest";
import { emptyReputation, type TrackReputation } from "./reputation";

describe("emptyReputation", () => {
  it("returns the path with zeroed stats", () => {
    const r = emptyReputation("/x/foo.mp3");
    expect(r.path).toBe("/x/foo.mp3");
    expect(r.play_count).toBe(0);
    expect(r.avg_rating).toBeNull();
    expect(r.rating_count).toBe(0);
    expect(r.last_played_unix).toBeNull();
    expect(r.first_played_unix).toBeNull();
    expect(r.avg_position_in_set).toBeNull();
    expect(r.event_type_histogram).toEqual({});
    expect(r.top_transitions_out).toEqual([]);
    expect(r.top_transitions_in).toEqual([]);
  });

  it("returns a fresh histogram object per call (no shared mutation)", () => {
    const a = emptyReputation("/a.mp3");
    const b = emptyReputation("/b.mp3");
    a.event_type_histogram.wedding = 3;
    expect(b.event_type_histogram.wedding).toBeUndefined();
  });

  it("returns a fresh transitions array per call", () => {
    const a = emptyReputation("/a.mp3");
    const b = emptyReputation("/b.mp3");
    a.top_transitions_out.push({
      next_path: "/x.mp3",
      next_artist: "X",
      next_title: "X",
      count: 1,
    });
    expect(b.top_transitions_out).toEqual([]);
  });
});

describe("TrackReputation shape", () => {
  it("matches the documented contract", () => {
    const r: TrackReputation = emptyReputation("/x.mp3");
    // event_type_histogram is Partial<Record<EventType, number>>
    r.event_type_histogram = { wedding: 5, club: 2 };
    expect(r.event_type_histogram.wedding).toBe(5);
    expect(r.event_type_histogram.private).toBeUndefined();
    // Avg position in [0, 1] when present
    r.avg_position_in_set = 0.42;
    expect(r.avg_position_in_set).toBeGreaterThanOrEqual(0);
    expect(r.avg_position_in_set).toBeLessThanOrEqual(1);
  });
});

import { describe, expect, it } from "vitest";
import {
  buildManifest,
  manifestToJson,
  MANIFEST_SCHEMA,
  parseManifest,
  resolveManifest,
} from "./manifest";
import type { Track } from "./db";

function track(t: Partial<Track>): Track {
  return {
    path: t.path ?? "/x/foo.mp3",
    filename: t.filename ?? "foo.mp3",
    source_folder: "Music",
    artist: t.artist ?? "",
    title: t.title ?? "",
    album: t.album ?? "",
    year: null,
    genre: "",
    bpm: t.bpm ?? null,
    key: t.key ?? "",
    energy: null,
    duration: t.duration ?? null,
    bitrate: null,
    sample_rate: null,
    file_size: null,
    comment: "",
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

describe("buildManifest", () => {
  it("emits a v1 schema header", () => {
    const m = buildManifest({
      kind: "crate",
      name: "Test",
      tracks: [],
    });
    expect(m.$schema).toBe(MANIFEST_SCHEMA);
    expect(m.kind).toBe("crate");
    expect(m.name).toBe("Test");
    expect(m.tracks).toEqual([]);
  });

  it("copies optional metadata onto each track", () => {
    const m = buildManifest({
      kind: "mix",
      name: "x",
      tracks: [
        track({ artist: "Drake", title: "One Dance", bpm: 104, key: "8A", duration: 173 }),
      ],
    });
    expect(m.tracks[0]).toEqual({
      artist: "Drake",
      title: "One Dance",
      duration_seconds: 173,
      bpm: 104,
      key: "8A",
    });
  });

  it("omits missing metadata", () => {
    const m = buildManifest({
      kind: "crate",
      name: "x",
      tracks: [track({ artist: "X", title: "Y" })],
    });
    expect(m.tracks[0].bpm).toBeUndefined();
    expect(m.tracks[0].key).toBeUndefined();
    expect(m.tracks[0].duration_seconds).toBeUndefined();
  });
});

describe("parseManifest", () => {
  it("round-trips a built manifest", () => {
    const m = buildManifest({
      kind: "crate",
      name: "Bar Mitzvah Bangers",
      curator: "@danny",
      tracks: [track({ artist: "Drake", title: "One Dance" })],
    });
    const round = parseManifest(manifestToJson(m));
    expect(round).toEqual(m);
  });

  it("rejects bad JSON", () => {
    expect(() => parseManifest("{not json")).toThrow();
  });

  it("rejects wrong schema", () => {
    expect(() =>
      parseManifest(
        JSON.stringify({ $schema: "wrong/v2", kind: "crate", name: "x", tracks: [] }),
      ),
    ).toThrow(/schema/);
  });

  it("rejects unknown kind", () => {
    expect(() =>
      parseManifest(
        JSON.stringify({
          $schema: MANIFEST_SCHEMA,
          kind: "playlist",
          name: "x",
          tracks: [],
        }),
      ),
    ).toThrow();
  });

  it("rejects empty name", () => {
    expect(() =>
      parseManifest(
        JSON.stringify({
          $schema: MANIFEST_SCHEMA,
          kind: "crate",
          name: "  ",
          tracks: [],
        }),
      ),
    ).toThrow();
  });

  it("filters invalid track entries", () => {
    const m = parseManifest(
      JSON.stringify({
        $schema: MANIFEST_SCHEMA,
        kind: "crate",
        name: "x",
        created_at: 1,
        tracks: [
          { artist: "A", title: "B" },
          null,
          "junk",
          { artist: "C", title: "D", bpm: 120 },
        ],
      }),
    );
    expect(m.tracks.length).toBe(2);
    expect(m.tracks[1].bpm).toBe(120);
  });
});

describe("resolveManifest", () => {
  it("matches by normalized title+artist when there's exactly one", () => {
    const lib = [
      track({
        path: "/x/drake.mp3",
        artist: "Drake",
        title: "One Dance",
        duration: 173,
      }),
    ];
    const m = parseManifest(
      JSON.stringify({
        $schema: MANIFEST_SCHEMA,
        kind: "crate",
        name: "x",
        created_at: 0,
        tracks: [{ artist: "Drake", title: "One Dance" }],
      }),
    );
    const report = resolveManifest(m, lib);
    expect(report.matched_count).toBe(1);
    expect(report.resolved[0].confidence).toBe("title-artist");
    expect(report.resolved[0].match?.path).toBe("/x/drake.mp3");
  });

  it("normalizes diacritics + casing on both sides", () => {
    const lib = [
      track({
        path: "/x/halo.mp3",
        artist: "Beyonce",
        title: "Halo",
      }),
    ];
    const m = parseManifest(
      JSON.stringify({
        $schema: MANIFEST_SCHEMA,
        kind: "crate",
        name: "x",
        created_at: 0,
        tracks: [{ artist: "Beyoncé", title: "Halo" }],
      }),
    );
    expect(resolveManifest(m, lib).matched_count).toBe(1);
  });

  it("uses duration disambiguation when artist+title clashes", () => {
    const lib = [
      track({
        path: "/x/a.mp3",
        artist: "Various",
        title: "Cruel Summer",
        duration: 180,
      }),
      track({
        path: "/x/b.mp3",
        artist: "Various",
        title: "Cruel Summer",
        duration: 218,
      }),
    ];
    const m = parseManifest(
      JSON.stringify({
        $schema: MANIFEST_SCHEMA,
        kind: "crate",
        name: "x",
        created_at: 0,
        tracks: [
          {
            artist: "Various",
            title: "Cruel Summer",
            duration_seconds: 217,
          },
        ],
      }),
    );
    const r = resolveManifest(m, lib);
    expect(r.resolved[0].match?.path).toBe("/x/b.mp3");
    expect(r.resolved[0].confidence).toBe("fuzz");
  });

  it("returns missing when nothing in library matches", () => {
    const lib = [
      track({ path: "/x/sza.mp3", artist: "SZA", title: "Snooze" }),
    ];
    const m = parseManifest(
      JSON.stringify({
        $schema: MANIFEST_SCHEMA,
        kind: "crate",
        name: "x",
        created_at: 0,
        tracks: [{ artist: "Drake", title: "One Dance" }],
      }),
    );
    const r = resolveManifest(m, lib);
    expect(r.matched_count).toBe(0);
    expect(r.missing_count).toBe(1);
    expect(r.resolved[0].confidence).toBe("none");
  });
});

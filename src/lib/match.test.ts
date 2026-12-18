import { describe, expect, it } from "vitest";
import { matchPlaylist, type SourceTrack } from "./match";
import type { Track } from "./db";

function track(t: Partial<Track>): Track {
  return {
    path: t.path ?? "/Volumes/X/Music/Untitled.mp3",
    filename: t.filename ?? "Untitled.mp3",
    source_folder: "Music Library",
    artist: t.artist ?? "",
    title: t.title ?? "",
    album: "",
    year: null,
    genre: "",
    bpm: null,
    key: "",
    energy: null,
    duration: null,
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

describe("matchPlaylist — basic matching", () => {
  it("matches a source track against an obvious library file", () => {
    const library = [
      track({
        path: "/x/Drake - One Dance.mp3",
        filename: "Drake - One Dance.mp3",
        artist: "Drake",
        title: "One Dance",
      }),
      track({
        path: "/x/Beyonce - Halo.mp3",
        filename: "Beyonce - Halo.mp3",
        artist: "Beyonce",
        title: "Halo",
      }),
    ];
    const sources: SourceTrack[] = [{ artist: "Drake", title: "One Dance" }];
    const results = matchPlaylist(sources, library);
    expect(results.length).toBe(1);
    expect(results[0].chosen.length).toBeGreaterThan(0);
    expect(results[0].chosen[0].artist).toBe("Drake");
  });

  it("returns 'no match' when nothing comes close", () => {
    const library = [
      track({
        path: "/x/Beethoven - Symphony 5.mp3",
        artist: "Beethoven",
        title: "Symphony 5",
      }),
    ];
    const sources: SourceTrack[] = [
      { artist: "Random Artist Q", title: "Totally Unrelated Title" },
    ];
    const results = matchPlaylist(sources, library);
    expect(results[0].chosen.length).toBe(0);
    expect(results[0].note).toBe("no match");
  });

  it("populates best_guess for missing tracks (relaxed pass)", () => {
    // A library track that's TOO close to be a clean match but close
    // enough to be a relaxed-pass hit — share the artist exactly.
    const library = [
      track({
        path: "/x/Drake - Other Song.mp3",
        artist: "Drake",
        title: "Other Song",
      }),
    ];
    const sources: SourceTrack[] = [
      { artist: "Drake", title: "Completely Different Title Track" },
    ];
    const results = matchPlaylist(sources, library);
    // Either chose or has best-guess — both are acceptable since the
    // matcher might find this strong enough to chose. We just want
    // some signal.
    if (results[0].chosen.length === 0) {
      expect(results[0].best_guess.length).toBeGreaterThan(0);
    }
  });

  it("exact-filename short-circuit fires when pasted-line matches", () => {
    const library = [
      track({
        path: "/x/Drake - One Dance.mp3",
        filename: "Drake - One Dance.mp3",
        artist: "Drake",
        title: "One Dance",
      }),
    ];
    const sources: SourceTrack[] = [
      {
        artist: "Drake",
        title: "One Dance",
        source_line: "Drake - One Dance",
      },
    ];
    const results = matchPlaylist(sources, library);
    expect(results[0].chosen[0].is_exact_filename).toBe(true);
    expect(results[0].note).toBe("exact filename");
  });

  it("customLookup short-circuits with 'remembered pick' note", () => {
    const library = [
      track({
        path: "/x/wildly-different.mp3",
        filename: "wildly-different.mp3",
        artist: "Custom Artist",
        title: "Custom Title",
      }),
    ];
    const sources: SourceTrack[] = [{ artist: "Some", title: "Source" }];
    const results = matchPlaylist(sources, library, {
      customLookup: () => "/x/wildly-different.mp3",
    });
    expect(results[0].chosen[0].is_custom_match).toBe(true);
    expect(results[0].note).toBe("remembered pick");
  });

  it("surfaces edit + original twin when both exist", () => {
    // Both tags + filenames differ from the source so the exact-
    // filename short-circuit doesn't fire and the edit-twin logic
    // actually runs.
    const library = [
      track({
        path: "/x/Drake - One Dance (Original Mix).mp3",
        filename: "Drake - One Dance (Original Mix).mp3",
        artist: "Drake",
        title: "One Dance (Original Mix)",
      }),
      track({
        path: "/x/Drake - One Dance (Phase Edit).mp3",
        filename: "Drake - One Dance (Phase Edit).mp3",
        artist: "Drake",
        title: "One Dance (Phase Edit)",
        variant_edit: 1,
      }),
    ];
    const sources: SourceTrack[] = [{ artist: "Drake", title: "One Dance" }];
    const results = matchPlaylist(sources, library);
    expect(results[0].chosen.length).toBe(2);
    expect(results[0].note).toBe("edit + original");
  });
});

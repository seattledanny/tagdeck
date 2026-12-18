import { describe, expect, it } from "vitest";
import type { Track } from "./db";
import {
  fileExtension,
  planRenames,
  renderPattern,
  sanitizeFilenamePart,
} from "./file-ops";

function track(partial: Partial<Track>): Track {
  return {
    path: "/Volumes/X/Music/a.mp3",
    filename: "a.mp3",
    source_folder: "Music",
    artist: "Artist",
    title: "Title",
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
    ...partial,
  };
}

describe("sanitizeFilenamePart", () => {
  it("strips path-illegal characters", () => {
    expect(sanitizeFilenamePart('A/B:C*D?"E<F>G|H')).toBe("ABCDEFGH");
  });
  it("collapses whitespace", () => {
    expect(sanitizeFilenamePart("a   b")).toBe("a b");
  });
});

describe("fileExtension", () => {
  it("returns the dotted extension", () => {
    expect(fileExtension("/x/y/song.mp3")).toBe(".mp3");
    expect(fileExtension("/x/y/song.AIFF")).toBe(".AIFF");
  });
  it("returns empty when there's no extension", () => {
    expect(fileExtension("/x/y/song")).toBe("");
  });
});

describe("renderPattern", () => {
  it("substitutes known tokens", () => {
    const t = track({ artist: "Drake", title: "One Dance", key: "8A" });
    expect(renderPattern("{artist} - {title}", t)).toBe("Drake - One Dance");
    expect(renderPattern("{artist} - {title} ({key})", t)).toBe(
      "Drake - One Dance (8A)",
    );
  });

  it("collapses gaps when a token is empty", () => {
    const t = track({ artist: "Drake", title: "One Dance", year: null });
    // empty year should not leave a dangling " ()"
    expect(renderPattern("{artist} - {title} ({year})", t)).toBe(
      "Drake - One Dance",
    );
  });

  it("leaves unknown tokens literal so typos are visible", () => {
    const t = track({ artist: "Drake", title: "One Dance" });
    expect(renderPattern("{artist} - {bogus}", t)).toBe("Drake - {bogus}");
  });

  it("sanitizes token values", () => {
    const t = track({ artist: "AC/DC", title: "T:N:T" });
    expect(renderPattern("{artist} - {title}", t)).toBe("ACDC - TNT");
  });
});

describe("planRenames", () => {
  it("renames in place by default", () => {
    const t = track({
      path: "/Volumes/X/Music/old.mp3",
      artist: "Drake",
      title: "One Dance",
    });
    const [p] = planRenames([t], "{artist} - {title}");
    expect(p.to).toBe("/Volumes/X/Music/Drake - One Dance.mp3");
    expect(p.problem).toBeNull();
  });

  it("moves to a target dir when given", () => {
    const t = track({
      path: "/Volumes/X/Music/old.mp3",
      artist: "Drake",
      title: "One Dance",
    });
    const [p] = planRenames([t], "{artist} - {title}", "/Volumes/X/Sorted/");
    expect(p.to).toBe("/Volumes/X/Sorted/Drake - One Dance.mp3");
  });

  it("flags an unchanged name", () => {
    const t = track({
      path: "/Volumes/X/Music/Drake - One Dance.mp3",
      artist: "Drake",
      title: "One Dance",
    });
    const [p] = planRenames([t], "{artist} - {title}");
    expect(p.problem).toBe("unchanged");
  });

  it("flags collisions when two tracks map to the same name", () => {
    const t1 = track({
      path: "/Volumes/X/Music/a.mp3",
      artist: "Drake",
      title: "One Dance",
    });
    const t2 = track({
      path: "/Volumes/X/Music/b.mp3",
      artist: "Drake",
      title: "One Dance",
    });
    const plans = planRenames([t1, t2], "{artist} - {title}");
    expect(plans.every((p) => p.problem === "name collision")).toBe(true);
  });

  it("flags an empty rendered name", () => {
    const t = track({ path: "/Volumes/X/Music/a.mp3", artist: "", title: "" });
    const [p] = planRenames([t], "{artist}{title}");
    expect(p.problem).toBe("empty name");
    expect(p.to).toBeNull();
  });
});

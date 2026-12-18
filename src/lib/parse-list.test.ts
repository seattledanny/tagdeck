import { describe, expect, it } from "vitest";
import {
  cleanTitleSuffix,
  extractTitleAndTracks,
  parseTrackLine,
  parseTrackList,
} from "./parse-list";

describe("cleanTitleSuffix", () => {
  it("strips audio extensions", () => {
    expect(cleanTitleSuffix("Blinding Lights.mp3")).toBe("Blinding Lights");
    expect(cleanTitleSuffix("Espresso.flac")).toBe("Espresso");
  });

  it("strips year-only trailing parens", () => {
    expect(cleanTitleSuffix("Houdini (2024)")).toBe("Houdini");
  });

  it("keeps music-meaningful descriptors", () => {
    expect(cleanTitleSuffix("Lovin On Me (Remix)")).toBe("Lovin On Me (Remix)");
    expect(cleanTitleSuffix("Snooze (Intro)")).toBe("Snooze (Intro)");
    expect(cleanTitleSuffix("FE!N (feat. Playboi Carti)")).toBe(
      "FE!N (feat. Playboi Carti)",
    );
  });

  it("strips generic short descriptors", () => {
    expect(cleanTitleSuffix("Vampire (Live)")).toBe("Vampire");
  });

  it("strips BPM/key tail tags", () => {
    expect(cleanTitleSuffix("Drift 9A 101")).toBe("Drift");
    expect(cleanTitleSuffix("Drift 101 9A")).toBe("Drift");
    expect(cleanTitleSuffix("Drift 100 bpm")).toBe("Drift");
  });
});

describe("parseTrackLine", () => {
  it("handles 'Artist - Title'", () => {
    const r = parseTrackLine("Drake - One Dance");
    expect(r?.artist).toBe("Drake");
    expect(r?.title).toBe("One Dance");
  });

  it("handles 'Artist — Title' (em-dash)", () => {
    const r = parseTrackLine("Drake — One Dance");
    expect(r?.artist).toBe("Drake");
    expect(r?.title).toBe("One Dance");
  });

  it("strips numbered list prefixes", () => {
    const r = parseTrackLine("1. Drake - One Dance");
    expect(r?.artist).toBe("Drake");
    expect(r?.title).toBe("One Dance");
  });

  it("strips bullet prefixes", () => {
    const r = parseTrackLine("• Drake - One Dance");
    expect(r?.artist).toBe("Drake");
    expect(r?.title).toBe("One Dance");
  });

  it("handles 'Title by Artist'", () => {
    const r = parseTrackLine("One Dance by Drake");
    expect(r?.artist).toBe("Drake");
    expect(r?.title).toBe("One Dance");
  });

  it("preserves 'Wake Me Up Before You Go-Go' single-dash compound", () => {
    const r = parseTrackLine("Wham! - Wake Me Up Before You Go-Go");
    expect(r?.artist).toBe("Wham!");
    expect(r?.title).toBe("Wake Me Up Before You Go-Go");
  });

  it("returns null for section headers", () => {
    expect(parseTrackLine("Must Play:")).toBeNull();
    expect(parseTrackLine("Cocktails")).toBeNull();
    expect(parseTrackLine("First Dance:")).toBeNull();
  });

  it("title-only when no separator", () => {
    const r = parseTrackLine("Just A Title");
    expect(r?.artist).toBe("");
    expect(r?.title).toBe("Just A Title");
  });

  it("strips quotation wrappers", () => {
    const r = parseTrackLine('"Drake - One Dance"');
    expect(r?.artist).toBe("Drake");
    expect(r?.title).toBe("One Dance");
  });
});

describe("parseTrackList", () => {
  it("handles a typical pasted block", () => {
    const text = `
1. Drake — One Dance
2. The Weeknd — Blinding Lights
3. Beyoncé — Halo
    `;
    const tracks = parseTrackList(text);
    expect(tracks.length).toBe(3);
    expect(tracks[0].artist).toBe("Drake");
    expect(tracks[2].artist).toBe("Beyoncé");
  });

  it("normalizes lookalike dashes + smart quotes", () => {
    const tracks = parseTrackList("Drake – One Dance");
    expect(tracks.length).toBe(1);
    expect(tracks[0].title).toBe("One Dance");
  });

  it("handles CSV-style single-line input", () => {
    const tracks = parseTrackList("Drake - One Dance, SZA - Snooze");
    expect(tracks.length).toBe(2);
    expect(tracks[0].artist).toBe("Drake");
    expect(tracks[1].artist).toBe("SZA");
  });

  it("skips empty lines + headers", () => {
    const tracks = parseTrackList(`
Must Play:
Drake - One Dance

SZA - Snooze
    `);
    expect(tracks.length).toBe(2);
  });
});

describe("parseTrackList — format template", () => {
  it("uses an explicit template when supplied", () => {
    const tracks = parseTrackList(
      "Drake / One Dance / 2016\nThe Weeknd / Blinding Lights / 2020",
      "{artist} / {title} / {year}",
    );
    expect(tracks.length).toBe(2);
    expect(tracks[0].artist).toBe("Drake");
    expect(tracks[0].title).toBe("One Dance");
    expect(tracks[1].artist).toBe("The Weeknd");
  });

  it("falls back to heuristics when a template line doesn't match", () => {
    const tracks = parseTrackList(
      "Drake / One Dance / 2016\nFalls back — Heuristic Title",
      "{artist} / {title} / {year}",
    );
    expect(tracks.length).toBe(2);
    expect(tracks[1].artist).toBe("Falls back");
    expect(tracks[1].title).toBe("Heuristic Title");
  });

  it("ignores templates that don't compile", () => {
    // No tokens to capture — should fall through to heuristics.
    const tracks = parseTrackList(
      "Drake — One Dance",
      "static text with no tokens",
    );
    expect(tracks.length).toBe(1);
    expect(tracks[0].artist).toBe("Drake");
  });
});

describe("extractTitleAndTracks", () => {
  it("extracts a leading title when first line has no artist", () => {
    const [title, rest] = extractTitleAndTracks(
      "Bar Mitzvah Bangers\nDrake - One Dance\nSZA - Snooze",
    );
    expect(title).toBe("Bar Mitzvah Bangers");
    expect(rest).toContain("Drake");
  });

  it("returns null title when first line is a track", () => {
    const [title] = extractTitleAndTracks(
      "Drake - One Dance\nSZA - Snooze",
    );
    expect(title).toBeNull();
  });
});

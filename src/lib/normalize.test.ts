import { describe, expect, it } from "vitest";
import { normalizeText, stripDiacritics } from "./normalize";

describe("stripDiacritics", () => {
  it("removes accents from latin letters", () => {
    expect(stripDiacritics("Beyoncé")).toBe("Beyonce");
    expect(stripDiacritics("Sébastien Tellier")).toBe("Sebastien Tellier");
    expect(stripDiacritics("Tchaïkovski")).toBe("Tchaikovski");
  });

  it("is identity on plain ASCII", () => {
    expect(stripDiacritics("Drake")).toBe("Drake");
  });
});

describe("normalizeText", () => {
  it("lowercases + strips diacritics + collapses whitespace", () => {
    expect(normalizeText("Beyoncé")).toBe("beyonce");
  });

  it("drops parenthesized content", () => {
    expect(normalizeText("Espresso (Sped Up Version)")).toBe("espresso");
    expect(normalizeText("Blinding Lights [Remix]")).toBe("blinding lights");
  });

  it("drops feat./featuring/ft./with tails", () => {
    expect(normalizeText("FE!N feat. Playboi Carti")).toBe("fe n");
    expect(normalizeText("song featuring some artist")).toBe("song");
    expect(normalizeText("song ft. artist")).toBe("song");
  });

  it("strips Camelot key + BPM stamps like '9A 101'", () => {
    expect(normalizeText("Track Name 9A 101")).toBe("track name");
    expect(normalizeText("Track Name 12B 88")).toBe("track name");
  });

  it("strips _pn suffix tag", () => {
    expect(normalizeText("Track_pn")).toBe("track");
    expect(normalizeText("Track Name_pn")).toBe("track name");
  });

  it("handles empty + nullish strings", () => {
    expect(normalizeText("")).toBe("");
  });

  it("collapses multiple spaces + punctuation runs to single", () => {
    expect(normalizeText("Hello,,,   World!!!")).toBe("hello world");
  });
});

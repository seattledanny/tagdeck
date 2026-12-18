import { describe, expect, it } from "vitest";
import { parseDiscogsResponse, type DiscogsResponse } from "./discogs";

describe("parseDiscogsResponse", () => {
  it("prefers style over genre and strips the artist from the album title", () => {
    const data: DiscogsResponse = {
      results: [
        {
          title: "Drake - Views",
          year: "2016",
          genre: ["Hip Hop"],
          style: ["Pop Rap"],
        },
      ],
    };
    const meta = parseDiscogsResponse(data, "Drake", "One Dance");
    expect(meta).not.toBeNull();
    expect(meta!.year).toBe(2016);
    expect(meta!.genre).toBe("Pop Rap"); // style wins
    expect(meta!.album).toBe("Views");
    expect(meta!.confidence).toBe(0.75); // artist found in title
  });

  it("falls back to genre when there's no style", () => {
    const data: DiscogsResponse = {
      results: [{ title: "Drake - Views", year: 2016, genre: ["Hip Hop"] }],
    };
    expect(parseDiscogsResponse(data, "Drake", "x")!.genre).toBe("Hip Hop");
  });

  it("lowers confidence when the artist isn't in the title", () => {
    const data: DiscogsResponse = {
      results: [{ title: "Someone Else - Album", year: 2010 }],
    };
    const meta = parseDiscogsResponse(data, "Drake", "x");
    expect(meta!.confidence).toBe(0.3);
  });

  it("returns null for an empty response", () => {
    expect(parseDiscogsResponse({}, "X", "Y")).toBeNull();
    expect(parseDiscogsResponse({ results: [] }, "X", "Y")).toBeNull();
  });
});

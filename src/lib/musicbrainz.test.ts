import { describe, expect, it } from "vitest";
import { parseMusicBrainzResponse, type MbResponse } from "./musicbrainz";

describe("parseMusicBrainzResponse", () => {
  it("extracts year, album, and top-tag genre from the best match", () => {
    const data: MbResponse = {
      recordings: [
        {
          title: "One Dance",
          "artist-credit": [{ name: "Drake" }],
          releases: [
            {
              title: "Views",
              date: "2016-04-29",
              "release-group": { "first-release-date": "2016-04-29" },
            },
          ],
          tags: [
            { count: 2, name: "pop" },
            { count: 5, name: "hip hop" },
          ],
        },
      ],
    };
    const meta = parseMusicBrainzResponse(data, "Drake", "One Dance");
    expect(meta).not.toBeNull();
    expect(meta!.year).toBe(2016);
    expect(meta!.album).toBe("Views");
    expect(meta!.genre).toBe("Hip Hop"); // highest-count tag, prettified
    expect(meta!.matchedTitle).toBe("One Dance");
    expect(meta!.confidence).toBe(1);
  });

  it("picks the earliest release year", () => {
    const data: MbResponse = {
      recordings: [
        {
          title: "Song",
          "artist-credit": [{ name: "X" }],
          releases: [
            { title: "Reissue", date: "2020" },
            { title: "Original", date: "1998" },
          ],
        },
      ],
    };
    expect(parseMusicBrainzResponse(data, "X", "Song")!.year).toBe(1998);
  });

  it("returns null genre when no tags", () => {
    const data: MbResponse = {
      recordings: [
        { title: "Song", "artist-credit": [{ name: "X" }], releases: [] },
      ],
    };
    expect(parseMusicBrainzResponse(data, "X", "Song")!.genre).toBeNull();
  });

  it("returns null for an empty response", () => {
    expect(parseMusicBrainzResponse({}, "X", "Y")).toBeNull();
    expect(parseMusicBrainzResponse({ recordings: [] }, "X", "Y")).toBeNull();
  });
});

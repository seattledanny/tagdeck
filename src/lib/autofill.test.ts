import { describe, expect, it } from "vitest";
import { sourcesToQuery } from "./autofill";
import { defaultFieldMapping, type FieldMapping } from "./field-mapping";

function mappingWith(sources: FieldMapping["year"]["sources"]): FieldMapping {
  const m = defaultFieldMapping();
  m.year = { mode: "empty-only", sources };
  m.genre = { mode: "empty-only", sources };
  m.album = { mode: "skip", sources };
  return m;
}

describe("sourcesToQuery", () => {
  it("includes only sources with available credentials", () => {
    const m = mappingWith(["discogs", "spotify", "musicbrainz"]);
    const got = sourcesToQuery(m, {
      spotify: { clientId: "x", clientSecret: "y" },
      // no discogs key/secret
    });
    expect(got).toContain("spotify");
    expect(got).toContain("musicbrainz"); // always available
    expect(got).not.toContain("discogs"); // no key/secret
  });

  it("includes discogs once key + secret are present", () => {
    const m = mappingWith(["discogs"]);
    const got = sourcesToQuery(m, { discogs: { key: "k", secret: "s" } });
    expect(got).toEqual(["discogs"]);
  });

  it("skips fields set to 'skip' when collecting sources", () => {
    const m = defaultFieldMapping();
    m.year = { mode: "skip", sources: ["spotify"] };
    m.genre = { mode: "skip", sources: ["spotify"] };
    m.album = { mode: "skip", sources: ["spotify"] };
    expect(sourcesToQuery(m, { spotify: { clientId: "x", clientSecret: "y" } })).toEqual([]);
  });

  it("returns nothing when no source has creds", () => {
    const m = mappingWith(["spotify", "discogs"]);
    // musicbrainz not in the list → nothing available
    expect(sourcesToQuery(m, {})).toEqual([]);
  });
});

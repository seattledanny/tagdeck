import { describe, expect, it } from "vitest";
import {
  defaultFieldMapping,
  normalizeFieldMapping,
  resolveFill,
  type FieldRule,
} from "./field-mapping";

describe("resolveFill", () => {
  const empty: FieldRule = { mode: "empty-only", sources: ["spotify"] };
  const over: FieldRule = { mode: "overwrite", sources: ["spotify"] };
  const skip: FieldRule = { mode: "skip", sources: ["spotify"] };

  it("empty-only fills a blank current value", () => {
    expect(resolveFill(empty, null, "2015")).toBe("2015");
    expect(resolveFill(empty, "", "2015")).toBe("2015");
    expect(resolveFill(empty, "   ", "2015")).toBe("2015");
  });

  it("empty-only leaves a populated value alone", () => {
    expect(resolveFill(empty, "1999", "2015")).toBeNull();
  });

  it("overwrite replaces a populated value", () => {
    expect(resolveFill(over, "1999", "2015")).toBe("2015");
  });

  it("overwrite is a no-op when the value already matches", () => {
    expect(resolveFill(over, "2015", "2015")).toBeNull();
    expect(resolveFill(over, " 2015 ", "2015")).toBeNull();
  });

  it("skip never writes", () => {
    expect(resolveFill(skip, null, "2015")).toBeNull();
    expect(resolveFill(skip, "1999", "2015")).toBeNull();
  });

  it("returns null when the source has nothing", () => {
    expect(resolveFill(empty, null, null)).toBeNull();
    expect(resolveFill(over, "1999", "")).toBeNull();
  });
});

describe("normalizeFieldMapping", () => {
  it("returns defaults for undefined", () => {
    expect(normalizeFieldMapping(undefined)).toEqual(defaultFieldMapping());
  });

  it("fills missing keys + keeps valid overrides", () => {
    const m = normalizeFieldMapping({
      genre: { mode: "overwrite", sources: ["spotify"] },
    });
    expect(m.genre.mode).toBe("overwrite");
    expect(m.year).toEqual(defaultFieldMapping().year);
    expect(m.album).toEqual(defaultFieldMapping().album);
  });

  it("drops invalid modes + unknown sources", () => {
    const m = normalizeFieldMapping({
      year: {
        // @ts-expect-error — deliberately bad mode
        mode: "bogus",
        // @ts-expect-error — deliberately bad source
        sources: ["spotify", "napster"],
      },
    });
    expect(m.year.mode).toBe(defaultFieldMapping().year.mode);
    expect(m.year.sources).toEqual(["spotify"]);
  });
});

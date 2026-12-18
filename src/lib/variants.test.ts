import { describe, expect, it } from "vitest";
import { classifyVariant, dominantVariant } from "./variants";

describe("classifyVariant", () => {
  it("flags Phase Edit + similar DJ edits", () => {
    const v = classifyVariant("Drake - One Dance (Phase Edit).mp3");
    expect(v.edit).toBe(true);
  });

  it("QH is also tagged as an edit (parent category)", () => {
    const v = classifyVariant("Beyonce - Halo (QH).mp3");
    expect(v.qh).toBe(true);
    // QH is a kind of DJ edit — the parent `edit` flag is true so
    // queries like "show me all my edits" catch quick hits too.
    expect(v.edit).toBe(true);
  });

  it("flags Short Edit", () => {
    const v = classifyVariant("Track (Short Edit).mp3");
    expect(v.short).toBe(true);
  });

  it("flags Remix", () => {
    const v = classifyVariant("Track (Remix).mp3");
    expect(v.remix).toBe(true);
  });

  it("flags Clean/Dirty side markers", () => {
    const c = classifyVariant("Track (Clean).mp3");
    expect(c.clean).toBe(true);
    expect(c.dirty).toBe(false);

    const d = classifyVariant("Track (Dirty).mp3");
    expect(d.dirty).toBe(true);
    expect(d.clean).toBe(false);
  });

  it("flags transition tracks via BPM-bridge pattern", () => {
    const v = classifyVariant("Track (128-97 BPM).mp3");
    expect(v.transition).toBe(true);
  });

  it("flags Intro variants", () => {
    const v = classifyVariant("Drake - One Dance (Intro).mp3");
    expect(v.intro).toBe(true);
  });

  it("returns all false for vanilla files", () => {
    const v = classifyVariant("Drake - One Dance.mp3");
    expect(v.edit).toBe(false);
    expect(v.remix).toBe(false);
    expect(v.qh).toBe(false);
    expect(v.short).toBe(false);
    expect(v.clean).toBe(false);
    expect(v.dirty).toBe(false);
    expect(v.intro).toBe(false);
    expect(v.transition).toBe(false);
  });
});

describe("dominantVariant", () => {
  it("returns null when nothing flagged", () => {
    expect(
      dominantVariant({
        edit: false,
        qh: false,
        short: false,
        long: false,
        remix: false,
        transition: false,
        clean: false,
        dirty: false,
        intro: false,
        tag: false,
      }),
    ).toBeNull();
  });

  it("priority: QH > TRANSITION > REMIX > SHORT > INTRO > EDIT", () => {
    // QH beats everything else
    expect(
      dominantVariant({
        edit: true,
        qh: true,
        short: true,
        long: false,
        remix: true,
        transition: true,
        clean: false,
        dirty: false,
        intro: true,
        tag: false,
      }),
    ).toBe("QH");
    // REMIX beats EDIT when both flagged
    expect(
      dominantVariant({
        edit: true,
        qh: false,
        short: false,
        long: false,
        remix: true,
        transition: false,
        clean: false,
        dirty: false,
        intro: false,
        tag: false,
      }),
    ).toBe("REMIX");
    // TRANSITION beats REMIX
    expect(
      dominantVariant({
        edit: false,
        qh: false,
        short: false,
        long: false,
        remix: true,
        transition: true,
        clean: false,
        dirty: false,
        intro: false,
        tag: false,
      }),
    ).toBe("TRANSITION");
  });
});

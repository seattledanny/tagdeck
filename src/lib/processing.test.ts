import { describe, it, expect, beforeEach } from "vitest";
import {
  computeProcessing,
  hasPnSuffix,
  isProcessed,
  getAssumeLegacyClean,
  setAssumeLegacyClean,
  PN_SUFFIX_RE,
} from "./processing";

// Minimal track factory — only the fields detection reads.
function t(over: {
  filename?: string;
  cue_count?: number | null;
  loudness_lufs?: number | null;
  sections_json?: string | null;
}) {
  return {
    filename: over.filename ?? "Some Song - Artist.mp3",
    cue_count: over.cue_count === undefined ? null : over.cue_count,
    loudness_lufs: over.loudness_lufs,
    sections_json: over.sections_json,
  };
}

describe("hasPnSuffix", () => {
  it("matches the underscore convention", () => {
    expect(hasPnSuffix("Song - Artist_PN.mp3")).toBe(true);
    expect(hasPnSuffix("(Father Daughter) Daddy's Little Girl_PN.mp3")).toBe(
      true,
    );
  });
  it("matches the space convention", () => {
    expect(hasPnSuffix("Song - Artist PN.mp3")).toBe(true);
    expect(hasPnSuffix("Song - Artist PN")).toBe(true); // no extension
  });
  it("does not false-positive on a word ending in PN", () => {
    expect(hasPnSuffix("The GPN Anthem.mp3")).toBe(false);
    expect(hasPnSuffix("SomethingPN.mp3")).toBe(false); // glued, no separator
  });
  it("handles empty / null", () => {
    expect(hasPnSuffix("")).toBe(false);
    expect(hasPnSuffix(null)).toBe(false);
    expect(hasPnSuffix(undefined)).toBe(false);
  });
  it("regex is anchored to the end", () => {
    expect(PN_SUFFIX_RE.test("Song_PN (Live).mp3")).toBe(false);
  });
});

describe("computeProcessing — the legacy PN+MIK library (default)", () => {
  it("a MIK-cued legacy track reads Processed via the legacy assumption", () => {
    const s = computeProcessing(t({ filename: "Drake - One Dance.mp3", cue_count: 8 }));
    expect(s.processed).toBe(true);
    expect(s.cues).toBe(true);
    expect(s.clean).toBe(true);
    expect(s.cleanReason).toBe("legacy-assumed");
    expect(s.cleanAssumed).toBe(true);
    expect(s.sections).toBe(false);
  });

  it("an explicit _PN track reads Processed as VERIFIED clean", () => {
    const s = computeProcessing(t({ filename: "Song - Artist_PN.mp3", cue_count: 4 }));
    expect(s.processed).toBe(true);
    expect(s.cleanReason).toBe("pn-suffix");
    expect(s.cleanAssumed).toBe(false);
  });

  it("a freshly-ripped track with no cues is NOT processed", () => {
    const s = computeProcessing(t({ filename: "Fresh Rip.mp3", cue_count: 0 }));
    expect(s.processed).toBe(false);
    expect(s.cues).toBe(false);
    // No cues ⇒ legacy assumption cannot fire ⇒ not clean either.
    expect(s.clean).toBe(false);
    expect(s.cleanReason).toBe("none");
  });

  it("null cue_count (unscanned) is treated as no cues", () => {
    const s = computeProcessing(t({ cue_count: null }));
    expect(s.processed).toBe(false);
    expect(s.cues).toBe(false);
  });
});

describe("computeProcessing — verified-only (assumeLegacyClean off)", () => {
  const opts = { assumeLegacyClean: false };

  it("a MIK-cued legacy track is Cued but NOT clean without PN/loudness", () => {
    const s = computeProcessing(
      t({ filename: "Drake - One Dance.mp3", cue_count: 8 }),
      opts,
    );
    expect(s.cues).toBe(true);
    expect(s.clean).toBe(false);
    expect(s.processed).toBe(false);
  });

  it("a measured loudness flag counts as verified clean", () => {
    const s = computeProcessing(
      t({ filename: "x.mp3", cue_count: 2, loudness_lufs: -11.78 }),
      opts,
    );
    expect(s.clean).toBe(true);
    expect(s.cleanReason).toBe("loudness-flag");
    expect(s.processed).toBe(true);
  });

  it("_PN suffix still reads clean with the assumption off", () => {
    const s = computeProcessing(
      t({ filename: "Song_PN.mp3", cue_count: 3 }),
      opts,
    );
    expect(s.processed).toBe(true);
    expect(s.cleanReason).toBe("pn-suffix");
  });
});

describe("computeProcessing — sections is separate", () => {
  it("sections true does not depend on processed and vice versa", () => {
    const s = computeProcessing(
      t({ filename: "x.mp3", cue_count: 6, sections_json: '{"segments":[]}' }),
    );
    expect(s.sections).toBe(true);
    expect(s.processed).toBe(true);
  });
  it("empty sections_json string is not sections", () => {
    const s = computeProcessing(t({ cue_count: 6, sections_json: "   " }));
    expect(s.sections).toBe(false);
  });
});

describe("isProcessed (hot-loop convenience)", () => {
  it("agrees with computeProcessing on the common cases", () => {
    expect(isProcessed(t({ cue_count: 8 }), true)).toBe(true);
    expect(isProcessed(t({ cue_count: 8 }), false)).toBe(false);
    expect(isProcessed(t({ filename: "a_PN.mp3", cue_count: 8 }), false)).toBe(
      true,
    );
    expect(isProcessed(t({ cue_count: 0 }), true)).toBe(false);
  });
});

// vitest runs in the `node` environment (no DOM), so stub a tiny
// localStorage the way the other browser-mode tests do.
class MemStorage {
  private m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}

describe("assumption setting persistence", () => {
  beforeEach(() => {
    const ls = new MemStorage();
    (globalThis as unknown as { localStorage: MemStorage }).localStorage = ls;
  });
  it("defaults on and round-trips", () => {
    expect(getAssumeLegacyClean()).toBe(true);
    setAssumeLegacyClean(false);
    expect(getAssumeLegacyClean()).toBe(false);
    setAssumeLegacyClean(true);
    expect(getAssumeLegacyClean()).toBe(true);
  });
});

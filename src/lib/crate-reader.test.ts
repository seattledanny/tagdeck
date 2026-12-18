import { describe, expect, it } from "vitest";
import { parseCrateBytes } from "./crate-reader";

/** Build the minimal valid .crate byte sequence — vrsn + a couple of
 *  otrk(ptrk) records — and re-parse it. The shape must match the
 *  writer's format exactly. */
function buildMinimalCrate(paths: string[]): Uint8Array {
  const encText = (s: string): Uint8Array => {
    const out = new Uint8Array(s.length * 2);
    const v = new DataView(out.buffer);
    for (let i = 0; i < s.length; i++) v.setUint16(i * 2, s.charCodeAt(i), false);
    return out;
  };
  const record = (tag: string, payload: Uint8Array): Uint8Array => {
    const head = new Uint8Array(8);
    for (let i = 0; i < 4; i++) head[i] = tag.charCodeAt(i);
    new DataView(head.buffer).setUint32(4, payload.length, false);
    const out = new Uint8Array(head.length + payload.length);
    out.set(head, 0);
    out.set(payload, head.length);
    return out;
  };
  const concat = (parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };

  const parts: Uint8Array[] = [];
  parts.push(record("vrsn", encText("1.0/Serato ScratchLive Crate")));
  for (const p of paths) {
    const ptrk = record("ptrk", encText(p));
    parts.push(record("otrk", ptrk));
  }
  return concat(parts);
}

describe("parseCrateBytes — round-trip", () => {
  it("recovers the version + track list from a minimal crate", () => {
    const paths = [
      "Music Library/Drake - One Dance.mp3",
      "Music Library/SZA - Snooze.mp3",
    ];
    const bytes = buildMinimalCrate(paths);
    const parsed = parseCrateBytes(bytes);
    expect(parsed.version).toBe("1.0/Serato ScratchLive Crate");
    expect(parsed.tracks).toEqual(paths);
  });

  it("preserves track order", () => {
    const paths = [
      "Music Library/C.mp3",
      "Music Library/A.mp3",
      "Music Library/B.mp3",
    ];
    const bytes = buildMinimalCrate(paths);
    expect(parseCrateBytes(bytes).tracks).toEqual(paths);
  });

  it("returns empty tracks for a malformed buffer", () => {
    const garbage = new Uint8Array([0x77, 0x77, 0x77]);
    const parsed = parseCrateBytes(garbage);
    expect(parsed.tracks).toEqual([]);
  });

  it("handles non-Latin characters in paths (UTF-16-BE)", () => {
    const paths = ["Music Library/Beyoncé - Halo.mp3"];
    const bytes = buildMinimalCrate(paths);
    expect(parseCrateBytes(bytes).tracks).toEqual(paths);
  });
});

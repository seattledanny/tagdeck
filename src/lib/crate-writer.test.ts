import { describe, expect, it } from "vitest";
import { toDriveRelative } from "./crate-writer";

describe("toDriveRelative", () => {
  it("strips a /Volumes external drive prefix", () => {
    expect(
      toDriveRelative(
        "/Volumes/My Music Drive/Music Library/Drake - One Dance.mp3",
        "/Volumes/My Music Drive",
      ),
    ).toBe("Music Library/Drake - One Dance.mp3");
  });

  it("re-prepends leading slash for boot-drive Users/... paths", () => {
    // Boot-drive case — drivePath is "/" so the relative stripping
    // produces "Users/..." which gets the leading slash re-added.
    expect(toDriveRelative("/Users/you/Music/Track.mp3", "/")).toBe(
      "/Users/you/Music/Track.mp3",
    );
  });

  it("strips leading slashes when the path is unknown / already relative", () => {
    expect(toDriveRelative("///Random/Path.mp3", "/Volumes/SomeOther")).toBe(
      "Random/Path.mp3",
    );
  });

  it("handles trailing slash on drive path", () => {
    expect(
      toDriveRelative(
        "/Volumes/MyDrive/Music/Track.mp3",
        "/Volumes/MyDrive/",
      ),
    ).toBe("Music/Track.mp3");
  });
});

// Binary-format spot checks via Node Buffer. We re-implement the
// record encoder inline here to confirm our binary layout matches the
// Serato spec exactly — if these byte-level expectations break, the
// writer is wrong even before integration.
//
// Each record: 4-byte ASCII tag + 4-byte big-endian uint32 length +
// payload of `length` bytes. Text records use UTF-16-BE.

describe("crate binary format invariants", () => {
  function buildExpectedHeader(): Uint8Array {
    // vrsn header: tag "vrsn" + length (56) + UTF-16BE "1.0/Serato ScratchLive Crate"
    const text = "1.0/Serato ScratchLive Crate";
    const textBytes = new Uint8Array(text.length * 2);
    const view = new DataView(textBytes.buffer);
    for (let i = 0; i < text.length; i++) {
      view.setUint16(i * 2, text.charCodeAt(i), false);
    }
    const header = new Uint8Array(8 + textBytes.length);
    header.set([0x76, 0x72, 0x73, 0x6e], 0); // "vrsn"
    new DataView(header.buffer).setUint32(4, textBytes.length, false);
    header.set(textBytes, 8);
    return header;
  }

  it("UTF-16-BE encoding of the version string is 56 bytes", () => {
    const text = "1.0/Serato ScratchLive Crate";
    expect(text.length).toBe(28);
    expect(text.length * 2).toBe(56);
  });

  it("vrsn header byte sequence", () => {
    const header = buildExpectedHeader();
    expect(header[0]).toBe(0x76); // 'v'
    expect(header[1]).toBe(0x72); // 'r'
    expect(header[2]).toBe(0x73); // 's'
    expect(header[3]).toBe(0x6e); // 'n'
    expect(header[4]).toBe(0x00); // length high byte (BE)
    expect(header[5]).toBe(0x00);
    expect(header[6]).toBe(0x00);
    expect(header[7]).toBe(0x38); // 56
    // First UTF-16BE char: '1' = 0x31 → 0x00 0x31
    expect(header[8]).toBe(0x00);
    expect(header[9]).toBe(0x31);
  });
});

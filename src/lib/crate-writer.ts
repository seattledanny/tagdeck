/**
 * Serato .crate binary writer — TS port of dj_crates/crate.py.
 *
 * Format (reverse-engineered, stable through Serato 4.0):
 *   Stream of records. Each record:
 *     4-byte ASCII tag + 4-byte big-endian uint32 length + payload bytes.
 *   Tags starting with 'o' contain nested records.
 *   Tags starting with 't' or 'p' contain UTF-16-BE text.
 *
 * Crate layout:
 *   ('vrsn', '1.0/Serato ScratchLive Crate')
 *   ('osrt', [('tvcn', '#'), ('brev', \x00)])
 *   ('ovct', [('tvcn', 'song'), ('tvcw', '0')])  -- column visibility
 *   ('otrk', [('ptrk', '<drive-relative path>')])
 *
 * ptrk paths must be drive-relative with NO leading slash (except for the
 * boot-drive Users/... case, see _toDriveRelative).
 */
import {
  BaseDirectory,
  exists,
  mkdir,
  readFile,
  writeFile,
} from "@tauri-apps/plugin-fs";
import type { MatchResult } from "./match";
import type { Track } from "./db";

const VRSN_TEXT = "1.0/Serato ScratchLive Crate";

function encUtf16BE(s: string): Uint8Array {
  const out = new Uint8Array(s.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < s.length; i++) {
    view.setUint16(i * 2, s.charCodeAt(i), false);
  }
  return out;
}

function asciiBytes(tag: string): Uint8Array {
  const out = new Uint8Array(tag.length);
  for (let i = 0; i < tag.length; i++) out[i] = tag.charCodeAt(i) & 0xff;
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function record(tag: string, payload: Uint8Array): Uint8Array {
  if (tag.length !== 4) throw new Error(`tag must be 4 ascii chars: ${tag}`);
  const header = new Uint8Array(8);
  const tagBytes = asciiBytes(tag);
  header.set(tagBytes, 0);
  const view = new DataView(header.buffer);
  view.setUint32(4, payload.length, false);
  return concatBytes([header, payload]);
}

function textRecord(tag: string, text: string): Uint8Array {
  return record(tag, encUtf16BE(text));
}

function nestedRecord(tag: string, subRecords: Uint8Array[]): Uint8Array {
  return record(tag, concatBytes(subRecords));
}

function otrk(driveRelativePath: string): Uint8Array {
  return nestedRecord("otrk", [textRecord("ptrk", driveRelativePath)]);
}

function defaultColumns(): Uint8Array[] {
  // Match Danny's existing crate column set: song, playCount, artist, bpm, key, album.
  const cols: Array<[string, string]> = [
    ["song", "0"],
    ["playCount", "0"],
    ["artist", "0"],
    ["bpm", "0"],
    ["key", "0"],
    ["album", "0"],
  ];
  return cols.map(([name, width]) =>
    nestedRecord("ovct", [
      textRecord("tvcn", name),
      textRecord("tvcw", width),
    ]),
  );
}

/** Strip the drive-mount prefix to produce the path Serato expects in `ptrk`.
 * Boot-drive (`/Users/...`) gets a leading slash re-added per Serato's
 * convention. External drives become bare relative paths. */
export function toDriveRelative(filePath: string, drivePath: string): string {
  const prefix = drivePath.endsWith("/") ? drivePath : drivePath + "/";
  if (filePath.startsWith(prefix)) {
    const rel = filePath.slice(prefix.length);
    if (rel.startsWith("Users/")) return "/" + rel;
    return rel;
  }
  return filePath.replace(/^\/+/, "");
}

export type WriteCrateOpts = {
  /** Drive mount path, e.g. "/Volumes/My Music Drive". */
  drivePath: string;
  /** Use "%%" as folder separator for nested crates, e.g.
   *  "Weddings%%2026-05-02 Sarah and Tom". */
  playlistName: string;
  results: MatchResult[];
  /** When false (the safe default), refuse if a .crate file already exists
   *  with this name — never silently stomp an existing Serato crate. */
  allowOverwrite?: boolean;
};

export type WriteCrateReport = {
  total: number;
  matched: number;
  trackCount: number;
  missing: string[];
  output: string;
};

export async function writeCrate(
  opts: WriteCrateOpts,
): Promise<WriteCrateReport> {
  const { drivePath, playlistName, results, allowOverwrite = false } = opts;

  const subcratesDir = `${drivePath}/_Serato_/Subcrates`;
  await mkdir(subcratesDir, { recursive: true });

  const safeName = playlistName.replace(/\//g, "-").replace(/:/g, "-").trim();
  const outPath = `${subcratesDir}/${safeName}.crate`;

  if ((await exists(outPath)) && !allowOverwrite) {
    throw new Error(
      `A Serato crate named "${safeName}" already exists. ` +
        "Pick a different name to keep your existing crate safe.",
    );
  }

  const parts: Uint8Array[] = [];
  parts.push(textRecord("vrsn", VRSN_TEXT));
  parts.push(
    nestedRecord("osrt", [
      textRecord("tvcn", "#"),
      record("brev", new Uint8Array([0x00])),
    ]),
  );
  for (const c of defaultColumns()) parts.push(c);

  let matched = 0;
  const missing: string[] = [];
  const seen = new Set<string>();
  let trackCount = 0;

  for (const r of results) {
    if (!r.chosen || r.chosen.length === 0) {
      missing.push(
        `${r.spotify_track.artist ?? ""} — ${r.spotify_track.title ?? ""}`,
      );
      continue;
    }
    matched += 1;
    for (const file of r.chosen) {
      const rel = toDriveRelative(file.path, drivePath);
      if (seen.has(rel)) continue;
      seen.add(rel);
      parts.push(otrk(rel));
      trackCount += 1;
    }
  }

  // One-step undo: snapshot to .crate.bak before overwriting.
  if (await exists(outPath)) {
    const prev = await readFile(outPath);
    await writeFile(outPath + ".bak", prev);
  }

  await writeFile(outPath, concatBytes(parts));

  return {
    total: results.length,
    matched,
    trackCount,
    missing,
    output: outPath,
  };
}

/** Save-from-library writer.
 *
 *  Takes a `Track[]` directly (no Spotify match step) — every track in
 *  the list IS chosen. Used by the Library view's "Save as crate"
 *  action where the user has already filtered their library to the
 *  exact set they want and there's nothing to match against.
 *
 *  When `appendToExisting` is true and a crate with `playlistName`
 *  already exists, the writer reads the existing `ptrk` records, merges
 *  in the new tracks (deduped by drive-relative path), and rewrites the
 *  file. The .crate.bak snapshot still happens, so one-step undo works
 *  the same way.
 */
export type WriteCrateFromTracksOpts = {
  drivePath: string;
  playlistName: string;
  tracks: Track[];
  /** Append to an existing crate of the same name instead of refusing.
   *  Existing track paths are kept and new ones merged in (deduped). */
  appendToExisting?: boolean;
};

export async function writeCrateFromTracks(
  opts: WriteCrateFromTracksOpts,
): Promise<WriteCrateReport> {
  const { drivePath, playlistName, tracks, appendToExisting = false } = opts;

  const subcratesDir = `${drivePath}/_Serato_/Subcrates`;
  await mkdir(subcratesDir, { recursive: true });

  const safeName = playlistName.replace(/\//g, "-").replace(/:/g, "-").trim();
  const outPath = `${subcratesDir}/${safeName}.crate`;

  const fileExists = await exists(outPath);
  if (fileExists && !appendToExisting) {
    throw new Error(
      `A Serato crate named "${safeName}" already exists. ` +
        "Pick a different name to keep your existing crate safe.",
    );
  }

  // Bring forward existing ptrk records when appending so we don't
  // drop tracks that aren't in the current filter view.
  const seen = new Set<string>();
  const existingPtrks: string[] = [];
  if (fileExists && appendToExisting) {
    try {
      const prev = await readFile(outPath);
      for (const rel of extractPtrks(prev)) {
        if (!seen.has(rel)) {
          seen.add(rel);
          existingPtrks.push(rel);
        }
      }
    } catch {
      // Corrupt existing file — fall through and overwrite with the
      // fresh set rather than crashing.
    }
  }

  const parts: Uint8Array[] = [];
  parts.push(textRecord("vrsn", VRSN_TEXT));
  parts.push(
    nestedRecord("osrt", [
      textRecord("tvcn", "#"),
      record("brev", new Uint8Array([0x00])),
    ]),
  );
  for (const c of defaultColumns()) parts.push(c);

  for (const rel of existingPtrks) parts.push(otrk(rel));

  let trackCount = existingPtrks.length;
  for (const t of tracks) {
    const rel = toDriveRelative(t.path, drivePath);
    if (seen.has(rel)) continue;
    seen.add(rel);
    parts.push(otrk(rel));
    trackCount += 1;
  }

  if (fileExists) {
    const prev = await readFile(outPath);
    await writeFile(outPath + ".bak", prev);
  }
  await writeFile(outPath, concatBytes(parts));

  return {
    total: tracks.length,
    matched: tracks.length,
    trackCount,
    missing: [],
    output: outPath,
  };
}

/** Read drive-relative track paths out of a .crate binary. Walks the
 *  top-level otrk → ptrk pattern, decoding the UTF-16BE payload. */
function extractPtrks(bytes: Uint8Array): string[] {
  const out: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  while (off + 8 <= bytes.length) {
    const tag = String.fromCharCode(
      bytes[off],
      bytes[off + 1],
      bytes[off + 2],
      bytes[off + 3],
    );
    const len = view.getUint32(off + 4, false);
    const payloadStart = off + 8;
    const payloadEnd = payloadStart + len;
    if (payloadEnd > bytes.length) break;
    if (tag === "otrk") {
      // Walk one level into the otrk payload for a ptrk record.
      let inner = payloadStart;
      while (inner + 8 <= payloadEnd) {
        const innerTag = String.fromCharCode(
          bytes[inner],
          bytes[inner + 1],
          bytes[inner + 2],
          bytes[inner + 3],
        );
        const innerLen = view.getUint32(inner + 4, false);
        const innerPayloadStart = inner + 8;
        const innerPayloadEnd = innerPayloadStart + innerLen;
        if (innerPayloadEnd > payloadEnd) break;
        if (innerTag === "ptrk") {
          // UTF-16BE decode.
          let s = "";
          for (let i = innerPayloadStart; i + 1 < innerPayloadEnd; i += 2) {
            s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
          }
          out.push(s);
        }
        inner = innerPayloadEnd;
      }
    }
    off = payloadEnd;
  }
  return out;
}

/** Default base-directory writer for boot-drive crates (used during testing
 *  when there's no external drive mounted). Writes under
 *  $APPDATA/Groovix/TagDeck/sandbox/_Serato_/Subcrates/. */
export async function writeCrateSandbox(
  playlistName: string,
  results: MatchResult[],
  opts: { allowOverwrite?: boolean } = {},
): Promise<WriteCrateReport> {
  const dir = "Groovix/TagDeck/sandbox/_Serato_/Subcrates";
  await mkdir(dir, { baseDir: BaseDirectory.AppData, recursive: true });
  const safe = playlistName.replace(/\//g, "-").replace(/:/g, "-").trim();
  const outRel = `${dir}/${safe}.crate`;
  if (
    (await exists(outRel, { baseDir: BaseDirectory.AppData })) &&
    !opts.allowOverwrite
  ) {
    throw new Error(`Sandbox crate "${safe}" exists. Pick a different name.`);
  }

  const parts: Uint8Array[] = [];
  parts.push(textRecord("vrsn", VRSN_TEXT));
  parts.push(
    nestedRecord("osrt", [
      textRecord("tvcn", "#"),
      record("brev", new Uint8Array([0x00])),
    ]),
  );
  for (const c of defaultColumns()) parts.push(c);
  let matched = 0;
  const missing: string[] = [];
  const seen = new Set<string>();
  let trackCount = 0;
  for (const r of results) {
    if (!r.chosen || r.chosen.length === 0) {
      missing.push(
        `${r.spotify_track.artist ?? ""} — ${r.spotify_track.title ?? ""}`,
      );
      continue;
    }
    matched += 1;
    for (const file of r.chosen) {
      const rel = file.path.replace(/^.*\/Volumes\/[^/]+\//, "");
      if (seen.has(rel)) continue;
      seen.add(rel);
      parts.push(otrk(rel));
      trackCount += 1;
    }
  }
  await writeFile(outRel, concatBytes(parts), {
    baseDir: BaseDirectory.AppData,
  });
  return {
    total: results.length,
    matched,
    trackCount,
    missing,
    output: outRel,
  };
}

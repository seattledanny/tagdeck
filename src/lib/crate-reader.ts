/**
 * Serato `.crate` binary reader — parses the same format the writer
 * produces (see crate-writer.ts). Used by Pull-from-Serato as a stricter
 * round-trip than reading via location.sqlite: the `.crate` file's
 * `ptrk` rows are the actual source of truth for crate ordering.
 *
 * Returns the list of drive-relative paths in the order they appear in
 * the file. Tolerant of unknown sibling tags inside `otrk` records.
 */
import { BaseDirectory, readFile } from "@tauri-apps/plugin-fs";
import { isInBrowser } from "./browser";

type Record = {
  tag: string;
  payload: Uint8Array;
};

function decAscii(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

function decUtf16BE(b: Uint8Array): string {
  if (b.length % 2 !== 0) return "";
  let s = "";
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < b.length; i += 2) {
    s += String.fromCharCode(view.getUint16(i, false));
  }
  return s;
}

function readRecords(bytes: Uint8Array): Record[] {
  const out: Record[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  while (pos + 8 <= bytes.length) {
    const tag = decAscii(bytes.subarray(pos, pos + 4));
    const len = view.getUint32(pos + 4, false);
    pos += 8;
    if (pos + len > bytes.length) break;
    out.push({ tag, payload: bytes.subarray(pos, pos + len) });
    pos += len;
  }
  return out;
}

/** Parse the bytes of a `.crate` file into an ordered list of
 *  drive-relative track paths. Sibling tags inside otrk records that
 *  aren't `ptrk` are ignored. Returns [] on any decode failure. */
export function parseCrateBytes(bytes: Uint8Array): {
  version: string;
  tracks: string[];
} {
  let version = "";
  const tracks: string[] = [];
  try {
    const records = readRecords(bytes);
    for (const r of records) {
      if (r.tag === "vrsn") {
        version = decUtf16BE(r.payload);
      } else if (r.tag === "otrk") {
        const inner = readRecords(r.payload);
        for (const sub of inner) {
          if (sub.tag === "ptrk") {
            tracks.push(decUtf16BE(sub.payload));
            break;
          }
        }
      }
    }
  } catch {
    /* fall through with what we have */
  }
  return { version, tracks };
}

/** Read a `.crate` file from a writable Subcrates dir (or any abs path
 *  the user picks). In browser mode this returns an empty crate since
 *  there's no Tauri fs bridge. */
export async function readCrateFile(
  path: string,
): Promise<{ version: string; tracks: string[] }> {
  if (isInBrowser()) return { version: "", tracks: [] };
  const bytes = await readFile(path);
  return parseCrateBytes(bytes);
}

/** Convenience: read a sandbox crate from $APPDATA/Groovix/TagDeck/
 *  sandbox/_Serato_/Subcrates/<name>.crate. Mirrors writeCrateSandbox. */
export async function readCrateSandbox(
  name: string,
): Promise<{ version: string; tracks: string[] }> {
  if (isInBrowser()) return { version: "", tracks: [] };
  const safe = name.replace(/\//g, "-").replace(/:/g, "-").trim();
  const rel = `Groovix/TagDeck/sandbox/_Serato_/Subcrates/${safe}.crate`;
  const bytes = await readFile(rel, { baseDir: BaseDirectory.AppData });
  return parseCrateBytes(bytes);
}

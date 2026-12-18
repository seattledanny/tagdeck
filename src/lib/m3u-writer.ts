/**
 * M3U writer — TS port of dj_crates/m3u.py.
 *
 * Writes <drive>/Playlists/<name>.m3u (or any explicit dir). When a `#EXTINF`
 * line is desired, includes duration + "artist - title" (file metadata
 * preferred, with the source track's artist/title as fallback).
 *
 * Paths are rewritten to the active drive's serato path so the M3U opens
 * cleanly on the drive Serato is configured to scan.
 */
import { mkdir, writeTextFile } from "@tauri-apps/plugin-fs";
import type { MatchResult } from "./match";

const SAFE_NAME_RE = /[^A-Za-z0-9 _\-()&.']/g;

export function safeFilename(name: string): string {
  // Serato nested-folder separator "%%" becomes " - " in M3U context.
  const swapped = name.replace(/%%/g, " - ");
  const cleaned = swapped.replace(SAFE_NAME_RE, "").trim();
  return cleaned || "playlist";
}

export type WriteM3uOpts = {
  /** Drive mount path, e.g. "/Volumes/My Music Drive". Used to
   * confirm output dir; also drives path rewriting if you later split the
   * source/serato drive concepts. */
  drivePath: string;
  /** Optional override of the output directory. Defaults to
   * <drivePath>/Playlists. */
  outputDir?: string;
  playlistName: string;
  results: MatchResult[];
  includeExtinf?: boolean;
};

export type WriteM3uReport = {
  total: number;
  matched: number;
  missing: string[];
  ambiguous: string[];
  output: string;
};

export async function writeM3U(opts: WriteM3uOpts): Promise<WriteM3uReport> {
  const {
    drivePath,
    outputDir,
    playlistName,
    results,
    includeExtinf = true,
  } = opts;
  const outDir = outputDir ?? `${drivePath}/Playlists`;
  await mkdir(outDir, { recursive: true });
  const outPath = `${outDir}/${safeFilename(playlistName)}.m3u`;

  const lines: string[] = ["#EXTM3U"];
  let matched = 0;
  const missing: string[] = [];
  const ambiguous: string[] = [];

  for (const r of results) {
    if (!r.chosen || r.chosen.length === 0) {
      missing.push(
        `${r.spotify_track.artist ?? ""} — ${r.spotify_track.title ?? ""}`,
      );
      continue;
    }
    matched += 1;
    if (r.note === "edit + original") {
      ambiguous.push(
        `${r.spotify_track.artist ?? ""} — ${r.spotify_track.title ?? ""} → ${
          r.chosen.length
        } versions`,
      );
    }
    for (const file of r.chosen) {
      if (includeExtinf) {
        const seconds = Math.floor(file.duration ?? 0);
        const extArtist = file.artist || r.spotify_track.artist || "";
        const extTitle = file.title || r.spotify_track.title || "";
        lines.push(`#EXTINF:${seconds},${extArtist} - ${extTitle}`);
      }
      lines.push(file.path);
    }
  }

  await writeTextFile(outPath, lines.join("\n") + "\n");

  return {
    total: results.length,
    matched,
    missing,
    ambiguous,
    output: outPath,
  };
}

/**
 * C3 + C4 · Community sharing without a custom backend.
 *
 * Publish (C3): write a manifest .json to ~/Downloads and let the DJ
 * share it however they like (Discord, Drive, email, a Gist). No
 * server required.
 *
 * Discover (C4): a curated "featured" catalog of manifest URLs plus a
 * user-maintained "following" list (localStorage). Fetch any URL and
 * hand it to the import flow. A real publish-to-cloud + global
 * discovery feed (the C3/C4 "network" version) would slot a Worker +
 * KV behind getFeaturedManifests() later — the UI wouldn't change.
 */
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { homeDir, join } from "@tauri-apps/api/path";
import { isInBrowser, lsGet, lsSet } from "./browser";
import { manifestFilename, manifestToJson, type Manifest } from "./manifest";

export type FeaturedManifest = {
  id: string;
  name: string;
  description: string;
  curator: string;
  url: string;
  tags: string[];
};

/**
 * Hand-picked starter catalog. Returns [] until we have real public
 * manifest URLs to seed — we don't ship dead `example.invalid` links.
 * When seeding, push entries with real raw-Gist / hosted URLs here.
 */
export function getFeaturedManifests(): FeaturedManifest[] {
  // TODO(curator): seed with real raw-Gist / hosted manifest URLs.
  return [];
}

const FOLLOWING_KEY = "community/following";

export type FollowedSource = {
  url: string;
  label: string;
  added_at: number;
};

export function listFollowing(): FollowedSource[] {
  return lsGet<FollowedSource[]>(FOLLOWING_KEY, []).sort(
    (a, b) => b.added_at - a.added_at,
  );
}

export function follow(url: string, label?: string): FollowedSource[] {
  const all = listFollowing();
  if (!all.some((f) => f.url === url)) {
    all.unshift({
      url,
      label: label || url.split("/").pop() || url,
      added_at: Math.floor(Date.now() / 1000),
    });
    lsSet(FOLLOWING_KEY, all);
  }
  return listFollowing();
}

export function unfollow(url: string): FollowedSource[] {
  lsSet(
    FOLLOWING_KEY,
    listFollowing().filter((f) => f.url !== url),
  );
  return listFollowing();
}

/** Fetch raw manifest JSON text from a URL. Tauri's webview fetch is
 *  not CORS-bound for most hosts; raw Gist / GitHub / S3 links work. */
export async function fetchManifestText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Fetch ${url}: HTTP ${res.status}`);
  }
  return await res.text();
}

/** C3 · Save a manifest to ~/Downloads as a shareable .groovix.json
 *  file. Returns the written path (or "" in browser mode where we
 *  trigger a normal browser download instead). */
export async function publishManifestToFile(m: Manifest): Promise<string> {
  const json = manifestToJson(m);
  const name = manifestFilename(m);
  if (isInBrowser()) {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return "";
  }
  const home = await homeDir();
  const dest = await join(home, "Downloads", name);
  await writeTextFile(dest, json);
  return dest;
}

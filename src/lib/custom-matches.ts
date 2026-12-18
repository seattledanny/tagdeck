/**
 * Custom-match memory — user's manual track→file mappings.
 *
 * Direct TS port of dj_crates/custom_matches.py. Same normalization key,
 * same on-disk JSON format, same first-match-wins semantics. Stored at
 *
 *   ~/Library/Application Support/Groovix/TagDeck/custom_matches.json
 *
 * The store is in-memory after first read; writes go through Tauri's
 * filesystem plugin and update the cache.
 */
import {
  BaseDirectory,
  exists,
  mkdir,
  readTextFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import { isInBrowser, lsGet, lsSet } from "./browser";

const SCHEMA_VERSION = 1;
const FILE_REL = "Groovix/TagDeck/custom_matches.json";
const BROWSER_STORE_KEY = "custom-matches/store";

export type CustomMatchEntry = {
  path: string;
  artist: string;
  title: string;
  saved_at: number; // unix seconds
};

type Store = {
  version: number;
  matches: Record<string, CustomMatchEntry>;
};

let _cache: Store | null = null;

function clean(s: string): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\[.*?\]/g, " ")
    .replace(/\s+(feat|featuring|ft|with)\.?\s+.+$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normKey(artist: string, title: string): string {
  return `${clean(artist)}|${clean(title)}`;
}

async function readStore(): Promise<Store> {
  if (_cache) return _cache;
  if (isInBrowser()) {
    _cache = lsGet<Store>(BROWSER_STORE_KEY, {
      version: SCHEMA_VERSION,
      matches: {},
    });
    return _cache;
  }
  try {
    const exists_ = await exists(FILE_REL, {
      baseDir: BaseDirectory.AppData,
    });
    if (!exists_) {
      _cache = { version: SCHEMA_VERSION, matches: {} };
      return _cache;
    }
    const text = await readTextFile(FILE_REL, {
      baseDir: BaseDirectory.AppData,
    });
    const data = JSON.parse(text) as Store;
    _cache = {
      version: data.version ?? SCHEMA_VERSION,
      matches: data.matches ?? {},
    };
    return _cache;
  } catch {
    _cache = { version: SCHEMA_VERSION, matches: {} };
    return _cache;
  }
}

async function writeStore(store: Store): Promise<void> {
  if (isInBrowser()) {
    lsSet(BROWSER_STORE_KEY, store);
    _cache = store;
    return;
  }
  // Ensure the parent dir exists.
  try {
    await mkdir("Groovix/TagDeck", {
      baseDir: BaseDirectory.AppData,
      recursive: true,
    });
  } catch {
    /* mkdir is idempotent in practice; ignore */
  }
  await writeTextFile(FILE_REL, JSON.stringify(store, null, 2), {
    baseDir: BaseDirectory.AppData,
  });
  _cache = store;
}

export async function loadCustomMatches(): Promise<Record<string, CustomMatchEntry>> {
  const store = await readStore();
  return store.matches;
}

export async function saveCustomMatch(
  artist: string,
  title: string,
  path: string,
): Promise<void> {
  if ((!artist && !title) || !path) return;
  const store = await readStore();
  store.matches[normKey(artist, title)] = {
    path,
    artist,
    title,
    saved_at: Math.floor(Date.now() / 1000),
  };
  await writeStore(store);
}

export async function lookupCustomMatch(
  artist: string,
  title: string,
): Promise<string | null> {
  const store = await readStore();
  const entry = store.matches[normKey(artist, title)];
  return entry?.path ?? null;
}

export async function removeCustomMatch(
  artist: string,
  title: string,
): Promise<boolean> {
  const store = await readStore();
  const key = normKey(artist, title);
  if (!(key in store.matches)) return false;
  delete store.matches[key];
  await writeStore(store);
  return true;
}

/** Synchronous lookup helper for use in the matcher hot path. Returns
 * the path or null. Requires loadCustomMatches() to have been called
 * once already (which seeds the cache). */
export function lookupSync(
  artist: string,
  title: string,
): string | null {
  if (!_cache) return null;
  const entry = _cache.matches[normKey(artist, title)];
  return entry?.path ?? null;
}

/**
 * Saved-list persistence — TS port of dj_crates/saved_lists.py.
 *
 * Each crate (scraped + matched playlist) gets its own JSON file at
 *   ~/Library/Application Support/Groovix/TagDeck/crates/<uuid>.json
 *
 * Stored fields:
 *   id, name, kind ("matched"|"draft"), createdAt, updatedAt,
 *   sourceText  (original pasted/scraped text)
 *   sourceUrl   (Spotify/AM/Deezer URL, if any)
 *   sources     (parsed source tracks — what we matched against)
 *   results     (MatchResult[] from the matcher)
 *   order       (current Mix-view track order — array of indices into
 *                 selectedPaths)
 *   locks       (positions to keep fixed across re-sorts)
 *   selectedPaths (the picked library files for the crate)
 *   targetCrateName (desired output .crate name, default = name)
 *   seratoLinkedCrate (name of the linked Serato crate, or null)
 *
 * `kind_of(data)` from the Python version maps to: "matched" when
 * results.length > 0 OR selectedPaths.length > 0, "draft" otherwise.
 */
import {
  BaseDirectory,
  exists,
  mkdir,
  readDir,
  readTextFile,
  remove,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import type { MatchResult, SourceTrack } from "./match";
import type { RuleSet } from "./smart-crate";
import { isInBrowser, lsGet, lsRemove, lsSet } from "./browser";

const BROWSER_INDEX_KEY = "saved-lists/index";
const browserKey = (id: string) => `saved-lists/${id}`;

const DIR_REL = "Groovix/TagDeck/crates";

export type SavedList = {
  id: string;
  name: string;
  /** "smart" = rule-evaluated auto-updating crate (has a ruleSet).
   *  "matched" = saved scrape-match workflow with picked tracks/results.
   *  "draft" = no tracks picked yet. */
  kind: "matched" | "draft" | "smart";
  createdAt: number;
  updatedAt: number;
  sourceText?: string;
  sourceUrl?: string;
  sources?: SourceTrack[];
  results?: MatchResult[];
  order?: number[];
  locks?: number[];
  selectedPaths?: string[];
  targetCrateName?: string;
  seratoLinkedCrate?: string | null;
  /** Present only on smart crates. When set, `selectedPaths` is the most
   *  recent evaluation snapshot — callers can re-evaluate against the
   *  current library to refresh. */
  ruleSet?: RuleSet;
};

function uuid(): string {
  // RFC4122 v4 via Math.random — good enough for local IDs; not crypto.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function ensureDir(): Promise<void> {
  try {
    await mkdir(DIR_REL, { baseDir: BaseDirectory.AppData, recursive: true });
  } catch {
    /* idempotent in practice */
  }
}

export async function listSavedLists(): Promise<SavedList[]> {
  if (isInBrowser()) {
    const ids = lsGet<string[]>(BROWSER_INDEX_KEY, []);
    const out: SavedList[] = [];
    for (const id of ids) {
      const v = lsGet<SavedList | null>(browserKey(id), null);
      if (v) out.push(v);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  try {
    await ensureDir();
    const entries = await readDir(DIR_REL, { baseDir: BaseDirectory.AppData });
    const out: SavedList[] = [];
    for (const entry of entries) {
      if (!entry.name?.endsWith(".json")) continue;
      try {
        const text = await readTextFile(`${DIR_REL}/${entry.name}`, {
          baseDir: BaseDirectory.AppData,
        });
        out.push(JSON.parse(text) as SavedList);
      } catch {
        // Skip corrupt files silently — keeps the list usable when one
        // entry rots.
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function loadSavedList(id: string): Promise<SavedList | null> {
  if (isInBrowser()) {
    return lsGet<SavedList | null>(browserKey(id), null);
  }
  try {
    const text = await readTextFile(`${DIR_REL}/${id}.json`, {
      baseDir: BaseDirectory.AppData,
    });
    return JSON.parse(text) as SavedList;
  } catch {
    return null;
  }
}

export function kindOf(list: Partial<SavedList>): "matched" | "draft" | "smart" {
  // A ruleSet — even one with zero rules drafted — promotes the list to a
  // smart crate so we don't lose the user's intent on save.
  if ((list.ruleSet?.rules?.length ?? 0) > 0) return "smart";
  if ((list.results?.length ?? 0) > 0) return "matched";
  if ((list.selectedPaths?.length ?? 0) > 0) return "matched";
  return "draft";
}

export async function saveSavedList(list: SavedList): Promise<SavedList> {
  const now = Math.floor(Date.now() / 1000);
  const next: SavedList = {
    ...list,
    updatedAt: now,
    kind: kindOf(list),
  };
  if (!next.createdAt) next.createdAt = now;

  if (isInBrowser()) {
    lsSet(browserKey(next.id), next);
    const idx = lsGet<string[]>(BROWSER_INDEX_KEY, []);
    if (!idx.includes(next.id)) {
      idx.push(next.id);
      lsSet(BROWSER_INDEX_KEY, idx);
    }
    return next;
  }

  await ensureDir();
  await writeTextFile(
    `${DIR_REL}/${next.id}.json`,
    JSON.stringify(next, null, 2),
    { baseDir: BaseDirectory.AppData },
  );
  return next;
}

export async function createSavedList(
  init: Omit<SavedList, "id" | "createdAt" | "updatedAt" | "kind">,
): Promise<SavedList> {
  const now = Math.floor(Date.now() / 1000);
  const draft: SavedList = {
    id: uuid(),
    createdAt: now,
    updatedAt: now,
    kind: kindOf(init as SavedList),
    ...init,
  };
  return saveSavedList(draft);
}

export async function deleteSavedList(id: string): Promise<boolean> {
  if (isInBrowser()) {
    lsRemove(browserKey(id));
    const idx = lsGet<string[]>(BROWSER_INDEX_KEY, []);
    lsSet(
      BROWSER_INDEX_KEY,
      idx.filter((x) => x !== id),
    );
    return true;
  }
  try {
    const file = `${DIR_REL}/${id}.json`;
    const ex = await exists(file, { baseDir: BaseDirectory.AppData });
    if (!ex) return false;
    await remove(file, { baseDir: BaseDirectory.AppData });
    return true;
  } catch {
    return false;
  }
}

export async function setOrder(id: string, order: number[]): Promise<void> {
  const list = await loadSavedList(id);
  if (!list) return;
  list.order = order;
  await saveSavedList(list);
}

export async function setLocks(id: string, locks: number[]): Promise<void> {
  const list = await loadSavedList(id);
  if (!list) return;
  list.locks = locks;
  await saveSavedList(list);
}

export async function setTargetCrateName(
  id: string,
  name: string,
): Promise<void> {
  const list = await loadSavedList(id);
  if (!list) return;
  list.targetCrateName = name;
  await saveSavedList(list);
}

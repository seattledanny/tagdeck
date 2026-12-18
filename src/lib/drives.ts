/**
 * Drive registry — path-based.
 *
 * A "drive" is any directory that contains `_Groovix/library.db`. That
 * makes the drive's mount path the only identifier we need; no UUID
 * juggling, no Mac-local `~/Library/.../drives/<uuid>/` directories
 * that drift out of sync with which physical drive is actually plugged
 * in. The catalog lives on the drive itself — plug the drive into a
 * different Mac and everything follows.
 *
 * Backwards-compatible: the OLD UUID-based folders under
 * `~/Library/Application Support/Groovix/TagDeck/drives/<uuid>/` are
 * still surfaced (with a `legacy: true` flag) so users with libraries
 * from the previous layout can migrate without losing data.
 *
 * `active-drive.json` accepts both new + legacy shapes:
 *   { "path": "/Volumes/X" }      ← preferred
 *   { "uuid": "<uuid>" }          ← legacy
 */
import {
  exists,
  mkdir,
  readDir,
  readTextFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import { homeDir, join } from "@tauri-apps/api/path";
import { isInBrowser } from "./browser";
import { inspectLegacyLibrary } from "./legacy-migration";

/** Dev-only safety net: a placeholder drive UUID (all zeros). Used when active-drive.json is missing AND no new-style drive
 *  is mounted — keeps the app from crashing in development.
 *
 *  TODO: remove before public release. In production, "no active drive"
 *  should surface the Add Drive wizard rather than silently opening a
 *  stranger's library path. Mirrors `DEV_FALLBACK_DRIVE_UUID` in
 *  scanner.rs. */
export const DEV_FALLBACK_DRIVE_UUID = "00000000-0000-0000-0000-000000000000";

export type Drive = {
  /** Stable identifier — the drive's mount path (`/Volumes/X`) for
   *  new-style drives, or the legacy UUID for libraries still living
   *  under `~/Library/Application Support/Groovix/TagDeck/drives/`. */
  id: string;
  /** Absolute path to the drive root when `legacy === false`. */
  path: string | null;
  /** Friendly label — basename of the mount path for new-style drives,
   *  or the first 8 chars of the UUID / meta.json label for legacy. */
  label: string;
  /** Last time the drive's library.db was touched. 0 when unknown. */
  lastMounted: number;
  /** True for whichever drive `active-drive.json` points at. Exactly
   *  one drive in the returned list will have `isActive=true` (unless
   *  the registry is empty). */
  isActive: boolean;
  /** True for libraries still in the old `~/Library/.../drives/<uuid>/`
   *  layout. UI uses this to surface a migration affordance. */
  legacy: boolean;
};

type ActiveDriveFile = {
  path?: string;
  uuid?: string;
  updatedAt: number;
};

const BROWSER_DRIVE: Drive = {
  id: "browser",
  path: null,
  label: "Browser (synthetic library)",
  lastMounted: Date.now(),
  isActive: true,
  legacy: false,
};

// ─── Path helpers ──────────────────────────────────────────────────────────

async function tagdeckRoot(): Promise<string> {
  const home = await homeDir();
  return join(home, "Library", "Application Support", "Groovix", "TagDeck");
}

async function legacyDrivesRoot(): Promise<string> {
  return join(await tagdeckRoot(), "drives");
}

async function activeDriveFilePath(): Promise<string> {
  return join(await tagdeckRoot(), "active-drive.json");
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Enumerate every TagDeck drive — mounted drives with
 * `_Groovix/library.db` first, then any legacy UUID-based libraries
 * still living under `~/Library/.../drives/`. Marks one drive
 * `isActive` based on `active-drive.json`.
 */
export async function listDrives(): Promise<Drive[]> {
  if (isInBrowser()) return [BROWSER_DRIVE];

  const drives: Drive[] = [];

  // 1. New-style: scan /Volumes/* for _Groovix/library.db.
  try {
    if (await exists("/Volumes")) {
      const entries = await readDir("/Volumes");
      for (const entry of entries) {
        if (!entry.isDirectory) continue;
        if (!entry.name || entry.name.startsWith(".")) continue;
        const drivePath = `/Volumes/${entry.name}`;
        const dbPath = `${drivePath}/_Groovix/library.db`;
        try {
          if (!(await exists(dbPath))) continue;
        } catch {
          continue;
        }
        drives.push({
          id: drivePath,
          path: drivePath,
          label: entry.name,
          // Mac doesn't easily expose volume mtime via the fs plugin
          // here; we leave it 0 and rely on the active-drive file's
          // updatedAt for "recently used" hints in the picker.
          lastMounted: 0,
          isActive: false,
          legacy: false,
        });
      }
    }
  } catch {
    /* no /Volumes (not macOS, or sandboxed) — fall through */
  }

  // 2. Legacy: UUID folders under ~/Library/.../drives/. Skip any that
  //    correspond to a new-style drive we already found.
  try {
    const root = await legacyDrivesRoot();
    if (await exists(root)) {
      const entries = await readDir(root);
      for (const entry of entries) {
        if (!entry.isDirectory) continue;
        if (!entry.name || entry.name.length < 8) continue;
        const meta = await readLegacyMeta(entry.name);
        drives.push({
          id: entry.name,
          path: null,
          label:
            (meta.label?.trim() || "") || entry.name.slice(0, 8) + " (old)",
          lastMounted: meta.lastMounted ?? 0,
          isActive: false,
          legacy: true,
        });
      }
    }
  } catch {
    /* legacy dir missing — fine */
  }

  // 2.5. Dedupe: when both a legacy uuid library AND a mounted
  //      new-style drive look like the same physical drive (the
  //      legacy library's tracks were scanned from the same
  //      `/Volumes/<X>` that's currently mounted), hide the legacy
  //      entry. The user already has access to its successor via
  //      the new-style row, and the migration banner handles the
  //      "move bytes onto the drive" case separately.
  if (drives.some((d) => d.legacy) && drives.some((d) => !d.legacy)) {
    const mountedPaths = new Set(
      drives.filter((d) => !d.legacy && d.path).map((d) => d.path as string),
    );
    const sniffed = await Promise.all(
      drives.map(async (d) => {
        if (!d.legacy) return null;
        try {
          return await inspectLegacyLibrary(d.id);
        } catch {
          return null;
        }
      }),
    );
    const kept: Drive[] = [];
    for (let i = 0; i < drives.length; i++) {
      const d = drives[i];
      if (d.legacy && sniffed[i] && mountedPaths.has(sniffed[i] as string)) {
        continue; // hide — the new-style entry represents this drive
      }
      kept.push(d);
    }
    drives.length = 0;
    drives.push(...kept);
  }

  // 3. Mark active. Active file may carry `path` (new) or `uuid` (old).
  const active = await readActiveDrive();
  if (active) {
    if (active.path) {
      for (const d of drives) {
        if (d.path === active.path) {
          d.isActive = true;
          break;
        }
      }
    } else if (active.uuid) {
      for (const d of drives) {
        if (d.legacy && d.id === active.uuid) {
          d.isActive = true;
          break;
        }
      }
    }
  }
  // 4. If nothing's active but we have drives, fall back to the first
  //    mounted one so the UI renders something.
  if (!drives.some((d) => d.isActive) && drives.length > 0) {
    drives[0].isActive = true;
  }

  return drives;
}

type LegacyMeta = { label?: string; lastMounted?: number };
async function readLegacyMeta(uuid: string): Promise<LegacyMeta> {
  try {
    const p = await join(await legacyDrivesRoot(), uuid, "meta.json");
    if (!(await exists(p))) return {};
    return JSON.parse(await readTextFile(p)) as LegacyMeta;
  } catch {
    return {};
  }
}

/**
 * Returns the active drive — preferring the new path-based shape.
 * `path` is set for new-style drives, `uuid` for legacy. Returns null
 * when no drive has ever been activated.
 */
export async function getActiveDrive(): Promise<{
  path: string | null;
  uuid: string | null;
}> {
  if (isInBrowser()) return { path: null, uuid: BROWSER_DRIVE.id };
  const file = await readActiveDrive();
  return {
    path: file?.path ?? null,
    uuid: file?.uuid ?? null,
  };
}

/**
 * Single source of truth for "where is the active drive's library.db?"
 * Returns the new-world path `<drive>/_Groovix/library.db` when the
 * active drive is path-based, falls back to the legacy
 * `~/Library/.../drives/<uuid>/library.db` otherwise. Use this from
 * any module that needs to open the shared library SQLite directly
 * (tags, ratings, edit-history, etc.) — they used to build the path
 * by hand from the uuid, which silently broke when we moved to
 * path-based drives.
 */
export async function getActiveLibraryDbPath(): Promise<string> {
  const { path, uuid } = await getActiveDrive();
  if (path) return `${path}/_Groovix/library.db`;
  if (uuid) {
    const home = await homeDir();
    return await join(
      home,
      "Library",
      "Application Support",
      "Groovix",
      "TagDeck",
      "drives",
      uuid,
      "library.db",
    );
  }
  // No drive activated — hand back the fallback path so callers can
  // surface a useful error instead of crashing on an empty string.
  const home = await homeDir();
  return await join(
    home,
    "Library",
    "Application Support",
    "Groovix",
    "TagDeck",
    "drives",
    DEV_FALLBACK_DRIVE_UUID,
    "library.db",
  );
}

/**
 * A stable identifier for the active drive — used as the cache key by
 * modules that hold per-drive SQLite handles (tags, ratings, etc.).
 * Returns the drive path for new-style drives, the uuid for legacy,
 * or the fallback string otherwise.
 */
export async function getActiveDriveId(): Promise<string> {
  const { path, uuid } = await getActiveDrive();
  return path ?? uuid ?? DEV_FALLBACK_DRIVE_UUID;
}

async function readActiveDrive(): Promise<ActiveDriveFile | null> {
  try {
    const p = await activeDriveFilePath();
    if (!(await exists(p))) return null;
    return JSON.parse(await readTextFile(p)) as ActiveDriveFile;
  } catch {
    return null;
  }
}

/**
 * Persist a new active drive. Accepts either a drive `path`
 * (new-style — `/Volumes/X`) or a legacy `uuid`. Callers are
 * responsible for calling `switchActiveDrive()` in db.ts afterward
 * to close + reopen the SQLite connection.
 */
export async function setActiveDrive(
  idOrPath: string,
): Promise<void> {
  if (isInBrowser()) return;
  if (!idOrPath) return;

  await mkdir(await tagdeckRoot(), { recursive: true }).catch(() => {});
  const p = await activeDriveFilePath();
  // Path-shaped values (start with `/`) are stored as `path`. Anything
  // else is treated as the legacy uuid.
  const payload: ActiveDriveFile = idOrPath.startsWith("/")
    ? { path: idOrPath, updatedAt: Date.now() }
    : { uuid: idOrPath, updatedAt: Date.now() };
  await writeTextFile(p, JSON.stringify(payload, null, 2));
}

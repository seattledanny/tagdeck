/**
 * Local settings — Spotify creds, parsing options, theme. JSON-backed at
 * $APPDATA/Groovix/TagDeck/settings.json. Defaults baked in for local dev
 * so Scrape works out of the box; production should read from a Settings
 * view (eventually a Worker proxy keeps the keys server-side).
 */
import {
  BaseDirectory,
  exists,
  readTextFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import type { SpotifyCreds } from "./spotify";
import type { FieldMapping } from "./field-mapping";

const SETTINGS_PATH = "Groovix/TagDeck/settings.json";

export type Settings = {
  spotify?: SpotifyCreds;
  /** Discogs consumer key + secret (an OAuth app's creds). Database search
   *  authenticates with these directly — no user OAuth flow needed. */
  discogs?: { consumerKey: string; consumerSecret: string };
  theme?: string;
  /** Optional format template for pasted lists, e.g.
   *  "{artist} - {title} ({year})". Empty = use built-in heuristics. */
  formatTemplate?: string;
  /** Per-field autofill rules. See lib/field-mapping.ts. */
  fieldMapping?: FieldMapping;
  /** Last-used filename pattern in the bulk-rename modal. */
  renamePattern?: string;
  /** Absolute path to a Serato `History Export/` directory the user
   *  wants TagDeck to pull from on every launch. Overrides the
   *  default discovery, which only probes the active drive and
   *  `~/Music/_Serato_/History Export/`. Useful when the user has a
   *  legacy or non-default Serato install path. */
  seratoHistoryExportPath?: string;
};

// No keys ship with the app. Add your own Spotify (and optional Discogs)
// app keys in Settings; they are saved only on this computer.
const DEV_DEFAULTS: Settings = {
  spotify: {
    clientId: "",
    clientSecret: "",
  },
  discogs: {
    consumerKey: "",
    consumerSecret: "",
  },
  theme: "default",
};

/** Secrets from older builds that should be cleared if found in saved settings. */
const STALE_SECRETS = new Set<string>([]);

function migrate(s: Settings): Settings {
  if (s.spotify && STALE_SECRETS.has(s.spotify.clientSecret ?? "")) {
    return {
      ...s,
      spotify: { ...DEV_DEFAULTS.spotify! },
    };
  }
  return s;
}

let _cached: Settings | null = null;

export async function loadSettings(): Promise<Settings> {
  if (_cached) return _cached;
  try {
    if (await exists(SETTINGS_PATH, { baseDir: BaseDirectory.AppData })) {
      const text = await readTextFile(SETTINGS_PATH, {
        baseDir: BaseDirectory.AppData,
      });
      _cached = migrate({
        ...DEV_DEFAULTS,
        ...(JSON.parse(text) as Settings),
      });
      return _cached;
    }
  } catch {
    /* fall through to defaults */
  }
  _cached = { ...DEV_DEFAULTS };
  return _cached;
}

export async function saveSettings(next: Settings): Promise<Settings> {
  _cached = next;
  await writeTextFile(SETTINGS_PATH, JSON.stringify(next, null, 2), {
    baseDir: BaseDirectory.AppData,
  });
  return next;
}

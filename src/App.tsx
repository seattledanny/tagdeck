import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { TopBar } from "./components/TopBar";
import { DriveFolderDropdown } from "./components/DriveFolderDropdown";
import { LibraryHeader } from "./components/LibraryHeader";
import { SearchBar } from "./components/SearchBar";
import { LibraryTable } from "./components/LibraryTable";
import { ViewTransition } from "./components/ViewTransition";
import { Inspector } from "./components/Inspector";
import { WorkflowBar, type WorkflowStep } from "./components/WorkflowBar";
import { ScrapeView } from "./views/scrape/ScrapeView";
import type { ScrapedPlaylist } from "./views/scrape/mock-playlist";
import { MatchView } from "./views/match/MatchView";
import { MixView, type MixViewTrack } from "./views/mix/MixView";
import { CratesView } from "./views/crates/CratesView";
import { AnalyticsView } from "./views/analytics/AnalyticsView";
import { DuplicatesView } from "./views/duplicates/DuplicatesView";
import { RatingWalkthroughModal } from "./views/rating/RatingWalkthroughModal";
import { EventsManager } from "./views/events/EventsManager";
import { CommandPalette } from "./views/settings/CommandPalette";
import { SettingsModal } from "./views/settings/SettingsModal";
import { ReportsModal } from "./views/reports/ReportsModal";
import { ManifestModal } from "./views/manifest/ManifestModal";
import { DriveToolsModal } from "./views/drives/DriveToolsModal";
import { CommunityModal } from "./views/community/CommunityModal";
import { SaveAsCrateModal } from "./views/library/SaveAsCrateModal";
import { HistoryModal } from "./views/history/HistoryModal";
import { DrivesView } from "./views/drives/DrivesView";
import { InspirationView } from "./views/inspiration/InspirationView";
import { applyTheme, getStoredTheme, type ThemeName } from "./lib/themes";
import type { MatchResult } from "./lib/match";
import {
  broadcastPopout,
  closePopoutWindow,
  isPopoutWindow,
  openPopoutChannel,
  openPopoutWindow,
} from "./lib/inspector-popout";
import { EMPTY_FILTERS, type FilterState } from "./components/filters";
import {
  getActiveDriveLabel,
  isReadOnly as isLibraryReadOnly,
  loadAllTracks,
  reopenDb,
  resetLibrary,
  switchActiveDrive,
  type Track,
} from "./lib/db";
import { getActiveDrive, listDrives } from "./lib/drives";
import {
  inspectLegacyLibrary,
  migrateLegacyLibrary,
} from "./lib/legacy-migration";
import { MigrationBanner } from "./components/MigrationBanner";
import { NowPlayingBar } from "./components/NowPlayingBar";
import {
  MixcloudPlayerBar,
  type PlayingMix,
} from "./components/MixcloudPlayerBar";
import {
  getState as audioGetState,
  pause as audioPause,
  playTrack as audioPlay,
  seekBy as audioSeekBy,
} from "./lib/audio-preview";
import { invoke } from "@tauri-apps/api/core";
import { loadCrates } from "./lib/serato-reader";
import { resetTagsDbCache } from "./lib/tags";
import { resetBulkEditDbCache } from "./lib/bulk-edit";
import { resetEditHistoryDbCache } from "./lib/edit-history";
import {
  cancelScan,
  importSeratoSessions,
  removeFolder,
  scanDrive,
} from "./lib/scanner";
import {
  ask as askConfirm,
  open as openFolderDialog,
} from "@tauri-apps/plugin-dialog";
import type { ScanBannerState } from "./components/ScanBanner";
import { AddDriveWizard } from "./components/AddDriveWizard";
import { SeratoImportWizard } from "./components/SeratoImportWizard";
import { flushPendingEdits } from "./lib/id3-flush";
import { importSeratoHistoryCsv } from "./lib/history-import";
import { backupLibrary } from "./lib/library-backup";
import { initSeratoDrive } from "./lib/serato-init";
import { BPM_BUCKETS, DECADE_BUCKETS } from "./lib/colors";
import { relativeDirOf } from "./lib/folder-tree";
import { bucketForGenre } from "./lib/genres";
import { parseQuery, scoreTrack } from "./lib/query-parser";
import { classifyVariant } from "./lib/variants";
import { getAssumeLegacyClean, isProcessed } from "./lib/processing";

// Pre-built bucket lookup so we don't re-find the bucket per track per render.
const BPM_BUCKET_BY_LABEL = new Map(BPM_BUCKETS.map((b) => [b.label, b]));
const DECADE_BUCKET_BY_LABEL = new Map(
  DECADE_BUCKETS.map((b) => [b.label, b]),
);

function bpmMatchesAny(bpm: number | null, selected: Set<string>): boolean {
  if (selected.size === 0) return true;
  if (bpm == null) return false;
  for (const label of selected) {
    // Custom range: "custom:120-140" — user-defined min/max from BpmDrawer.
    if (label.startsWith("custom:")) {
      const m = label.slice(7).match(/^(\d+)-(\d+)$/);
      if (m) {
        const min = parseInt(m[1], 10);
        const max = parseInt(m[2], 10);
        if (bpm >= min && bpm <= max) return true;
      }
      continue;
    }
    const bk = BPM_BUCKET_BY_LABEL.get(label);
    if (bk && bpm >= bk.min && bpm <= bk.max) return true;
  }
  return false;
}

function yearMatchesAny(
  year: number | null,
  selected: Set<string>,
): boolean {
  if (selected.size === 0) return true;
  const hasUnknown = selected.has("Unknown");
  if (year == null || year < 1900) return hasUnknown;
  for (const label of selected) {
    if (label === "Unknown") continue;
    const dk = DECADE_BUCKET_BY_LABEL.get(label);
    if (dk && year >= dk.min && year <= dk.max) return true;
  }
  return false;
}

// Top-level entry point. When the URL hash signals we're the inspector
// pop-out window, mount only the inspector view (no library / no chrome).
// Otherwise render the full app.
export default function App() {
  if (isPopoutWindow()) return <InspectorPopoutPage />;
  return <MainApp />;
}

function MainApp() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [driveLabel, setDriveLabel] = useState("");
  // Absolute drive root for the active library (`/Volumes/X` for new
  // path-based drives; null for the legacy uuid layout where there's
  // no on-disk drive root because the catalog lives in ~/Library).
  // Used for Serato lookups, AddFolder defaults, crate writes, etc.
  const [drivePath, setDrivePath] = useState<string | null>(null);
  // Migration-banner state. Populated only when the active drive is
  // legacy AND its source-folder prefix matches a currently-mounted
  // /Volumes/X. Cleared on dismiss (persisted) or on success.
  const [legacyMigration, setLegacyMigration] = useState<{
    legacyUuid: string;
    targetDrivePath: string;
  } | null>(null);
  // Folder names the user has hidden from search. Persisted to
  // localStorage so toggles survive reloads. We store DISABLED names
  // (not enabled ones) so any newly-scanned folder defaults to visible.
  // Pinball-wheel scan banner state. Lives at the App level so a
  // single scan owns it and per-folder rescan / Add Folder / Rescan All
  // can all swap it in/out through the same handler.
  const [scanBanner, setScanBanner] = useState<ScanBannerState | null>(null);
  const scanBannerTimerRef = useRef<number | null>(null);
  // Opt-in toggle for cover-art extraction during scans. Default OFF —
  // covers can add ~40 KB per album and the user should explicitly
  // commit to the disk cost. Persisted so the choice survives reloads.
  const [pullCovers, setPullCoversState] = useState<boolean>(() => {
    try {
      return localStorage.getItem("groovix-tagdeck:scan-pull-covers") === "1";
    } catch {
      return false;
    }
  });
  const setPullCovers = (v: boolean) => {
    setPullCoversState(v);
    try {
      localStorage.setItem("groovix-tagdeck:scan-pull-covers", v ? "1" : "0");
    } catch {
      /* quota / private mode — non-fatal */
    }
  };
  const [disabledFolders, setDisabledFolders] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem("groovix-tagdeck:disabled-folders");
      return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(
        "groovix-tagdeck:disabled-folders",
        JSON.stringify(Array.from(disabledFolders)),
      );
    } catch {
      /* localStorage quota / private mode — non-fatal */
    }
  }, [disabledFolders]);
  const [loadMs, setLoadMs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [selectedTrack, setSelectedTrack] = useState<Track | null>(null);
  // Inspector dock — bottom-attached (horizontal masthead) is the only
  // in-window dock. The third state, "popout", is in-session only (the
  // secondary macOS window doesn't auto-respawn on boot).
  const [inspectorPosition, setInspectorPosition] = useState<
    "bottom" | "popout"
  >("bottom");
  const popOutInspector = async () => {
    const ok = await openPopoutWindow();
    if (ok) setInspectorPosition("popout");
  };

  // Stable ref so the BroadcastChannel callback can always read the latest
  // track without re-subscribing on every selection change.
  const selectedTrackRef = useRef<Track | null>(null);
  useEffect(() => {
    selectedTrackRef.current = selectedTrack;
  }, [selectedTrack]);

  // Per-track crate-PATH index. Loaded from the Serato library once
  // per active drive. Keys are absolute track paths; values are the
  // full hierarchical crate paths (e.g. "Playlists/2000s Pop", or
  // just "2000s Pop" for a root crate). The popover splits the path
  // at render time to render folder/leaf with priority styling.
  const [cratesForPath, setCratesForPath] = useState<Map<string, string[]>>(
    new Map(),
  );
  useEffect(() => {
    if (!drivePath) {
      setCratesForPath(new Map());
      return;
    }
    let cancelled = false;
    const root = drivePath;
    loadCrates(root)
      .then((sum) => {
        if (cancelled) return;
        if (!sum.available) {
          setCratesForPath(new Map());
          return;
        }
        const m = new Map<string, string[]>();
        for (const c of sum.crates) {
          // Use the full hierarchical path ("Playlists/2000s Pop") so
          // the popover can split + style folder vs leaf. Falls back
          // to the bare name when path is missing for some reason.
          const fullPath = c.path && c.path.length > 0 ? c.path : c.name;
          for (const portableId of c.tracks) {
            const abs = `${root}/${portableId}`;
            const list = m.get(abs);
            if (list) list.push(fullPath);
            else m.set(abs, [fullPath]);
          }
        }
        // Sort happens at render time (bucket-by-priority); keep the
        // map's lists in insertion order so the renderer's grouping
        // logic is the single source of truth.
        setCratesForPath(m);
      })
      .catch(() => {
        if (!cancelled) setCratesForPath(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [drivePath]);

  // Mirror live Serato crate counts onto the tracks themselves so the
  // Crates COLUMN sort + the smart-search relevance boost both see
  // real numbers. The DB-side `loadCrateCounts` query relies on the
  // serato_enrichment / serato_crate_membership tables which only the
  // Python TagDeck v1 populated — Tauri builds leave them empty, so
  // without this every track's crate_count would stay 0.
  useEffect(() => {
    if (!tracks) return;
    let mutated = false;
    for (const t of tracks) {
      const live = cratesForPath.get(t.path)?.length ?? 0;
      if ((t.crate_count ?? 0) !== live) {
        t.crate_count = live;
        mutated = true;
      }
    }
    // Object-identity stays the same, but the column sort comparator
    // re-reads `crate_count` each render, so a state-bump is enough
    // to make TanStack pick up the new values. We bump via a no-op
    // setter so we don't reallocate the array.
    if (mutated) setTracks((prev) => (prev ? prev.slice() : prev));
  }, [tracks, cratesForPath]);

  // BroadcastChannel listener — handles handshake + redock messages from
  // the pop-out window. Subscribes once for the lifetime of the app.
  useEffect(() => {
    const ch = openPopoutChannel((msg) => {
      if (msg.kind === "popout-ready") {
        broadcastPopout({
          kind: "track",
          track: selectedTrackRef.current,
        });
      } else if (msg.kind === "edited") {
        void reloadTracks();
      } else if (msg.kind === "redock") {
        setInspectorPosition("bottom");
        void closePopoutWindow();
      } else if (msg.kind === "popout-closed") {
        setInspectorPosition((p) => (p === "popout" ? "bottom" : p));
      }
    });
    return () => ch.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While the popout is open, keep it in sync with the main window's
  // selected track.
  useEffect(() => {
    if (inspectorPosition === "popout") {
      broadcastPopout({ kind: "track", track: selectedTrack });
    }
  }, [selectedTrack, inspectorPosition]);
  // Scroll-driven compact mode used to collapse the LibraryHeader strip
  // when the user scrolled into the table. Disabled — the intermittent
  // flicker around the scroll threshold made the filter categories feel
  // glitchy. Header strip stays full-size at all times.
  const compact = false;
  // Topbar drive/folder dropdown.
  const [driveDropdownOpen, setDriveDropdownOpen] = useState(false);
  // Selected folder path (relative to drive root, e.g. "Music Library/Pop").
  // null = "all folders" — no folder filter.
  const [selectedFolderPath, setSelectedFolderPath] = useState<string | null>(
    null,
  );
  // Four top-level modes, each a primary nav pill in the TopBar:
  //   "library"   — Library browser (header + search + table + inspector)
  //   "scrape"    — playlist workflow: Scrape → Match → Mix (substeps)
  //   "crates"    — saved crates + live Serato side-by-side
  //   "analytics" — library-wide insights (decade/genre/key/BPM/etc.)
  //   "duplicates" — library hygiene: find + review dupe groups
  //   "drives"    — drive/data tools: backup, clone/sync, init, history import
  // Each pill is exclusive — clicking a pill always navigates to that
  // mode. workflowStep stays scoped to scrape mode.
  type Mode =
    | "library"
    | "scrape"
    | "inspiration"
    | "crates"
    | "analytics"
    | "duplicates"
    | "drives";
  const [mode, setMode] = useState<Mode>("library");
  // Active Inspiration tag chip. Lifted to App so the filter survives
  // navigating away from Inspiration and back.
  const [inspirationTag, setInspirationTag] = useState<string | null>(null);
  // Currently-playing Mixcloud mix. Lifted to App so the floating
  // player keeps playing when the user closes the peek modal or
  // switches modes — null = nothing playing.
  const [playingMixcloud, setPlayingMixcloud] = useState<PlayingMix | null>(
    null,
  );
  const [workflowStep, setWorkflowStep] = useState<WorkflowStep>("scrape");
  // Match results published to Mix when user hits "Continue to Mix".
  // Hold them as state so Mix renders the actual picked tracks.
  const [matchResults, setMatchResults] = useState<MatchResult[]>([]);
  // Full scraped playlist — kept in App so navigating Scrape → Match →
  // back to Scrape doesn't unmount/remount + re-fire the network. Also
  // doubles as the source of truth for Match's input tracks.
  const [scrapedPlaylist, setScrapedPlaylist] =
    useState<ScrapedPlaylist | null>(null);
  // The exact URL/text the user last submitted — paired with the
  // playlist so ScrapeView can tell "have we already scraped this?".
  const [scrapeInput, setScrapeInput] = useState("");
  // Mix-view arrangement (order + locks). Published when the user clicks
  // "Save to Crates" so the Crates view can persist the user's actual
  // arrangement and write the .crate in that order.
  const [mixArrangement, setMixArrangement] = useState<{
    order: number[];
    locks: number[];
  } | null>(null);
  // Command palette state + active theme. Stored in localStorage so the
  // user's choice persists across reloads.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Bumped by Up/Down/Enter keyboard nav so the LibraryTable scrolls
  // the freshly-selected row into view via its internal virtualizer.
  // No effect on mount because it starts at 0 and the table only
  // reacts on changes.
  const [scrollSelectionSignal, setScrollSelectionSignal] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [saveCrateOpen, setSaveCrateOpen] = useState(false);
  const [ratingOpen, setRatingOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [reportsOpen, setReportsOpen] = useState(false);
  const [manifestOpen, setManifestOpen] = useState(false);
  const [manifestImportJson, setManifestImportJson] = useState<string | null>(null);
  const [manifestExport, setManifestExport] = useState<{
    tracks: Track[];
    name: string;
  } | null>(null);
  const [communityOpen, setCommunityOpen] = useState(false);
  const [driveToolsOpen, setDriveToolsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Bumped after a backup completes so the Drives view re-pulls its list.
  const [drivesRefreshKey, setDrivesRefreshKey] = useState(0);
  const [theme, setTheme] = useState<ThemeName>("default");
  // Monotonic counter — ticked whenever Find-in-Library lands the user
  // in Library mode. LibraryTable watches this to flash the first row
  // briefly so the eye finds the match.
  const [flashCounter, setFlashCounter] = useState(0);
  // Global ephemeral toast (bottom-center pill). Used for long-running
  // operation status (scan progress, flush results, history import).
  const [appToast, setAppToast] = useState<string | null>(null);
  const flashAppToast = (msg: string, ms = 3500) => {
    setAppToast(msg);
    if (ms > 0) {
      window.setTimeout(() => {
        setAppToast((cur) => (cur === msg ? null : cur));
      }, ms);
    }
  };

  // F2 · drive scan handler. Picks the music root from the convention
  // `<drivePath>/Music Library` and re-loads tracks when done. Falls
  // back to the driveLabel-derived path for legacy uuid-only drives.
  const handleRescanAll = async () => {
    const root = drivePath ?? (driveLabel ? `/Volumes/${driveLabel}` : null);
    if (!root) return;
    const musicRoot = `${root}/Music Library`;
    await runScan(musicRoot, "library");
  };

  // Per-folder rescan — shares the toast + reload pipeline with
  // handleRescanAll. Accepts any path; the Rust scanner treats it as
  // an arbitrary music root and only tombstones rows under that path.
  const handleRescanFolder = async (folder: { name: string; path?: string }) => {
    if (!folder.path) {
      flashAppToast(`No path for "${folder.name}" — rescan skipped`, 4000);
      return;
    }
    await runScan(folder.path, folder.name);
  };

  // Add-Drive wizard state. Lives at the App level so the LibraryHeader
  // can flip it on without owning the modal itself.
  const [addDriveOpen, setAddDriveOpen] = useState(false);
  const [seratoWizardOpen, setSeratoWizardOpen] = useState(false);

  // Wizard confirmation — runs scans against each picked subfolder
  // sequentially so the pinball banner reflects one folder at a time
  // (parallel would race the banner state). Serato data is picked up
  // automatically the next time the active drive points at the path
  // (the crate loader keys off the drive root).
  const handleAddDriveConfirm = async (params: {
    drivePath: string;
    selectedFolders: string[];
    hasSerato: boolean;
    seratoPath: string | null;
    pullCovers: boolean;
  }) => {
    setAddDriveOpen(false);
    // Make the picked drive the active drive BEFORE scanning so the
    // scanner writes into the right library.db (the one on this drive,
    // not whichever was active before). Initializes _Groovix/library.db
    // when needed, then drops every cached SQLite handle so the next
    // read reopens against the new drive.
    try {
      await invoke<string>("init_drive_library", { drivePath: params.drivePath });
      await switchActiveDrive(params.drivePath);
      resetTagsDbCache();
      resetBulkEditDbCache();
      resetEditHistoryDbCache();
      const [label, active] = await Promise.all([
        getActiveDriveLabel(),
        getActiveDrive(),
      ]);
      setDriveLabel(label);
      setDrivePath(active.path);
      // Clear the "no active drive" error state + seed an empty tracks
      // array so we exit the empty state immediately. The scan loop
      // below replaces this with the real rows as it commits.
      setError(null);
      setTracks([]);
    } catch (e) {
      flashAppToast(
        `Couldn't activate drive: ${(e as Error).message}`,
        6000,
      );
      return;
    }
    // Honor the wizard's pull-covers checkbox: persist it via state
    // (so the header pill reflects it next render) AND pass it
    // explicitly into runScan so the loop doesn't read a stale
    // closure value before React re-renders.
    setPullCovers(params.pullCovers);
    for (const folderPath of params.selectedFolders) {
      const label =
        folderPath.split("/").filter(Boolean).pop() || folderPath;
      await runScan(folderPath, label, params.pullCovers);
    }
    if (params.hasSerato) {
      // Crates load lazily via getConn() the next time the active
      // drive points here. Sessions we pull eagerly — they populate
      // the plays table that Reputation + Mix Partners read from.
      try {
        const sessionsReport = await importSeratoSessions(params.drivePath);
        if (sessionsReport.entries_imported > 0) {
          flashAppToast(
            `Pulled ${sessionsReport.entries_imported.toLocaleString()} plays from ${sessionsReport.session_files_imported.toLocaleString()} Serato sessions · ${sessionsReport.entries_matched.toLocaleString()} matched`,
            7000,
          );
        } else if (sessionsReport.session_files_seen === 0) {
          flashAppToast(
            `Serato library detected — no History/Sessions to import`,
            5000,
          );
        }
      } catch (e) {
        flashAppToast(
          `Serato sessions import failed: ${(e as Error).message}`,
          6000,
        );
      }

      // Auto-parse the historical `History Export/*.txt` archive if
      // either the drive OR the boot-disk Serato install has one.
      // Replaces the manual "Import Serato history" step from the
      // Drives view for new users — they never need to know about
      // history.csv. Idempotent (INSERT OR REPLACE on uniqueness key).
      try {
        const { discoverHistoryExport, importSeratoHistoryExport } =
          await import("./lib/serato-history-export");
        const exportDir = await discoverHistoryExport(params.drivePath);
        if (exportDir) {
          const report = await importSeratoHistoryExport(exportDir);
          if (report.rows_imported > 0) {
            flashAppToast(
              `Pulled ${report.rows_imported.toLocaleString()} plays from ${report.files_imported.toLocaleString()} Serato History Export files · ${report.rows_matched.toLocaleString()} matched`,
              7000,
            );
          }
        }
      } catch (e) {
        flashAppToast(
          `Serato history export import failed: ${(e as Error).message}`,
          6000,
        );
      }
    }
  };

  // Native folder picker → scan the chosen directory. The scanner
  // treats any absolute path as a music root; new tracks under it land
  // in library.db on the next pass.
  const handleAddFolder = async () => {
    try {
      const picked = await openFolderDialog({
        directory: true,
        multiple: false,
        title: "Add folder to library",
        defaultPath:
          drivePath ?? (driveLabel ? `/Volumes/${driveLabel}` : undefined),
      });
      if (!picked || typeof picked !== "string") return;
      const label = picked.split("/").filter(Boolean).pop() || picked;
      await runScan(picked, label);
    } catch (e) {
      flashAppToast(`Add folder failed: ${(e as Error).message}`, 6000);
    }
  };

  const runScan = async (
    root: string,
    label: string,
    pullCoversOverride?: boolean,
  ) => {
    // Cancel any in-flight "complete" auto-dismiss from a prior scan so the
    // new banner doesn't get hidden mid-scan by a stale timer.
    if (scanBannerTimerRef.current !== null) {
      clearTimeout(scanBannerTimerRef.current);
      scanBannerTimerRef.current = null;
    }
    const startedAt = Date.now();
    setScanBanner({
      kind: "scanning",
      label,
      scanned: 0,
      total: 0,
      startedAt,
      currentFile: "",
    });
    try {
      // The override lets the Add Drive wizard pass its in-modal
      // checkbox value through. `setPullCovers` queues a state update
      // that won't apply to the calling closure, so we can't rely on
      // the `pullCovers` state alone for the wizard flow.
      const usePullCovers = pullCoversOverride ?? pullCovers;
      const report = await scanDrive(root, {
        pullCovers: usePullCovers,
        onProgress: (p) => {
          setScanBanner({
            kind: "scanning",
            label,
            scanned: p.scanned,
            total: p.total,
            startedAt,
            currentFile: p.current_path,
          });
        },
      });
      const rows = await loadAllTracks();
      setTracks(rows);
      setScanBanner({
        kind: "complete",
        label,
        scanned: report.files_seen,
        added: report.files_added,
        updated: report.files_updated,
        removed: report.files_removed,
        skipped: report.files_skipped,
        elapsedMs: report.elapsed_ms,
        coversAdded: report.covers_added,
        coversBytesAdded: report.covers_bytes_added,
      });
      scanBannerTimerRef.current = window.setTimeout(() => {
        setScanBanner(null);
        scanBannerTimerRef.current = null;
      }, 6000);
    } catch (e) {
      setScanBanner(null);
      flashAppToast(`Scan failed: ${(e as Error).message}`, 6000);
    }
  };

  // F1 · ID3 writeback handler. Drains pending_tag_edits.
  const handleFlushEdits = async () => {
    flashAppToast("Syncing edits to files…", 0);
    try {
      const report = await flushPendingEdits();
      flashAppToast(
        `Sync done · ${report.paths_written} written · ${report.paths_skipped} skipped · ${report.paths_failed} failed`,
        6000,
      );
    } catch (e) {
      flashAppToast(`Sync failed: ${(e as Error).message}`, 6000);
    }
  };

  // D3 · Initialize a blank drive for Serato. Prompts for a path
  // since the target drive isn't necessarily a registered TagDeck
  // drive (e.g. a freshly formatted SD card).
  const handleInitSeratoDrive = async () => {
    const suggested =
      drivePath ?? (driveLabel ? `/Volumes/${driveLabel}` : "");
    const path = window.prompt(
      "Drive path to initialize for Serato (e.g. /Volumes/MyNewSD):",
      suggested,
    );
    if (!path) return;
    flashAppToast(`Initializing ${path}…`, 0);
    try {
      const report = await initSeratoDrive(path);
      const created = report.created.length;
      const skipped = report.already_existed.length;
      if (report.errors.length > 0) {
        flashAppToast(
          `Init done with errors · ${report.errors[0]}`,
          6000,
        );
      } else {
        flashAppToast(
          `Init done · ${created} folders created, ${skipped} already there. Drop tracks into ${path}/Music Library and you're set.`,
          7000,
        );
      }
    } catch (e) {
      flashAppToast(`Init failed: ${(e as Error).message}`, 6000);
    }
  };

  // D4 · One-shot library backup. Snapshots library.db to a versioned
  // file under ~/Library/Application Support/Groovix/TagDeck/backups/.
  const handleBackupLibrary = async () => {
    flashAppToast("Backing up library…", 0);
    try {
      const report = await backupLibrary();
      const mb = (report.bytes / 1024 / 1024).toFixed(1);
      flashAppToast(
        `Backup saved · ${mb} MB → ${report.dest.split("/").pop()} (${report.kept} kept, ${report.pruned} pruned)`,
        6000,
      );
      setDrivesRefreshKey((k) => k + 1);
    } catch (e) {
      flashAppToast(`Backup failed: ${(e as Error).message}`, 6000);
    }
  };

  // F4 · Serato history CSV import. Pick the exported history.csv.
  const handleImportHistory = async () => {
    try {
      const picked = await openFolderDialog({
        multiple: false,
        directory: false,
        filters: [{ name: "Serato history CSV", extensions: ["csv"] }],
      });
      if (typeof picked !== "string") return;
      const csvPath = picked;
      flashAppToast(`Importing ${csvPath.split("/").pop()}…`, 0);
      const report = await importSeratoHistoryCsv(csvPath);
      flashAppToast(
        `History imported · ${report.rows_imported} plays · ${report.rows_matched} matched to library tracks (${(report.elapsed_ms / 1000).toFixed(1)}s)`,
        6500,
      );
    } catch (e) {
      flashAppToast(`Import failed: ${e instanceof Error ? e.message : String(e)}`, 6000);
    }
  };

  // Manual Serato re-sync from the Drives view. Same code path as the
  // boot effect but with explicit progress + result toasts so the user
  // knows it actually ran (vs the boot version which is silent on a
  // no-op). Disabled when read-only (cache writes fail anyway).
  const handleReimportSerato = async () => {
    if (readOnly) {
      flashAppToast("Plug in the drive to re-sync Serato history.", 4000);
      return;
    }
    flashAppToast("Syncing Serato history…", 0);
    try {
      const { runFullSeratoSync } = await import("./lib/serato-history-export");
      const r = await runFullSeratoSync(drivePath);
      const totalPlays = r.sessionPlays + r.exportRows;
      if (totalPlays > 0) {
        const sources: string[] = [];
        if (r.sessionsImported > 0)
          sources.push(`${r.sessionsImported} sessions`);
        if (r.exportPath) sources.push(`History Export`);
        flashAppToast(
          `Synced ${totalPlays.toLocaleString()} plays · ${r.matched.toLocaleString()} matched · from ${sources.join(" + ")}`,
          6500,
        );
      } else {
        flashAppToast("Serato sync complete · no new plays found", 5000);
      }
    } catch (e) {
      flashAppToast(`Sync failed: ${(e as Error).message}`, 6000);
    }
  };

  // Restore last theme on first mount.
  useEffect(() => {
    const t = getStoredTheme();
    setTheme(t);
    applyTheme(t);
  }, []);

  // Cmd/Ctrl+K toggles the palette.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // The unified keyboard surface (Space / Up / Down / Enter / arrows)
  // lives below `filtered`'s declaration further down — it references
  // `filtered` for library navigation and would TDZ-fail if placed
  // alongside the other top-of-component effects.

  // The boot loader. Split into two independent paths:
  //   1. Drive identity (path + label) — runs even when the library
  //      itself can't load, so the empty-state UI can distinguish
  //      "first-time install" from "returning user, drive unplugged".
  //   2. Track loading — owns the visible spinner/error.
  // `loadAttempt` is bumped by the focus retry below so we can re-run
  // the loader cheaply when the user plugs the drive back in.
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    void (async () => {
      try {
        const [label, active] = await Promise.all([
          getActiveDriveLabel(),
          getActiveDrive(),
        ]);
        setDriveLabel(label);
        setDrivePath(active.path);
      } catch {
        /* identity probe is best-effort */
      }
    })();
  }, [loadAttempt]);
  // True when we're reading from the Mac-side cache because the drive
  // is unplugged. Drives the "Read-only" banner + downstream mutation
  // toasts. Updated synchronously after every load attempt.
  const [readOnly, setReadOnly] = useState(false);
  useEffect(() => {
    const started = performance.now();
    void (async () => {
      // Force-close any cached read-only handle before retrying so
      // getDb() re-runs the full on-drive-first path. Without this,
      // pressing Try Again with the drive newly plugged in would just
      // hand back the stale cache handle and the banner would never
      // clear. Skip on the first attempt — _db is null then anyway.
      if (loadAttempt > 0) await reopenDb();
      try {
        const rows = await loadAllTracks();
        setLoadMs(Math.round(performance.now() - started));
        setTracks(rows);
        setError(null);
        setReadOnly(isLibraryReadOnly());
      } catch (e) {
        setError(String(e));
        setReadOnly(false);
      }
    })();
  }, [loadAttempt]);

  // When the user plugs the drive back in and switches focus to
  // TagDeck, retry the load automatically. Cheap (no scan) and avoids
  // forcing them through the Add Drive wizard for a drive that's
  // already registered. Bouncing the attempt also covers the
  // "previously unmounted drive just came online" case.
  useEffect(() => {
    const handler = () => {
      // Retry when (a) we previously errored, (b) we're still
      // loading, OR (c) we're currently in read-only cache mode.
      // The last case is what auto-promotes from cache to live once
      // the user plugs the drive in and clicks back to the window.
      if (error || tracks == null || readOnly) {
        setLoadAttempt((n) => n + 1);
      }
    };
    window.addEventListener("focus", handler);
    return () => window.removeEventListener("focus", handler);
  }, [error, tracks, readOnly]);

  // Boot-time Serato sync. Once the library has loaded against a live
  // drive (not the cache), quietly re-run sessions + History Export
  // imports. Both are idempotent — re-running just no-ops on rows
  // that already exist. Toast only when something new actually landed
  // so warm launches stay silent. Skips when read-only (cache writes
  // would fail) or when no library yet (first-time install).
  useEffect(() => {
    if (!tracks || readOnly) return;
    let cancelled = false;
    void (async () => {
      try {
        const { runFullSeratoSync } = await import("./lib/serato-history-export");
        const r = await runFullSeratoSync(drivePath);
        if (cancelled) return;
        const newPlays = r.sessionPlays + r.exportRows;
        if (newPlays > 0) {
          flashAppToast(
            `Synced ${newPlays.toLocaleString()} Serato plays · ${r.matched.toLocaleString()} matched`,
            5000,
          );
        }
      } catch {
        /* fail silent — wizard / Drives button paths have explicit error toasts */
      }
    })();
    return () => {
      cancelled = true;
    };
    // loadAttempt is the right dep — re-runs after the library has been
    // re-loaded (e.g. drive plugged back in mid-session).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracks, readOnly, loadAttempt]);

  // Live drive-presence check. The user might unplug the drive while
  // TagDeck has focus — no focus event fires, but the existing _db
  // handle is now stale. Poll every 4s for `<drivePath>/_Groovix`;
  // when it disappears, bump loadAttempt to fall back to cache.
  // Only runs when we have a path-based drive AND aren't already in
  // read-only mode (no need to re-check once we know it's gone).
  useEffect(() => {
    if (!drivePath || readOnly || error) return;
    const interval = window.setInterval(async () => {
      try {
        const { exists } = await import("@tauri-apps/plugin-fs");
        const ok = await exists(`${drivePath}/_Groovix`);
        if (!ok) setLoadAttempt((n) => n + 1);
      } catch {
        /* fs-plugin missing / other error — skip this tick */
      }
    }, 4000);
    return () => window.clearInterval(interval);
  }, [drivePath, readOnly, error]);

  // Migration-banner detection: if the active drive is legacy AND its
  // tracks reference a /Volumes/<X> that's currently mounted, surface
  // the one-shot migration banner. Cheap (one SQLite read + one
  // listDrives call); runs once per app boot.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const active = await getActiveDrive();
        if (!active.uuid || active.path) return; // not legacy
        const dismissedKey = `tagdeck:migration-dismissed:${active.uuid}`;
        if (localStorage.getItem(dismissedKey) === "1") return;
        const inferred = await inspectLegacyLibrary(active.uuid);
        if (!inferred) return; // boot-disk library or empty — nothing to move
        const all = await listDrives();
        const mounted = all.some((d) => !d.legacy && d.path === inferred);
        if (!mounted) return;
        if (!cancelled) {
          setLegacyMigration({
            legacyUuid: active.uuid,
            targetDrivePath: inferred,
          });
        }
      } catch {
        /* sniff failed — silently skip the banner */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Banner actions — extracted so the JSX stays terse. "Move now" runs
  // the Rust copy + archive, then switches active to the new path and
  // reloads everything. "Not now" persists a per-uuid dismiss so the
  // banner doesn't keep coming back across launches.
  const handleMigrate = async (legacyUuid: string, targetDrivePath: string) => {
    try {
      const report = await migrateLegacyLibrary(legacyUuid, targetDrivePath);
      await switchActiveDrive(targetDrivePath);
      resetTagsDbCache();
      resetBulkEditDbCache();
      resetEditHistoryDbCache();
      const [rows, label, active] = await Promise.all([
        loadAllTracks(),
        getActiveDriveLabel(),
        getActiveDrive(),
      ]);
      setTracks(rows);
      setDriveLabel(label);
      setDrivePath(active.path);
      setLegacyMigration(null);
      const mb = (report.bytes_copied / (1024 * 1024)).toFixed(1);
      flashAppToast(
        `Library moved onto ${targetDrivePath.split("/").pop()} · ${mb} MB · old folder archived`,
        7000,
      );
    } catch (e) {
      flashAppToast(`Migration failed: ${(e as Error).message}`, 8000);
    }
  };
  const handleMigrationDismiss = () => {
    if (legacyMigration) {
      try {
        localStorage.setItem(
          `tagdeck:migration-dismissed:${legacyMigration.legacyUuid}`,
          "1",
        );
      } catch {
        /* localStorage quota / private mode — non-fatal */
      }
    }
    setLegacyMigration(null);
  };

  // Re-pull tracks from the DB after a mutation (autofill / rename / revert)
  // so the grid reflects the new values without a full app reload.
  const reloadTracks = async () => {
    try {
      const rows = await loadAllTracks();
      setTracks(rows);
      // Keep the inspected track in sync with its fresh row so an inline
      // edit (or any mutation) is reflected in the panel immediately.
      setSelectedTrack((cur) =>
        cur ? rows.find((r) => r.path === cur.path) ?? cur : cur,
      );
    } catch (e) {
      flashAppToast(`Reload failed: ${(e as Error).message}`, 5000);
    }
  };

  // Compute folder breakdown for the LibraryHeader expanded view.
  //
  // `source_folder` is the absolute parent directory the scanner stored
  // for every track (e.g. `/Volumes/X/Music Library/2026 Weddings`).
  // We use it as the identifier (rescan target, toggle key, remove
  // target) but only display the basename so the card title doesn't
  // read as a wall of paths.
  const folders = useMemo(() => {
    if (!tracks) return [];
    const counts = new Map<string, number>();
    for (const t of tracks) {
      const f = t.source_folder || "(unknown)";
      counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([fullPath, trackCount]) => {
        const isAbs = fullPath.startsWith("/");
        // Basename: last non-empty path segment. Falls back to the
        // full string for the non-absolute "(unknown)" case so we
        // still render something readable.
        const basename = isAbs
          ? fullPath.split("/").filter(Boolean).pop() || fullPath
          : fullPath;
        return {
          name: basename,
          trackCount,
          // `path` is the real on-disk path (and the toggle/remove key).
          path: isAbs ? fullPath : undefined,
          enabled: !disabledFolders.has(fullPath),
        };
      })
      .sort((a, b) => b.trackCount - a.trackCount);
  }, [tracks, disabledFolders]);

  // Destructive — drops every track row under the folder path. Files on
  // disk are untouched, but the DB rows + scan_state entry are gone. We
  // route through Tauri's native ask() so the confirm reads as a real
  // OS-level alert (and so a user can't accidentally double-click ✕).
  const handleRemoveFolder = async (folder: {
    name: string;
    path?: string;
    trackCount: number;
  }) => {
    if (!folder.path) {
      flashAppToast(`No path for "${folder.name}" — remove skipped`, 4000);
      return;
    }
    try {
      const ok = await askConfirm(
        `Remove "${folder.name}" from the library?\n\n${folder.trackCount.toLocaleString()} track${folder.trackCount === 1 ? "" : "s"} will be dropped from the database. Files on disk stay where they are.`,
        { title: "Remove folder", kind: "warning" },
      );
      if (!ok) return;
      const removed = await removeFolder(folder.path);
      const rows = await loadAllTracks();
      setTracks(rows);
      flashAppToast(
        `Removed ${removed.toLocaleString()} tracks from ${folder.name}`,
        5000,
      );
    } catch (e) {
      flashAppToast(`Remove failed: ${(e as Error).message}`, 6000);
    }
  };

  // Nuclear option — drops every track + every scan_state row + the
  // on-drive cover cache. Tags, ratings, edit history are preserved
  // (user-curated). Confirms via native dialog before firing.
  const handleResetLibrary = async () => {
    try {
      const ok = await askConfirm(
        `Reset the entire library?\n\nThis drops every track row, scan history, and the cover cache on this drive. Files on disk stay where they are. Tags, ratings, and edit history are preserved.`,
        { title: "Reset library", kind: "warning" },
      );
      if (!ok) return;
      const { tracksRemoved, coversRemoved } = await resetLibrary();
      const rows = await loadAllTracks();
      setTracks(rows);
      flashAppToast(
        `Library reset · ${tracksRemoved.toLocaleString()} tracks dropped${
          coversRemoved > 0 ? ` · ${coversRemoved.toLocaleString()} covers cleared` : ""
        }`,
        6000,
      );
    } catch (e) {
      flashAppToast(`Reset failed: ${(e as Error).message}`, 6000);
    }
  };

  // Toggle keys off `path` (the absolute source_folder), not the
  // basename, so two folders with the same leaf name on different
  // drives don't collapse to a single toggle entry.
  const handleToggleFolder = (
    folder: { name: string; path?: string },
    enabled: boolean,
  ) => {
    const key = folder.path ?? folder.name;
    setDisabledFolders((prev) => {
      const next = new Set(prev);
      if (enabled) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // `useDeferredValue` keeps the search input box paint-fast — React
  // can render the new query character into the input on the high-
  // priority pass and defer the 38K-track filter to a follow-up
  // (interruptible) pass. The user keeps typing without the input
  // visibly stuttering between keystrokes.
  const deferredQuery = useDeferredValue(query);
  const filtered = useMemo(() => {
    if (!tracks) return [];
    // A7 part 2 · Parse the search input once before iterating — the
    // parser splits free text from field-prefix constraints
    // (`bpm:120-130`, `key:8A`, `year:>2020`, etc.).
    const parsedQuery = parseQuery(deferredQuery.trim());
    const hasFreeText = parsedQuery.freeText.trim().length > 0;
    // Cheap prefix used by the folder-path filter — derived once per
    // selection instead of per row.
    const folderPrefix = selectedFolderPath ? selectedFolderPath + "/" : null;
    // Read the legacy-clean assumption once per filter pass (not per track).
    const assumeLegacyClean = getAssumeLegacyClean();

    // Single pass: apply non-query filters (boolean), then run the
    // CrateScrape-style scorer (handles constraints + free-text
    // relevance). When free text is present we sort the survivors by
    // score so the most relevant tracks bubble to the top of the table.
    const passing: Array<{ t: Track; score: number }> = [];
    for (const t of tracks) {
      if (disabledFolders.size > 0 && disabledFolders.has(t.source_folder))
        continue;
      if (selectedFolderPath) {
        const dir = relativeDirOf(t);
        if (dir !== selectedFolderPath && !dir.startsWith(folderPrefix!))
          continue;
      }
      if (filters.editTypes.size > 0) {
        const v = classifyVariant(t.filename ?? "", t.title ?? "");
        let typeMatch = false;
        if (
          filters.editTypes.has("edit") &&
          (v.edit || t.variant_edit || t.variant_intro)
        )
          typeMatch = true;
        if (filters.editTypes.has("qh") && v.qh) typeMatch = true;
        if (filters.editTypes.has("short") && v.short) typeMatch = true;
        if (
          filters.editTypes.has("remix") &&
          (v.remix || t.variant_remix)
        )
          typeMatch = true;
        if (filters.editTypes.has("transition") && v.transition)
          typeMatch = true;
        if (!typeMatch) continue;
      }
      if (filters.cleanness.size > 0) {
        let cleanMatch = false;
        if (filters.cleanness.has("clean") && t.variant_clean) cleanMatch = true;
        if (filters.cleanness.has("dirty") && t.variant_dirty) cleanMatch = true;
        if (
          filters.cleanness.has("none") &&
          !t.variant_clean &&
          !t.variant_dirty
        )
          cleanMatch = true;
        if (!cleanMatch) continue;
      }
      if (!bpmMatchesAny(t.bpm, filters.bpmBuckets)) continue;
      if (
        filters.camelotKeys.size > 0 &&
        !filters.camelotKeys.has((t.key || "").toUpperCase())
      )
        continue;
      if (filters.energy.size > 0 && !filters.energy.has(t.energy ?? -1))
        continue;
      if (filters.genres.size > 0 && !filters.genres.has(bucketForGenre(t.genre)))
        continue;
      if (!yearMatchesAny(t.year, filters.decades)) continue;
      if (filters.inCrates && (t.crate_count ?? 0) === 0) continue;
      // Unprocessed inbox — freshly-ripped / unprepped tracks only.
      if (filters.unprocessedOnly && isProcessed(t, assumeLegacyClean))
        continue;

      // Query stage — scoreTrack returns 0 when the track fails any
      // constraint OR is below the relevance noise floor.
      const score = scoreTrack(t, parsedQuery);
      if (score === 0) continue;
      passing.push({ t, score });
    }

    // Sort by relevance only when there's actual free text to rank by;
    // pure constraint queries (`bpm:120-130`) leave the user's chosen
    // column sort in charge.
    if (hasFreeText) {
      passing.sort((a, b) => b.score - a.score);
    }
    return passing.map(({ t }) => t);
  }, [tracks, deferredQuery, filters, selectedFolderPath, disabledFolders]);

  // Pretty chip labels for the active filter set — passed into the
  // Save-as-crate modal as a "you're saving from THESE filters"
  // breadcrumb. Pure derivation; no side effects.
  const filterChips = useMemo(() => {
    const chips: string[] = [];
    const q = query.trim();
    if (q) chips.push(`"${q.length > 40 ? q.slice(0, 38) + "…" : q}"`);
    if (filters.editTypes.size > 0)
      chips.push(`Edits: ${Array.from(filters.editTypes).join(", ")}`);
    if (filters.cleanness.size > 0)
      chips.push(`Clean: ${Array.from(filters.cleanness).join(", ")}`);
    if (filters.bpmBuckets.size > 0)
      chips.push(`BPM ${Array.from(filters.bpmBuckets).join(", ")}`);
    if (filters.camelotKeys.size > 0)
      chips.push(`Key ${Array.from(filters.camelotKeys).join(", ")}`);
    if (filters.energy.size > 0)
      chips.push(`Energy ${Array.from(filters.energy).sort().join(", ")}`);
    if (filters.genres.size > 0)
      chips.push(`Genre ${Array.from(filters.genres).join(", ")}`);
    if (filters.decades.size > 0)
      chips.push(Array.from(filters.decades).join(", "));
    if (filters.inCrates) chips.push("In crates");
    if (filters.unprocessedOnly) chips.push("Unprocessed");
    if (selectedFolderPath) chips.push(`Folder ${selectedFolderPath}`);
    return chips;
  }, [filters, query, selectedFolderPath]);

  // Global keyboard surface for the library + playback:
  //   ←  / →    scrub the now-playing track ±10s
  //   ↑  / ↓   move selection within the library (current mode only)
  //   Enter   play the selected track
  //   Space   toggle play/pause on the now-playing track
  // No-op when focus is on an input / textarea / contenteditable, so
  // the search bar + cell editors keep their native behavior. Inspector
  // tab cycling moved to `[` / `]` so it no longer competes with audio
  // scrub.
  useEffect(() => {
    const isEditableTarget = (t: EventTarget | null): boolean => {
      if (!(t instanceof HTMLElement)) return false;
      const tag = t.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      return t.isContentEditable;
    };
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      if (e.code === "Space") {
        const cur = audioGetState();
        if (cur.path && cur.isPlaying) {
          audioPause();
          e.preventDefault();
          return;
        }
        if (cur.path && !cur.isPlaying) {
          void audioPlay(cur.path);
          e.preventDefault();
          return;
        }
        if (selectedTrack) {
          void audioPlay(selectedTrack.path);
          e.preventDefault();
          return;
        }
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        audioSeekBy(e.key === "ArrowLeft" ? -10 : 10);
        e.preventDefault();
        return;
      }

      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (mode !== "library") return;
        const list = filtered;
        if (list.length === 0) return;
        const curIdx = selectedTrack
          ? list.findIndex((t) => t.path === selectedTrack.path)
          : -1;
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          curIdx < 0
            ? (delta > 0 ? 0 : list.length - 1)
            : Math.max(0, Math.min(list.length - 1, curIdx + delta));
        if (nextIdx !== curIdx) {
          setSelectedTrack(list[nextIdx]);
          setScrollSelectionSignal((s) => s + 1);
        }
        e.preventDefault();
        return;
      }

      if (e.key === "Enter") {
        if (mode !== "library") return;
        if (!selectedTrack) return;
        void audioPlay(selectedTrack.path);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedTrack, filtered, mode]);

  // "No active drive" empty state — catches both the explicit
  // getDb() throw ("No active drive...") and the SQLite "unable to
  // open database file" that happens when active-drive.json points
  // at a path that no longer exists. Either way the right move is:
  // surface the wizard, not a stack trace.
  const isNoDriveError =
    !!error &&
    (/no active drive/i.test(error) ||
      /unable to open database file/i.test(error));

  if (isNoDriveError) {
    // Returning user (active-drive.json points at a known drive that's
    // just not currently accessible) vs first-timer (no active drive
    // recorded at all). The boot's drive-identity probe populates
    // `drivePath`/`driveLabel` independently of track loading, so
    // those are non-empty exactly when there's a previously-set drive.
    const returning = !!(drivePath || driveLabel);
    const targetName = drivePath
      ? drivePath.split("/").filter(Boolean).pop() ?? drivePath
      : driveLabel || "your drive";
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[var(--color-bg)]">
        <div className="max-w-md text-center px-8">
          <div className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)] mb-3">
            {returning ? "Drive not connected" : "Welcome to TagDeck"}
          </div>
          <h1
            className="text-[var(--color-text)] tracking-tight mb-3"
            style={{ fontFamily: "var(--font-display)", fontSize: "32px", lineHeight: 1 }}
          >
            {returning ? `Plug in ${targetName}` : "Point me at a drive"}
          </h1>
          <p className="text-[13px] text-[var(--color-text-quiet)] mb-6">
            {returning
              ? "Your library lives on this drive. Connect it and the library loads automatically — TagDeck retries on focus."
              : "TagDeck keeps its catalog on the drive itself — pick the volume that holds your music and we'll scan it from there."}
          </p>
          <div className="flex items-center justify-center gap-2">
            <button
              onClick={() => setLoadAttempt((n) => n + 1)}
              className="px-4 py-2.5 rounded-md font-semibold
                         text-[11px] tracking-[0.22em] uppercase
                         border border-[var(--color-border)]
                         text-[var(--color-text-quiet)]
                         hover:text-[var(--color-text)]
                         hover:border-[var(--color-accent-quiet)]
                         transition"
            >
              Try again
            </button>
            <button
              onClick={() => setAddDriveOpen(true)}
              className="px-5 py-2.5 rounded-md font-semibold
                         text-[11px] tracking-[0.22em] uppercase
                         bg-[var(--color-accent)] text-[var(--color-bg)]
                         hover:brightness-110 transition"
            >
              {returning ? "Use a different drive" : "Add a Drive"}
            </button>
          </div>
        </div>
        <AddDriveWizard
          open={addDriveOpen}
          defaultDrivePath="/Volumes"
          onClose={() => setAddDriveOpen(false)}
          onConfirm={handleAddDriveConfirm}
          pullCovers={pullCovers}
          onPullCoversChange={setPullCovers}
        />
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-screen w-screen flex items-center justify-center px-12 bg-[var(--color-bg)]">
        <div className="max-w-2xl p-6 rounded-lg border border-red-900/40 bg-red-950/30 text-red-300 text-sm font-mono">
          {error}
        </div>
      </div>
    );
  }

  if (!tracks) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[var(--color-bg)]">
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3 }}
          className="text-[var(--color-text-dim)] text-sm"
        >
          Opening library…
        </motion.div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--color-bg)] overflow-hidden relative">
      {legacyMigration && (
        <MigrationBanner
          legacyUuid={legacyMigration.legacyUuid}
          targetDrivePath={legacyMigration.targetDrivePath}
          onMigrate={handleMigrate}
          onDismiss={handleMigrationDismiss}
        />
      )}
      {readOnly && (
        <div
          className="shrink-0 px-5 py-2 text-[11px] tracking-[0.18em] uppercase
                     font-semibold border-b border-[var(--color-border)]
                     bg-[rgba(var(--color-accent-rgb),0.10)]
                     text-[var(--color-accent)] flex items-center gap-3"
        >
          <span className="opacity-80">Read-only</span>
          <span className="text-[var(--color-text-quiet)] tracking-normal normal-case font-normal">
            Drive isn't connected. Browsing the cached library — plug in{" "}
            <strong className="text-[var(--color-text)]">{driveLabel || "your drive"}</strong>{" "}
            to edit or preview audio.
          </span>
          <button
            onClick={() => setLoadAttempt((n) => n + 1)}
            className="ml-auto px-2.5 py-1 rounded-md
                       border border-[var(--color-accent-quiet)]
                       text-[10px] tracking-[0.22em] uppercase
                       text-[var(--color-accent)]
                       hover:bg-[rgba(var(--color-accent-rgb),0.14)]
                       transition-colors"
          >
            Try again
          </button>
        </div>
      )}
      <TopBar
        driveLabel={driveLabel}
        trackCount={filtered.length}
        selectedFolderName={
          selectedFolderPath
            ? selectedFolderPath.split("/").pop() ?? null
            : null
        }
        isOpen={driveDropdownOpen}
        onClick={() => setDriveDropdownOpen((v) => !v)}
        mode={mode}
        onModeChange={setMode}
        onOpenHistory={() => setHistoryOpen(true)}
      />

      {/* Workflow bar belongs to the Scrape flow only. The top-level Crates
          pill is a destination (no bar) — see the Crates render below. */}
      {mode === "scrape" && (
        <WorkflowBar
          current={workflowStep}
          onChange={(step) => {
            setMode("scrape");
            setWorkflowStep(step);
          }}
        />
      )}
      <DriveFolderDropdown
        open={driveDropdownOpen}
        onClose={() => setDriveDropdownOpen(false)}
        driveLabel={driveLabel}
        totalTracks={tracks.length}
        tracks={tracks}
        selectedFolderPath={selectedFolderPath}
        onSelectFolder={setSelectedFolderPath}
        onDriveSwitch={async (idOrPath) => {
          // Persist + drop the cached DB handle, then re-pull the
          // library + drive label so the UI reflects the new drive.
          // We clear the folder filter because folder paths from the
          // old drive likely don't match. `idOrPath` accepts either a
          // new-style drive path (`/Volumes/X`) or a legacy uuid.
          setDriveDropdownOpen(false);
          setSelectedFolderPath(null);
          setTracks(null);
          try {
            await switchActiveDrive(idOrPath);
            resetTagsDbCache();
            resetBulkEditDbCache();
            resetEditHistoryDbCache();
            const started = performance.now();
            const [rows, label, active] = await Promise.all([
              loadAllTracks(),
              getActiveDriveLabel(),
              getActiveDrive(),
            ]);
            setLoadMs(Math.round(performance.now() - started));
            setTracks(rows);
            setDriveLabel(label);
            setDrivePath(active.path);
          } catch (e) {
            setError(String(e));
          }
        }}
      />

      {mode === "library" && (
        <>
          <LibraryHeader
            totalTracks={tracks.length}
            folders={folders}
            compact={compact}
            onRescanAll={handleRescanAll}
            onRescanFolder={handleRescanFolder}
            onRemoveFolder={handleRemoveFolder}
            onResetLibrary={handleResetLibrary}
            onAddFolder={handleAddFolder}
            onAddDrive={() => setAddDriveOpen(true)}
            onImportSerato={() => setSeratoWizardOpen(true)}
            onToggleFolder={handleToggleFolder}
            pullCovers={pullCovers}
            onPullCoversChange={setPullCovers}
            scanBanner={scanBanner}
            onCancelScan={() => void cancelScan()}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          <SearchBar
            query={query}
            onQueryChange={setQuery}
            filters={filters}
            onFiltersChange={setFilters}
            matchingCount={filtered.length}
            totalCount={tracks.length}
            tracks={tracks}
            onSaveAsCrate={
              drivePath && filtered.length > 0
                ? () => setSaveCrateOpen(true)
                : undefined
            }
          />

          <ViewTransition disabled className="flex-1 flex flex-col overflow-hidden">
            <div className="flex-1 overflow-hidden min-h-0 min-w-0">
              <LibraryTable
                tracks={filtered}
                selectedPath={selectedTrack?.path ?? null}
                onSelect={setSelectedTrack}
                query={query}
                flashFirstRow={flashCounter}
                onToast={flashAppToast}
                onMutated={reloadTracks}
                cratesForPath={cratesForPath}
                scrollSelectionSignal={scrollSelectionSignal}
              />
            </div>
            {/* When the inspector is popped out, its own macOS window owns
                the UI — don't render the inline panel here. */}
            {inspectorPosition !== "popout" && (
              <Inspector
                track={selectedTrack}
                onClose={() => setSelectedTrack(null)}
                onEdited={reloadTracks}
                position="bottom"
                onPopOut={popOutInspector}
              />
            )}
          </ViewTransition>
        </>
      )}

      {mode === "scrape" && workflowStep === "scrape" && (
        <ViewTransition className="flex-1 overflow-hidden">
          <ScrapeView
            playlist={scrapedPlaylist}
            lastInput={scrapeInput}
            onPlaylistChange={(pl, input) => {
              setScrapedPlaylist(pl);
              setScrapeInput(input);
            }}
            onContinueToMatch={() => setWorkflowStep("match")}
            onGoToInspiration={() => setMode("inspiration")}
          />
        </ViewTransition>
      )}

      {mode === "scrape" && workflowStep === "match" && (
        <ViewTransition className="flex-1 overflow-hidden">
          <MatchView
            library={tracks}
            sources={
              scrapedPlaylist?.tracks.map((t) => ({
                artist: t.artist,
                title: t.title,
                duration_ms: t.duration_ms,
              })) ?? null
            }
            playlistName={scrapedPlaylist?.name}
            onBackToScrape={() => setWorkflowStep("scrape")}
            onContinueToMix={(results) => {
              setMatchResults(results);
              setWorkflowStep("mix");
            }}
            onFindInLibrary={(q) => {
              setQuery(q);
              setMode("library");
              setFlashCounter((n) => n + 1);
            }}
          />
        </ViewTransition>
      )}

      {mode === "scrape" && workflowStep === "mix" && (
        <ViewTransition className="flex-1 overflow-hidden">
          <MixView
            tracks={mixTracksFromResults(matchResults)}
            missing={matchResults
              .filter((r) => r.chosen.length === 0)
              .map((r) => ({
                artist: r.spotify_track.artist ?? "",
                title: r.spotify_track.title ?? "",
              }))}
            onBackToMatch={() => setWorkflowStep("match")}
            onContinueToCrates={(arrangement) => {
              setMixArrangement(arrangement);
              setMode("crates");
            }}
          />
        </ViewTransition>
      )}

      {mode === "analytics" && (
        <ViewTransition className="flex-1 overflow-hidden">
          <AnalyticsView
            library={tracks}
            onImportHistory={handleImportHistory}
            onFlushEdits={handleFlushEdits}
            onOpenRatingWalkthrough={() => setRatingOpen(true)}
            onOpenEvents={() => setEventsOpen(true)}
            onOpenReports={() => setReportsOpen(true)}
          />
        </ViewTransition>
      )}

      {mode === "duplicates" && (
        <ViewTransition className="flex-1 overflow-hidden">
          <DuplicatesView
            library={tracks}
            onClose={() => setMode("library")}
            onFindInLibrary={(q) => {
              setQuery(q);
              setMode("library");
              setFlashCounter((n) => n + 1);
            }}
          />
        </ViewTransition>
      )}

      {mode === "inspiration" && (
        <ViewTransition className="flex-1 overflow-hidden">
          <InspirationView
            onPickPlaylist={(playlist) => {
              // Seed Scrape with the picked playlist and jump there.
              // Two shapes:
              //   - Spotify playlist → URL into scrape input; the
              //     auto-scrape effect there hits the API.
              //   - setlist.fm setlist (id prefix `setlistfm:`) → no
              //     fetchable URL, but we have the tracklist baked in.
              //     Format as "Artist — Title" lines so Scrape's
              //     pasted-list path handles it.
              const isLocalSourcePlaylist =
                playlist.id.startsWith("setlistfm:") ||
                playlist.id.startsWith("your-floor:") ||
                playlist.id.startsWith("mixcloud:") ||
                playlist.id.startsWith("billboard:") ||
                playlist.id.startsWith("apple-music:");
              if (
                isLocalSourcePlaylist &&
                playlist.tracks &&
                playlist.tracks.length > 0
              ) {
                const lines = [
                  playlist.name,
                  ...playlist.tracks.map(
                    (t) => `${t.artist} — ${t.title}`,
                  ),
                ];
                setScrapeInput(lines.join("\n"));
              } else {
                setScrapeInput(playlist.spotify_url);
              }
              setMode("scrape");
              setWorkflowStep("scrape");
            }}
            filterTag={inspirationTag}
            onFilterChange={setInspirationTag}
            library={tracks}
            playingMixcloud={playingMixcloud}
            onPlayMixcloud={setPlayingMixcloud}
          />
        </ViewTransition>
      )}

      {mode === "drives" && (
        <ViewTransition className="flex-1 overflow-hidden">
          <DrivesView
            driveLabel={driveLabel}
            trackCount={tracks.length}
            refreshKey={drivesRefreshKey}
            onSwitchDrive={() => setDriveDropdownOpen(true)}
            onCloneSync={() => setDriveToolsOpen(true)}
            onBackup={handleBackupLibrary}
            onInitDrive={handleInitSeratoDrive}
            onImportHistory={handleImportHistory}
            onReimportSerato={handleReimportSerato}
            reimportDisabled={readOnly}
          />
        </ViewTransition>
      )}

      {/* Crates renders for the top-level destination (mode=crates, no
          workflow bar) AND as the final step of the Scrape flow
          (mode=scrape + step=crates, bar visible). Same view, two contexts. */}
      {(mode === "crates" ||
        (mode === "scrape" && workflowStep === "crates")) && (
        <ViewTransition className="flex-1 overflow-hidden relative">
          <CratesView
            currentResults={
              mixArrangement
                ? reorderResultsByMixArrangement(matchResults, mixArrangement.order)
                : matchResults
            }
            currentArrangement={mixArrangement ?? undefined}
            currentName={scrapedPlaylist?.name}
            drivePath={drivePath ?? `/Volumes/${driveLabel}`}
            library={tracks}
            onBackToMix={() => {
              setMode("scrape");
              setWorkflowStep("mix");
            }}
            onExportManifest={(t, name) => {
              setManifestImportJson(null);
              setManifestExport({ tracks: t, name });
              setManifestOpen(true);
            }}
          />
        </ViewTransition>
      )}

      <footer className="px-6 py-2 text-[10px] tracking-[0.22em] uppercase
                         text-[var(--color-text-dim)] border-t border-[var(--color-border)]
                         flex items-center justify-between">
        <span>Tauri · React · Tailwind 4 · Day 3</span>
        <div className="flex items-center gap-4">
          <button
            onClick={handleFlushEdits}
            className="flex items-center gap-1.5 hover:text-[var(--color-text)]
                       transition-colors"
            title="Flush pending tag edits to ID3 files"
          >
            <span className="text-[var(--color-accent)]">⇡</span>
            Sync edits
          </button>
          <button
            onClick={() => setPaletteOpen(true)}
            className="flex items-center gap-1.5 hover:text-[var(--color-text)]
                       transition-colors"
          >
            <kbd className="px-1 py-[1px] rounded border border-[var(--color-border)]
                            text-[9px] tracking-[0.1em] font-semibold">⌘K</kbd>
            Commands
          </button>
          <span className="tabular">loaded in {loadMs}ms</span>
        </div>
      </footer>

      {/* Global ephemeral toast for long-running operation status. */}
      {appToast && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          className="fixed bottom-10 left-1/2 -translate-x-1/2 z-40
                     px-4 py-2.5 rounded-md
                     bg-[var(--color-surface-hi)] border border-[var(--color-accent-quiet)]
                     text-[12px] text-[var(--color-text)]
                     shadow-2xl max-w-[680px] truncate"
        >
          {appToast}
        </motion.div>
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />

      <SaveAsCrateModal
        open={saveCrateOpen}
        onClose={() => setSaveCrateOpen(false)}
        tracks={filtered}
        filters={filters}
        query={query}
        drivePath={drivePath}
        filterChips={filterChips}
        onToast={flashAppToast}
      />

      <AddDriveWizard
        open={addDriveOpen}
        defaultDrivePath={
          drivePath ?? (driveLabel ? `/Volumes/${driveLabel}` : "/Volumes")
        }
        onClose={() => setAddDriveOpen(false)}
        onConfirm={handleAddDriveConfirm}
        pullCovers={pullCovers}
        onPullCoversChange={setPullCovers}
      />

      <SeratoImportWizard
        open={seratoWizardOpen}
        onClose={() => setSeratoWizardOpen(false)}
        onImported={async (r) => {
          // Refresh tracks so the new crate_count column reads through
          // the freshly-populated serato_enrichment / membership tables.
          try {
            const rows = await loadAllTracks();
            setTracks(rows);
          } catch {
            /* best-effort — the explicit Done click closes the modal anyway */
          }
          flashAppToast(
            `Serato library imported · ${r.crates_imported.toLocaleString()} crates · ${r.assets_resolved.toLocaleString()} / ${r.assets_imported.toLocaleString()} tracks matched`,
            7000,
          );
        }}
      />

      <RatingWalkthroughModal
        open={ratingOpen}
        onClose={() => setRatingOpen(false)}
      />

      <EventsManager
        open={eventsOpen}
        onClose={() => setEventsOpen(false)}
      />

      <ReportsModal
        open={reportsOpen}
        onClose={() => setReportsOpen(false)}
        library={tracks}
      />

      <ManifestModal
        open={manifestOpen}
        onClose={() => {
          setManifestOpen(false);
          setManifestImportJson(null);
          setManifestExport(null);
        }}
        library={tracks}
        initialImportJson={manifestImportJson}
        exportFromTracks={manifestExport}
      />

      <CommunityModal
        open={communityOpen}
        onClose={() => setCommunityOpen(false)}
        onImportManifest={(json) => {
          setManifestImportJson(json);
          setManifestOpen(true);
        }}
      />

      <DriveToolsModal
        open={driveToolsOpen}
        onClose={() => setDriveToolsOpen(false)}
        defaultSource={drivePath ?? `/Volumes/${driveLabel}`}
      />

      <HistoryModal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onReverted={(summary) => {
          flashAppToast(summary);
          reloadTracks();
        }}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        currentTheme={theme}
        onThemeChange={setTheme}
        extra={[
          {
            id: "action:settings",
            label: "Settings · Spotify keys + format template",
            hint: "Edit credentials, theme, and parsing options",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              setSettingsOpen(true);
            },
          },
          {
            id: "nav:library",
            label: "Library",
            hint: "Browse your scanned music files",
            group: "navigate",
            run: () => {
              setMode("library");
              setPaletteOpen(false);
            },
          },
          {
            id: "nav:scrape",
            label: "Scrape · Playlist input",
            hint: "Step 1 of the crate workflow",
            group: "navigate",
            run: () => {
              setMode("scrape");
              setWorkflowStep("scrape");
              setPaletteOpen(false);
            },
          },
          {
            id: "nav:match",
            label: "Match · Source ↔ library",
            hint: "Step 2 of the crate workflow",
            group: "navigate",
            run: () => {
              setMode("scrape");
              setWorkflowStep("match");
              setPaletteOpen(false);
            },
          },
          {
            id: "nav:mix",
            label: "Mix · Arrange tracks",
            hint: "Step 3 of the crate workflow",
            group: "navigate",
            run: () => {
              setMode("scrape");
              setWorkflowStep("mix");
              setPaletteOpen(false);
            },
          },
          {
            id: "nav:inspiration",
            label: "Inspiration · Curated playlists",
            hint: "Browse hand-picked starting points",
            group: "navigate",
            run: () => {
              setMode("inspiration");
              setPaletteOpen(false);
            },
          },
          {
            id: "nav:crates",
            label: "Crates · Save + publish",
            hint: "Library of saved crates + live Serato",
            group: "navigate",
            run: () => {
              setMode("crates");
              setPaletteOpen(false);
            },
          },
          {
            id: "nav:duplicates",
            label: "Duplicates · Find duplicates",
            hint: "Scan library for likely duplicate tracks",
            group: "navigate",
            run: () => {
              setMode("duplicates");
              setPaletteOpen(false);
            },
          },
          {
            id: "nav:drives",
            label: "Drives · backup, clone, sync, prep",
            hint: "Drive + data tools in one place",
            group: "navigate",
            run: () => {
              setMode("drives");
              setPaletteOpen(false);
            },
          },
          {
            id: "action:rating-walkthrough",
            label: "Rate recent plays",
            hint: "Walk through last gig's tracks and rate 1–5",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              setRatingOpen(true);
            },
          },
          {
            id: "action:events",
            label: "Manage events",
            hint: "Tag gig dates with type (wedding / club / corporate / …)",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              setEventsOpen(true);
            },
          },
          {
            id: "action:reports",
            label: "Reports · CSV export",
            hint: "Top played / top rated / by event / library health / etc.",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              setReportsOpen(true);
            },
          },
          {
            id: "action:backup-library",
            label: "Backup library",
            hint: "Snapshot library.db (keeps last 10 in ~/Library/.../backups/)",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              handleBackupLibrary();
            },
          },
          {
            id: "action:manifest",
            label: "Import / export crate manifest",
            hint: "Paste a shared manifest JSON or build one to share",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              setManifestOpen(true);
            },
          },
          {
            id: "action:history",
            label: "Edit history · view & undo changes",
            hint: "Every bulk edit, autofill, and rename — revertable",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              setHistoryOpen(true);
            },
          },
          {
            id: "action:community",
            label: "Browse community crates",
            hint: "Featured + followed shared crates — fetch and import",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              setCommunityOpen(true);
            },
          },
          {
            id: "action:init-serato-drive",
            label: "Init blank drive for Serato",
            hint: "Creates _Serato_/Subcrates + Music Library on a new drive",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              handleInitSeratoDrive();
            },
          },
          {
            id: "action:drive-tools",
            label: "Drive tools · clone / sync",
            hint: "Back up or mirror a drive with rsync (dry-run first)",
            group: "action",
            run: () => {
              setPaletteOpen(false);
              setDriveToolsOpen(true);
            },
          },
          {
            id: "nav:analytics",
            label: "Analytics · Library insights",
            hint: "Genre / decade / key / BPM distribution",
            group: "navigate",
            run: () => {
              setMode("analytics");
              setPaletteOpen(false);
            },
          },
        ]}
      />

      {/* Slide-up "now playing" strip — pinned to the bottom of the
          app shell. Hidden when no track has been previewed yet. */}
      <NowPlayingBar tracks={tracks} />

      {/* Persistent Mixcloud player — survives modal close + nav so the
          user can keep listening to a mix while doing other work. */}
      <MixcloudPlayerBar
        playing={playingMixcloud}
        onClose={() => setPlayingMixcloud(null)}
      />
    </div>
  );
}

/** Flatten MatchResult[] → MixViewTrack[] of the user's picked candidates,
 * preserving the playlist's source order. Skips groups with no picks. */
function mixTracksFromResults(results: MatchResult[]): MixViewTrack[] {
  const out: MixViewTrack[] = [];
  for (const r of results) {
    for (const c of r.chosen) {
      out.push({
        path: c.path,
        artist: c.artist || "",
        title: c.title || c.filename || "",
        filename: c.filename,
        bpm: c.bpm ?? null,
        key: c.key ?? null,
        energy: c.energy ?? null,
        duration: c.duration ?? null,
        crate_count: c.crate_count ?? 0,
      });
    }
  }
  return out;
}

/** Rebuild MatchResult[] in Mix-view order so writes (M3U + .crate)
 *  iterate tracks in the order the user arranged. Each output result has
 *  exactly one chosen item — we lose the "edit + original twin" grouping
 *  at this point because the user already decided which version goes
 *  where during Mix. */
function reorderResultsByMixArrangement(
  results: MatchResult[],
  order: number[],
): MatchResult[] {
  const flat: Array<{ source: number; choiceIdx: number }> = [];
  results.forEach((r, ri) => {
    r.chosen.forEach((_c, ci) => flat.push({ source: ri, choiceIdx: ci }));
  });
  const out: MatchResult[] = [];
  for (const idx of order) {
    const f = flat[idx];
    if (!f) continue;
    const src = results[f.source];
    out.push({ ...src, chosen: [src.chosen[f.choiceIdx]] });
  }
  return out;
}

// ─── Inspector pop-out page ────────────────────────────────────────────────
// Rendered when the URL hash is `#inspector` — meaning this React mount
// is the secondary Tauri window, not the main app. Listens for the current
// track on a BroadcastChannel, renders only the Inspector body, and on
// close/redock sends a message back so the main app can clean up.
function InspectorPopoutPage() {
  const [track, setTrack] = useState<Track | null>(null);

  // Subscribe + announce ready (main window will respond with current track).
  useEffect(() => {
    const ch = openPopoutChannel((msg) => {
      if (msg.kind === "track") setTrack(msg.track);
    });
    // Give the main window's listener a tick to wire up before we ping.
    const id = setTimeout(() => {
      broadcastPopout({ kind: "popout-ready" });
    }, 50);
    // If the user closes this window directly, let main know so it can
    // restore its dock state.
    const onUnload = () => broadcastPopout({ kind: "popout-closed" });
    window.addEventListener("beforeunload", onUnload);
    return () => {
      clearTimeout(id);
      window.removeEventListener("beforeunload", onUnload);
      ch.close();
    };
  }, []);

  const onClose = async () => {
    broadcastPopout({ kind: "popout-closed" });
    // `window.close()` is a no-op inside a Tauri webview — the host has
    // to close the OS window via the WebviewWindow API.
    try {
      const { getCurrentWebviewWindow } = await import(
        "@tauri-apps/api/webviewWindow"
      );
      await getCurrentWebviewWindow().close();
    } catch {
      /* fall back to a hard reload-to-empty if the close call fails */
      window.close();
    }
  };
  // Inside the popout, "dock toggle" means "re-dock back into the main
  // window's bottom bar."
  const onRedock = () => broadcastPopout({ kind: "redock" });
  const onEdited = () => broadcastPopout({ kind: "edited" });

  if (!track) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[var(--color-bg)] text-[var(--color-text-dim)] text-[12px] italic">
        Pick a track in the main window to inspect it here.
      </div>
    );
  }
  return (
    <div className="h-screen w-screen bg-[var(--color-bg)]">
      {/* `decorations: false` on the popout — no traffic lights, no
          title bar, no border. The Inspector header is the entire
          chrome; `draggableHeader` makes it a Tauri drag-region (deep),
          and the in-header X button calls the WebviewWindow close API
          since `window.close()` is a no-op inside Tauri. */}
      <Inspector
        track={track}
        onClose={onClose}
        onEdited={onEdited}
        position="right"
        onTogglePosition={onRedock}
        draggableHeader
      />
    </div>
  );
}

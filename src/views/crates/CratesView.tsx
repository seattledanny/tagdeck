/**
 * Crates view — fourth step of the workflow. CrateScrape crates on the left,
 * live Serato crates on the right (from location.sqlite), detail panel in
 * the middle for the selected CrateScrape crate.
 *
 * Actions available on a CrateScrape crate:
 *   - Save (persists order/locks/target-name/results to JSON saved-list)
 *   - Publish to Serato (writes the .crate binary; refuses to overwrite)
 *   - Export M3U (writes <drive>/Playlists/<name>.m3u)
 *   - Link to a Serato crate (associates this list with a live Serato crate
 *     so future syncs know which one to update)
 */
import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  Disc,
  Download,
  DownloadCloud,
  FileMusic,
  FolderTree,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  Save,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { MatchResult } from "../../lib/match";
import {
  createSavedList,
  deleteSavedList,
  listSavedLists,
  saveSavedList,
  type SavedList,
} from "../../lib/saved-lists";
import { writeCrate, writeCrateSandbox } from "../../lib/crate-writer";
import { writeM3U } from "../../lib/m3u-writer";
import { loadCrates, type SeratoCrate } from "../../lib/serato-reader";
import type { Track } from "../../lib/db";
import {
  defaultOpForField,
  describeRule,
  evaluateRuleSet,
  isValidOp,
  type Rule,
  type RuleSet,
  type SmartField,
  type SmartOp,
} from "../../lib/smart-crate";

type Props = {
  /** The currently-active workflow's MatchResults (from Match→Mix). When set,
   * the view offers a "Save current workflow as a new crate" tile at the
   * top of the CrateScrape list. Already reordered to the Mix-view's
   * arrangement when one is available. */
  currentResults: MatchResult[];
  /** Mix-view arrangement (order + locks) — persisted to the SavedList so
   * the user can reopen and pick up where they left off. */
  currentArrangement?: { order: number[]; locks: number[] };
  currentName?: string;
  drivePath: string;
  /** The active drive's track library — used by Pull-from-Serato to
   * resolve Serato portable_ids back to full library Tracks. */
  library?: Track[];
  onBackToMix?: () => void;
  /** Open the manifest export modal pre-loaded with a crate's tracks. */
  onExportManifest?: (tracks: Track[], name: string) => void;
};

/** For smart crates that only carry `selectedPaths`, fabricate the minimal
 *  MatchResult[] the .crate/M3U writers need so publish/export can reuse
 *  the existing pipeline. Each chosen entry has score=100 (synthetic). */
function synthesizeResultsFromPaths(
  paths: string[],
  library: Track[],
): MatchResult[] {
  const byPath = new Map<string, Track>();
  for (const t of library) byPath.set(t.path, t);
  const out: MatchResult[] = [];
  for (const p of paths) {
    const t = byPath.get(p);
    if (!t) continue;
    out.push({
      spotify_track: { artist: t.artist, title: t.title },
      candidates: [],
      chosen: [
        {
          ...t,
          score: 100,
          variant: {
            edit: !!t.variant_edit,
            qh: false,
            short: false,
            long: false,
            remix: !!t.variant_remix,
            transition: false,
            clean: !!t.variant_clean,
            dirty: !!t.variant_dirty,
            intro: !!t.variant_intro,
            tag: false,
          },
        },
      ],
      note: "single match",
      best_guess: [],
    });
  }
  return out;
}

export function CratesView({
  currentResults,
  currentArrangement,
  currentName,
  drivePath,
  library = [],
  onBackToMix,
  onExportManifest,
}: Props) {
  const [savedLists, setSavedLists] = useState<SavedList[]>([]);
  const [seratoCrates, setSeratoCrates] = useState<SeratoCrate[]>([]);
  const [seratoAvailable, setSeratoAvailable] = useState<boolean | null>(null);
  const [catchallName, setCatchallName] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [seratoSelectedId, setSeratoSelectedId] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [draftName, setDraftName] = useState(currentName ?? "Untitled Crate");
  /** When non-null, the inline smart-crate builder is open. */
  const [smartBuilder, setSmartBuilder] = useState<{
    name: string;
    ruleSet: RuleSet;
  } | null>(null);

  useEffect(() => {
    setDraftName(currentName ?? "Untitled Crate");
  }, [currentName]);

  useEffect(() => {
    listSavedLists().then(setSavedLists);
  }, []);

  useEffect(() => {
    loadCrates(drivePath).then((sum) => {
      setSeratoAvailable(sum.available);
      setSeratoCrates(sum.crates);
      setCatchallName(sum.catchall_name ?? null);
    });
  }, [drivePath]);

  const selectedList = useMemo(
    () => savedLists.find((l) => l.id === selectedId) ?? null,
    [savedLists, selectedId],
  );
  const selectedSerato = useMemo(
    () =>
      seratoCrates.find((c) => c.id === seratoSelectedId) ?? null,
    [seratoCrates, seratoSelectedId],
  );

  const flashToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3200);
  };

  const saveCurrentAsNew = async () => {
    if (!currentResults || currentResults.length === 0) return;
    const chosenPaths: string[] = [];
    for (const r of currentResults) {
      for (const c of r.chosen) chosenPaths.push(c.path);
    }
    const list = await createSavedList({
      name: draftName,
      sources: currentResults.map((r) => r.spotify_track),
      results: currentResults,
      selectedPaths: chosenPaths,
      order: currentArrangement?.order,
      locks: currentArrangement?.locks,
      targetCrateName: draftName,
      seratoLinkedCrate: null,
    });
    const next = await listSavedLists();
    setSavedLists(next);
    setSelectedId(list.id);
    flashToast(`Saved “${draftName}”`);
  };

  const handleRename = async (id: string, name: string) => {
    const list = savedLists.find((l) => l.id === id);
    if (!list) return;
    const next = await saveSavedList({ ...list, name, targetCrateName: name });
    setSavedLists((prev) => prev.map((l) => (l.id === id ? next : l)));
  };

  const handleDelete = async (id: string) => {
    await deleteSavedList(id);
    setSavedLists((prev) => prev.filter((l) => l.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const handlePublish = async (list: SavedList) => {
    // Smart crates have no `results`, only `selectedPaths` → synthesize
    // minimal MatchResults from the library so the existing writer works.
    const results = list.results ?? synthesizeResultsFromPaths(
      list.selectedPaths ?? [],
      library,
    );
    if (results.length === 0) {
      flashToast("Nothing to publish — this crate has no matched tracks.");
      return;
    }
    const name = list.targetCrateName ?? list.name;
    try {
      const report = await writeCrate({
        drivePath,
        playlistName: name,
        results,
      });
      flashToast(
        `Wrote ${report.trackCount} tracks → ${name}.crate. Restart Serato to see it.`,
      );
    } catch (e) {
      // Drive not writable from sandboxed dev mode? Fall back to sandbox.
      try {
        const report = await writeCrateSandbox(name, results);
        flashToast(
          `Drive write blocked. Wrote to sandbox: ${report.output} (${report.trackCount} tracks).`,
        );
      } catch (e2) {
        flashToast(`Publish failed: ${(e2 as Error).message}`);
      }
    }
  };

  const handleExportManifest = (list: SavedList) => {
    if (!onExportManifest) return;
    const byPath = new Map<string, Track>();
    for (const t of library) byPath.set(t.path, t);
    const tracks = (list.selectedPaths ?? [])
      .map((p) => byPath.get(p))
      .filter((t): t is Track => !!t);
    if (tracks.length === 0) {
      flashToast("Nothing to export — this crate has no resolved tracks.");
      return;
    }
    onExportManifest(tracks, list.targetCrateName ?? list.name);
  };

  const handleExportM3U = async (list: SavedList) => {
    const results = list.results ?? synthesizeResultsFromPaths(
      list.selectedPaths ?? [],
      library,
    );
    if (results.length === 0) {
      flashToast("Nothing to export — this crate has no matched tracks.");
      return;
    }
    try {
      const report = await writeM3U({
        drivePath,
        playlistName: list.targetCrateName ?? list.name,
        results,
      });
      flashToast(
        `M3U written → ${report.output} (${report.matched}/${report.total} matched).`,
      );
    } catch (e) {
      flashToast(`M3U export failed: ${(e as Error).message}`);
    }
  };

  /** Import a live Serato crate into a new CrateScrape SavedList by
   * resolving each portable_id (drive-relative path) back to a full
   * library Track. Tracks that don't resolve are dropped silently —
   * a warning would be more useful but the matching tolerance is
   * already loose. */
  const handlePullFromSerato = async (sCrate: SeratoCrate) => {
    // Build a path→track lookup keyed on the drive-relative tail of
    // each library path, which is what `portable_id` contains.
    const relIndex = new Map<string, Track>();
    for (const t of library) {
      const ix = t.path.indexOf("/Volumes/");
      let rel = t.path;
      if (ix === 0) {
        // /Volumes/<DriveName>/<rest>  →  <rest>
        const after = t.path.slice("/Volumes/".length);
        const slashIdx = after.indexOf("/");
        if (slashIdx > 0) rel = after.slice(slashIdx + 1);
      }
      relIndex.set(rel.toLowerCase(), t);
    }
    const chosenPaths: string[] = [];
    const results: MatchResult[] = [];
    for (const portable of sCrate.tracks) {
      const t = relIndex.get(portable.toLowerCase());
      if (!t) continue;
      chosenPaths.push(t.path);
      results.push({
        spotify_track: { artist: t.artist, title: t.title },
        candidates: [],
        chosen: [
          {
            ...t,
            score: 100,
            variant: {
              edit: !!t.variant_edit,
              qh: false,
              short: false,
              long: false,
              remix: !!t.variant_remix,
              transition: false,
              clean: !!t.variant_clean,
              dirty: !!t.variant_dirty,
              intro: !!t.variant_intro,
              tag: false,
            },
          },
        ],
        note: "single match",
        best_guess: [],
      });
    }
    if (chosenPaths.length === 0) {
      flashToast(
        `Couldn't resolve any of ${sCrate.tracks.length} Serato paths to library tracks.`,
      );
      return;
    }
    const list = await createSavedList({
      name: sCrate.name,
      results,
      selectedPaths: chosenPaths,
      targetCrateName: sCrate.name,
      seratoLinkedCrate: sCrate.path,
    });
    setSavedLists(await listSavedLists());
    setSelectedId(list.id);
    flashToast(
      `Pulled ${chosenPaths.length}/${sCrate.tracks.length} tracks from “${sCrate.path}”.`,
    );
  };

  const openSmartBuilder = () => {
    setSmartBuilder({
      name: "Smart Crate",
      ruleSet: {
        combine: "AND",
        rules: [{ field: "bpm", op: "between", value: 118, value2: 124 }],
      },
    });
  };

  const handleSaveSmart = async () => {
    if (!smartBuilder) return;
    const { name, ruleSet } = smartBuilder;
    const matches = evaluateRuleSet(library, ruleSet);
    const list = await createSavedList({
      name,
      ruleSet,
      selectedPaths: matches.map((t) => t.path),
      targetCrateName: name,
      seratoLinkedCrate: null,
    });
    setSavedLists(await listSavedLists());
    setSelectedId(list.id);
    setSmartBuilder(null);
    flashToast(`Saved smart crate “${name}” (${matches.length} tracks).`);
  };

  const handleReevaluate = async (list: SavedList) => {
    if (!list.ruleSet) return;
    const matches = evaluateRuleSet(library, list.ruleSet);
    const next = await saveSavedList({
      ...list,
      selectedPaths: matches.map((t) => t.path),
    });
    setSavedLists((prev) => prev.map((l) => (l.id === list.id ? next : l)));
    flashToast(`Re-evaluated · ${matches.length} tracks match.`);
  };

  const handleUpdateSmartRules = async (list: SavedList, ruleSet: RuleSet) => {
    const matches = evaluateRuleSet(library, ruleSet);
    const next = await saveSavedList({
      ...list,
      ruleSet,
      selectedPaths: matches.map((t) => t.path),
    });
    setSavedLists((prev) => prev.map((l) => (l.id === list.id ? next : l)));
  };

  const handleLink = async (list: SavedList, sCrate: SeratoCrate) => {
    const next = await saveSavedList({
      ...list,
      seratoLinkedCrate: sCrate.path,
    });
    setSavedLists((prev) => prev.map((l) => (l.id === list.id ? next : l)));
    flashToast(`Linked to Serato crate “${sCrate.path}”.`);
  };

  return (
    <div className="flex flex-col h-full bg-[var(--color-bg)] overflow-hidden">
      <div className="flex-1 grid grid-cols-[280px_1fr_280px] overflow-hidden">
        {/* ── CrateScrape Crates (left) ───────────────────────────── */}
        <CrateScrapePane
          savedLists={savedLists}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onSaveCurrent={saveCurrentAsNew}
          draftName={draftName}
          onDraftNameChange={setDraftName}
          hasUnsaved={currentResults.length > 0}
          onOpenSmartBuilder={openSmartBuilder}
          smartBuilder={smartBuilder}
          onSmartBuilderChange={setSmartBuilder}
          onSmartBuilderCancel={() => setSmartBuilder(null)}
          onSmartBuilderSave={handleSaveSmart}
          library={library}
        />

        {/* ── Detail pane (middle) ────────────────────────────────── */}
        <DetailPane
          list={selectedList}
          seratoCrates={seratoCrates}
          library={library}
          onRename={handleRename}
          onDelete={handleDelete}
          onPublish={handlePublish}
          onExportM3U={handleExportM3U}
          onExportManifest={onExportManifest ? handleExportManifest : undefined}
          onLink={handleLink}
          onUnlink={async (list) => {
            const next = await saveSavedList({ ...list, seratoLinkedCrate: null });
            setSavedLists((prev) => prev.map((l) => (l.id === list.id ? next : l)));
            flashToast("Unlinked from Serato.");
          }}
          onReevaluate={handleReevaluate}
          onUpdateSmartRules={handleUpdateSmartRules}
        />

        {/* ── Serato Crates (right) ───────────────────────────────── */}
        <SeratoPane
          crates={seratoCrates}
          available={seratoAvailable}
          catchallName={catchallName}
          selectedId={seratoSelectedId}
          onSelect={setSeratoSelectedId}
          selectedSerato={selectedSerato}
          onPull={handlePullFromSerato}
        />
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between px-6 py-3
                      border-t border-[var(--color-border)] bg-[var(--color-surface)]">
        <button
          onClick={onBackToMix}
          className="flex items-center gap-2 px-3 py-1.5 rounded-md
                     border border-[var(--color-border)]
                     text-[11px] tracking-[0.18em] uppercase font-semibold
                     text-[var(--color-text-quiet)]
                     hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                     transition-colors"
        >
          <ArrowLeft size={12} />
          Mix
        </button>
        <div className="text-[11px] tracking-[0.18em] uppercase text-[var(--color-text-quiet)] tabular">
          {savedLists.length} saved · {seratoCrates.length} on serato
        </div>
        <div className="w-[80px]" />
      </div>

      {/* Toast */}
      {toast && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          className="absolute bottom-16 left-1/2 -translate-x-1/2
                     px-4 py-2.5 rounded-md
                     bg-[var(--color-surface-hi)] border border-[var(--color-accent-quiet)]
                     text-[12px] text-[var(--color-text)]
                     shadow-2xl"
        >
          {toast}
        </motion.div>
      )}
    </div>
  );
}

// ─── CrateScrape pane (left) ────────────────────────────────────────────────

function CrateScrapePane({
  savedLists,
  selectedId,
  onSelect,
  onSaveCurrent,
  draftName,
  onDraftNameChange,
  hasUnsaved,
  onOpenSmartBuilder,
  smartBuilder,
  onSmartBuilderChange,
  onSmartBuilderCancel,
  onSmartBuilderSave,
  library,
}: {
  savedLists: SavedList[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onSaveCurrent: () => void;
  draftName: string;
  onDraftNameChange: (n: string) => void;
  hasUnsaved: boolean;
  onOpenSmartBuilder: () => void;
  smartBuilder: { name: string; ruleSet: RuleSet } | null;
  onSmartBuilderChange: (s: { name: string; ruleSet: RuleSet } | null) => void;
  onSmartBuilderCancel: () => void;
  onSmartBuilderSave: () => void;
  library: Track[];
}) {
  const builderMatchCount = useMemo(
    () => (smartBuilder ? evaluateRuleSet(library, smartBuilder.ruleSet).length : 0),
    [smartBuilder, library],
  );

  return (
    <aside className="border-r border-[var(--color-border)]
                      bg-[var(--color-surface)]/30 overflow-y-auto">
      <header className="px-4 py-3 border-b border-[var(--color-border-quiet)]
                         sticky top-0 bg-[var(--color-surface)]/95 backdrop-blur z-10">
        <div className="flex items-center gap-2">
          <Layers size={14} className="text-[var(--color-accent)]" />
          <h2 className="text-[10px] tracking-[0.24em] uppercase font-semibold
                         text-[var(--color-text)]">
            TagDeck Crates
          </h2>
        </div>
        <p className="text-[10px] text-[var(--color-text-dim)] mt-1
                      tracking-[0.05em]">
          {savedLists.length} saved · published to Serato when ready
        </p>
      </header>

      {/* Save-current-workflow card */}
      {hasUnsaved && (
        <div className="p-3 border-b border-[var(--color-border-quiet)]
                        bg-[var(--color-accent)]/4">
          <div className="text-[9.5px] tracking-[0.22em] uppercase
                          text-[var(--color-accent)] font-semibold mb-2">
            Save current workflow
          </div>
          <input
            value={draftName}
            onChange={(e) => onDraftNameChange(e.target.value)}
            className="w-full bg-[var(--color-surface)] border border-[var(--color-border)]
                       rounded-md px-2.5 py-1.5 text-[12px] text-[var(--color-text)]
                       focus:outline-none focus:border-[var(--color-accent)]"
            placeholder="Crate name…"
          />
          <motion.button
            whileTap={{ scale: 0.98 }}
            onClick={onSaveCurrent}
            className="w-full mt-2 flex items-center justify-center gap-2 py-1.5 rounded-md
                       bg-[var(--color-accent)] text-[var(--color-bg)]
                       text-[10.5px] tracking-[0.22em] uppercase font-semibold
                       hover:brightness-110 transition-colors"
          >
            <Save size={11} />
            Save as new crate
          </motion.button>
        </div>
      )}

      {/* + Smart crate button (always shown, sibling to Save-current) */}
      {!smartBuilder && (
        <div className="p-3 border-b border-[var(--color-border-quiet)]">
          <motion.button
            whileTap={{ scale: 0.98 }}
            onClick={onOpenSmartBuilder}
            className="w-full flex items-center justify-center gap-2 py-1.5 rounded-md
                       border border-dashed border-[rgba(var(--color-smart-rgb),0.4)]
                       text-[10.5px] tracking-[0.22em] uppercase font-semibold
                       text-[var(--color-smart)]
                       hover:bg-[rgba(var(--color-smart-rgb),0.08)] hover:border-[rgba(var(--color-smart-rgb),0.6)]
                       transition-colors"
          >
            <Plus size={11} />
            Smart crate
          </motion.button>
        </div>
      )}

      {/* Inline smart-crate builder */}
      {smartBuilder && (
        <div className="p-3 border-b border-[var(--color-border-quiet)]
                        bg-[rgba(var(--color-smart-rgb),0.04)]">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5">
              <Sparkles size={11} className="text-[var(--color-smart)]" />
              <span className="text-[9.5px] tracking-[0.22em] uppercase
                              text-[var(--color-smart)] font-semibold">
                New Smart Crate
              </span>
            </div>
            <button
              onClick={onSmartBuilderCancel}
              className="text-[var(--color-text-dim)] hover:text-[var(--color-text)]"
              aria-label="Cancel"
            >
              <X size={12} />
            </button>
          </div>

          <input
            value={smartBuilder.name}
            onChange={(e) =>
              onSmartBuilderChange({ ...smartBuilder, name: e.target.value })
            }
            placeholder="Crate name…"
            className="w-full bg-[var(--color-surface)] border border-[var(--color-border)]
                       rounded-md px-2.5 py-1.5 text-[12px] text-[var(--color-text)]
                       focus:outline-none focus:border-[var(--color-smart)] mb-2"
          />

          <RuleBuilder
            ruleSet={smartBuilder.ruleSet}
            onChange={(rs) => onSmartBuilderChange({ ...smartBuilder, ruleSet: rs })}
          />

          <div className="mt-2 flex items-center justify-between
                          text-[10px] tracking-[0.16em] uppercase
                          text-[var(--color-text-dim)]">
            <span>Preview</span>
            <span className="tabular text-[var(--color-text)] font-semibold">
              {builderMatchCount} tracks
            </span>
          </div>

          <motion.button
            whileTap={{ scale: 0.98 }}
            disabled={!smartBuilder.name.trim()}
            onClick={onSmartBuilderSave}
            className="w-full mt-2 flex items-center justify-center gap-2 py-1.5 rounded-md
                       bg-[var(--color-smart)] text-[var(--color-bg)]
                       text-[10.5px] tracking-[0.22em] uppercase font-semibold
                       hover:brightness-110 transition-colors
                       disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Save size={11} />
            Save smart crate
          </motion.button>
        </div>
      )}

      {/* Saved list */}
      <div className="py-2">
        {savedLists.length === 0 && !hasUnsaved && (
          <div className="px-4 py-8 text-center">
            <FileMusic size={20} className="mx-auto mb-2
                                            text-[var(--color-text-dim)] opacity-50" />
            <p className="text-[11px] text-[var(--color-text-dim)]">
              No saved crates yet.
              <br />
              Build one in Scrape → Match → Mix.
            </p>
          </div>
        )}
        {savedLists.map((l) => (
          <button
            key={l.id}
            onClick={() => onSelect(l.id)}
            className={`w-full text-left px-4 py-2.5 border-l-2 transition-colors
                        ${
                          selectedId === l.id
                            ? "bg-[var(--color-accent)]/8 border-l-[var(--color-accent)]"
                            : "border-l-transparent hover:bg-[var(--color-surface-hi)]"
                        }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] text-[var(--color-text)] truncate"
                   style={{ fontFamily: "var(--font-serif)" }}>
                {l.name}
              </div>
              {l.seratoLinkedCrate && (
                <Link2 size={11} className="text-[var(--color-accent)] shrink-0" />
              )}
            </div>
            <div className="flex items-center gap-2 mt-1">
              <span
                className={`text-[8.5px] tracking-[0.2em] uppercase font-bold
                            px-1.5 py-[1px] rounded
                            ${
                              l.kind === "smart"
                                ? "bg-[rgba(var(--color-smart-rgb),0.18)] text-[var(--color-smart)]"
                                : l.kind === "matched"
                                ? "bg-[rgba(var(--color-success-rgb),0.15)] text-[var(--color-success)]"
                                : "bg-[var(--color-text-dim)]/15 text-[var(--color-text-dim)]"
                            }`}
              >
                {l.kind}
              </span>
              <span className="text-[10px] text-[var(--color-text-dim)] tabular">
                {(l.selectedPaths?.length ?? 0)} tracks
              </span>
            </div>
          </button>
        ))}
      </div>
    </aside>
  );
}

// ─── Detail pane (middle) ──────────────────────────────────────────────────

function DetailPane({
  list,
  seratoCrates,
  library,
  onRename,
  onDelete,
  onPublish,
  onExportM3U,
  onExportManifest,
  onLink,
  onUnlink,
  onReevaluate,
  onUpdateSmartRules,
}: {
  list: SavedList | null;
  seratoCrates: SeratoCrate[];
  library: Track[];
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onPublish: (list: SavedList) => void;
  onExportM3U: (list: SavedList) => void;
  onExportManifest?: (list: SavedList) => void;
  onLink: (list: SavedList, c: SeratoCrate) => void;
  onUnlink: (list: SavedList) => void;
  onReevaluate: (list: SavedList) => void;
  onUpdateSmartRules: (list: SavedList, rs: RuleSet) => void;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [editingRules, setEditingRules] = useState(false);

  // When switching between crates, drop edit mode.
  useEffect(() => {
    setEditingRules(false);
  }, [list?.id]);

  // Map paths back to Track records for the smart-crate detail track list.
  const libByPath = useMemo(() => {
    const m = new Map<string, Track>();
    for (const t of library) m.set(t.path, t);
    return m;
  }, [library]);
  const smartTracks = useMemo<Track[]>(() => {
    if (!list || list.kind !== "smart") return [];
    return (list.selectedPaths ?? [])
      .map((p) => libByPath.get(p))
      .filter((x): x is Track => !!x);
  }, [list, libByPath]);

  useEffect(() => {
    setNameDraft(list?.name ?? "");
    setRenaming(false);
  }, [list?.id, list?.name]);

  if (!list) {
    return (
      <div className="flex items-center justify-center text-[var(--color-text-dim)]">
        <div className="text-center max-w-xs">
          <Disc size={36} className="mx-auto opacity-30 mb-3" />
          <p className="text-[12px] tracking-[0.05em]">
            Select a saved crate on the left to publish to Serato, export an
            M3U, or link to a live Serato crate.
          </p>
        </div>
      </div>
    );
  }

  const matched = list.results?.filter((r) => r.chosen.length > 0).length ?? 0;
  const missing = (list.results?.length ?? 0) - matched;
  const totalTracks = list.selectedPaths?.length ?? 0;
  const isSmart = list.kind === "smart";

  return (
    <main className="overflow-y-auto px-8 py-6">
      {/* Header — name + meta */}
      <header className="mb-6 border-b border-[var(--color-border-quiet)] pb-5">
        {renaming ? (
          <div className="flex items-center gap-2">
            <input
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  onRename(list.id, nameDraft.trim() || list.name);
                  setRenaming(false);
                }
                if (e.key === "Escape") setRenaming(false);
              }}
              className="bg-[var(--color-surface)] border border-[var(--color-accent)]
                         rounded-md px-3 py-1.5 text-[20px] text-[var(--color-text)]
                         focus:outline-none flex-1"
              style={{ fontFamily: "var(--font-serif)" }}
            />
            <button
              onClick={() => {
                onRename(list.id, nameDraft.trim() || list.name);
                setRenaming(false);
              }}
              className="px-3 py-1.5 rounded-md bg-[var(--color-accent)]
                         text-[var(--color-bg)] text-[10px] tracking-[0.2em]
                         uppercase font-semibold"
            >
              Save
            </button>
          </div>
        ) : (
          <button
            onClick={() => setRenaming(true)}
            className="text-left group"
          >
            <h1 className="text-[28px] text-[var(--color-text)] leading-tight
                           group-hover:text-[var(--color-accent)] transition-colors"
                style={{ fontFamily: "var(--font-serif)" }}>
              {list.name}
            </h1>
            <p className="text-[10px] tracking-[0.18em] uppercase
                          text-[var(--color-text-dim)] mt-1">
              Click to rename
            </p>
          </button>
        )}

        {/* Meta row */}
        <div className="flex items-center gap-5 mt-4 text-[11px]
                        text-[var(--color-text-quiet)] tracking-[0.04em]">
          <span>
            <span className="text-[var(--color-text)] tabular text-[15px]
                             font-semibold mr-1.5"
                  style={{ fontFamily: "var(--font-display)" }}>
              {totalTracks}
            </span>
            tracks
          </span>
          {list.results && (
            <>
              <span>
                <span className="text-[var(--color-success)] tabular text-[15px]
                                 font-semibold mr-1.5"
                      style={{ fontFamily: "var(--font-display)" }}>
                  {matched}
                </span>
                matched
              </span>
              {missing > 0 && (
                <span>
                  <span className="text-[var(--color-error)] tabular text-[15px]
                                   font-semibold mr-1.5"
                        style={{ fontFamily: "var(--font-display)" }}>
                    {missing}
                  </span>
                  missing
                </span>
              )}
            </>
          )}
          <span className="ml-auto text-[10px] text-[var(--color-text-dim)]">
            Updated {new Date(list.updatedAt * 1000).toLocaleString()}
          </span>
        </div>

        {/* Linked Serato indicator */}
        {list.seratoLinkedCrate && (
          <div className="mt-4 flex items-center gap-2 px-3 py-2 rounded-md
                          bg-[var(--color-accent)]/8
                          border border-[var(--color-accent-quiet)]">
            <Link2 size={12} className="text-[var(--color-accent)]" />
            <span className="text-[11px] text-[var(--color-text)]">
              Linked to{" "}
              <span className="text-[var(--color-accent)] font-semibold">
                {list.seratoLinkedCrate}
              </span>
            </span>
            <button
              onClick={() => onUnlink(list)}
              className="ml-auto text-[10px] tracking-[0.18em] uppercase
                         text-[var(--color-text-dim)]
                         hover:text-[var(--color-text)] transition-colors"
            >
              Unlink
            </button>
          </div>
        )}
      </header>

      {/* Smart-crate rule chips + re-evaluate */}
      {isSmart && list.ruleSet && (
        <section className="mb-6 p-4 rounded-md border border-[rgba(var(--color-smart-rgb),0.3)]
                            bg-[rgba(var(--color-smart-rgb),0.04)]">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Sparkles size={12} className="text-[var(--color-smart)]" />
              <span className="text-[10px] tracking-[0.22em] uppercase
                              text-[var(--color-smart)] font-semibold">
                Smart rules ({list.ruleSet.combine})
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setEditingRules((v) => !v)}
                className="text-[10px] tracking-[0.18em] uppercase
                           text-[var(--color-text-dim)]
                           hover:text-[var(--color-text)] transition-colors"
              >
                {editingRules ? "Done" : "Edit"}
              </button>
              <button
                onClick={() => onReevaluate(list)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded
                           bg-[var(--color-smart)] text-[var(--color-bg)]
                           text-[10px] tracking-[0.18em] uppercase font-semibold
                           hover:brightness-110 transition-colors"
              >
                <RefreshCw size={10} />
                Re-evaluate
              </button>
            </div>
          </div>

          {editingRules ? (
            <RuleBuilder
              ruleSet={list.ruleSet}
              onChange={(rs) => onUpdateSmartRules(list, rs)}
            />
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {list.ruleSet.rules.map((r, i) => (
                <span
                  key={i}
                  className="text-[11px] px-2 py-1 rounded
                             bg-[var(--color-surface)] border border-[rgba(var(--color-smart-rgb),0.3)]
                             text-[var(--color-text)]"
                  style={{ fontFamily: "var(--font-mono)" }}
                >
                  {describeRule(r)}
                </span>
              ))}
              {list.ruleSet.rules.length === 0 && (
                <span className="text-[11px] text-[var(--color-text-dim)] italic">
                  No rules — matches every track.
                </span>
              )}
            </div>
          )}
        </section>
      )}

      {/* Actions */}
      <section className="grid grid-cols-2 gap-3 mb-8">
        <ActionTile
          icon={<Upload size={18} />}
          label="Publish to Serato"
          sub="Writes .crate to Subcrates"
          accent
          onClick={() => onPublish(list)}
        />
        <ActionTile
          icon={<Download size={18} />}
          label="Export M3U"
          sub="Writes to /Playlists"
          onClick={() => onExportM3U(list)}
        />
        {onExportManifest && (
          <ActionTile
            icon={<Share2 size={18} />}
            label="Export manifest"
            sub="Shareable .groovix.json"
            onClick={() => onExportManifest(list)}
          />
        )}
        <ActionTile
          icon={<Link2 size={18} />}
          label={list.seratoLinkedCrate ? "Re-link to Serato" : "Link to Serato crate"}
          sub="Associate with a live crate"
          onClick={() => setLinkOpen((v) => !v)}
        />
        <ActionTile
          icon={<Trash2 size={18} />}
          label="Delete crate"
          sub="Removes from TagDeck only"
          danger
          onClick={() => {
            if (confirm(`Delete "${list.name}"? This can't be undone.`)) {
              onDelete(list.id);
            }
          }}
        />
      </section>

      {linkOpen && (
        <section className="mb-8 p-4 rounded-md border border-[var(--color-border)]
                            bg-[var(--color-surface)]">
          <h3 className="text-[10px] tracking-[0.22em] uppercase font-semibold
                         text-[var(--color-text)] mb-2">
            Pick a Serato crate to link
          </h3>
          {seratoCrates.length === 0 ? (
            <p className="text-[11px] text-[var(--color-text-dim)] italic">
              No Serato crates available — drive may not have a Serato library.
            </p>
          ) : (
            <div className="max-h-48 overflow-y-auto -mx-1">
              {seratoCrates.map((c) => (
                <button
                  key={c.id}
                  onClick={() => {
                    onLink(list, c);
                    setLinkOpen(false);
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded
                             text-left text-[11.5px] text-[var(--color-text-quiet)]
                             hover:bg-[var(--color-surface-hi)]
                             hover:text-[var(--color-text)] transition-colors"
                >
                  <FolderTree size={11} className="text-[var(--color-text-dim)]" />
                  <span className="truncate">{c.path}</span>
                  <span className="ml-auto tabular text-[10px]
                                    text-[var(--color-text-dim)]">
                    {c.track_count}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Track list preview */}
      <section>
        <h3 className="text-[10px] tracking-[0.22em] uppercase font-semibold
                       text-[var(--color-text-dim)] mb-3">
          Tracks
        </h3>
        {isSmart ? (
          smartTracks.length > 0 ? (
            <div className="space-y-0.5">
              {smartTracks.map((t, i) => (
                <div
                  key={`smart-${i}-${t.path}`}
                  className="px-3 py-1.5 text-[12px] flex items-center gap-3
                             hover:bg-[var(--color-surface-low)] rounded"
                >
                  <span className="tabular text-[10px]
                                   text-[var(--color-text-dim)] w-6 text-right">
                    {i + 1}
                  </span>
                  <span className="text-[var(--color-text)] truncate"
                        style={{ fontFamily: "var(--font-serif)", fontSize: 14 }}>
                    {t.title || t.filename}
                  </span>
                  <span className="text-[10px] tracking-[0.1em] uppercase
                                   text-[var(--color-text-dim)] truncate"
                        style={{ fontFamily: "var(--font-mono)" }}>
                    {t.artist}
                  </span>
                  {t.bpm !== null && (
                    <span className="ml-auto text-[10px] tabular
                                     text-[var(--color-text-dim)]">
                      {t.bpm} BPM
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-[var(--color-text-dim)] italic">
              No tracks match these rules yet — try Re-evaluate, or relax a rule.
            </p>
          )
        ) : list.results && list.results.length > 0 ? (
          <div className="space-y-0.5">
            {list.results.flatMap((r, ri) =>
              r.chosen.length === 0
                ? [
                    <div key={`miss-${ri}`}
                         className="px-3 py-1.5 text-[12px] flex items-center gap-2">
                      <span className="text-[var(--color-error)]">⚠</span>
                      <span className="text-[var(--color-text-dim)] italic line-through">
                        {r.spotify_track.artist} — {r.spotify_track.title}
                      </span>
                    </div>,
                  ]
                : r.chosen.map((c, ci) => (
                    <div key={`${ri}-${ci}`}
                         className="px-3 py-1.5 text-[12px] flex items-center gap-3
                                    hover:bg-[var(--color-surface-low)] rounded">
                      <span className="tabular text-[10px]
                                        text-[var(--color-text-dim)] w-6 text-right">
                        {ri + 1}
                      </span>
                      <span className="text-[var(--color-text)] truncate"
                            style={{ fontFamily: "var(--font-serif)", fontSize: 14 }}>
                        {c.title}
                      </span>
                      <span className="text-[10px] tracking-[0.1em] uppercase
                                        text-[var(--color-text-dim)] truncate"
                            style={{ fontFamily: "var(--font-mono)" }}>
                        {c.artist}
                      </span>
                    </div>
                  )),
            )}
          </div>
        ) : (
          <p className="text-[11px] text-[var(--color-text-dim)] italic">
            No tracks in this crate yet.
          </p>
        )}
      </section>
    </main>
  );
}

function ActionTile({
  icon,
  label,
  sub,
  onClick,
  accent,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  sub: string;
  onClick: () => void;
  accent?: boolean;
  danger?: boolean;
}) {
  return (
    <motion.button
      whileHover={{ y: -1 }}
      whileTap={{ scale: 0.98 }}
      onClick={onClick}
      className={`flex flex-col items-start text-left p-4 rounded-md
                  border transition-colors
                  ${
                    accent
                      ? "bg-[var(--color-accent)] text-[var(--color-bg)] border-transparent hover:brightness-110"
                      : danger
                      ? "border-[var(--color-border)] text-[var(--color-error)] hover:border-[rgba(var(--color-error-rgb),0.4)] hover:bg-[rgba(var(--color-error-rgb),0.08)]"
                      : "border-[var(--color-border)] text-[var(--color-text)] hover:border-[var(--color-accent-quiet)] hover:bg-[var(--color-surface-hi)]"
                  }`}
    >
      <span className={accent ? "text-[var(--color-bg)]" : ""}>{icon}</span>
      <span className="text-[12px] tracking-[0.05em] font-semibold mt-2">{label}</span>
      <span className={`text-[10px] tracking-[0.04em] mt-0.5 ${
        accent ? "text-[var(--color-bg)]/70" : "text-[var(--color-text-dim)]"
      }`}>
        {sub}
      </span>
    </motion.button>
  );
}

// ─── Rule builder (used in left pane + detail edit-mode) ──────────────────

/** Fields the user can pick. Order = dropdown order. */
const SMART_FIELDS: { value: SmartField; label: string }[] = [
  { value: "bpm", label: "BPM" },
  { value: "key", label: "Key" },
  { value: "energy", label: "Energy" },
  { value: "year", label: "Year" },
  { value: "genre", label: "Genre" },
  { value: "artist", label: "Artist" },
  { value: "title", label: "Title" },
  { value: "album", label: "Album" },
  { value: "duration", label: "Duration (s)" },
  { value: "crate_count", label: "Crate count" },
  { value: "comment", label: "Comment" },
  { value: "variant_edit", label: "Edit (0/1)" },
  { value: "variant_remix", label: "Remix (0/1)" },
  { value: "variant_clean", label: "Clean (0/1)" },
  { value: "variant_dirty", label: "Dirty (0/1)" },
  { value: "variant_intro", label: "Intro (0/1)" },
];

const ALL_OPS: { value: SmartOp; label: string }[] = [
  { value: "eq", label: "=" },
  { value: "neq", label: "≠" },
  { value: "contains", label: "contains" },
  { value: "starts_with", label: "starts with" },
  { value: "gt", label: ">" },
  { value: "gte", label: "≥" },
  { value: "lt", label: "<" },
  { value: "lte", label: "≤" },
  { value: "between", label: "between" },
  { value: "is_set", label: "is set" },
  { value: "is_empty", label: "is empty" },
];

function RuleBuilder({
  ruleSet,
  onChange,
}: {
  ruleSet: RuleSet;
  onChange: (rs: RuleSet) => void;
}) {
  const update = (next: RuleSet) => onChange(next);

  const setRule = (i: number, patch: Partial<Rule>) => {
    const rules = ruleSet.rules.slice();
    rules[i] = { ...rules[i], ...patch };
    update({ ...ruleSet, rules });
  };

  const addRule = () => {
    update({
      ...ruleSet,
      rules: [...ruleSet.rules, { field: "bpm", op: "gte", value: 120 }],
    });
  };

  const removeRule = (i: number) => {
    update({ ...ruleSet, rules: ruleSet.rules.filter((_, j) => j !== i) });
  };

  return (
    <div className="space-y-2">
      {/* AND / OR toggle */}
      <div className="inline-flex rounded-md border border-[var(--color-border)]
                      overflow-hidden text-[10px] tracking-[0.18em] uppercase font-semibold">
        {(["AND", "OR"] as const).map((c) => (
          <button
            key={c}
            onClick={() => update({ ...ruleSet, combine: c })}
            className={`px-3 py-1 transition-colors ${
              ruleSet.combine === c
                ? "bg-[var(--color-smart)] text-[var(--color-bg)]"
                : "bg-[var(--color-surface)] text-[var(--color-text-dim)] hover:text-[var(--color-text)]"
            }`}
          >
            {c}
          </button>
        ))}
      </div>

      {/* Rules */}
      {ruleSet.rules.map((rule, i) => {
        const needsValue = rule.op !== "is_set" && rule.op !== "is_empty";
        const needsSecond = rule.op === "between";
        return (
          <div
            key={i}
            className="flex flex-wrap items-center gap-1.5
                       p-1.5 rounded border border-[var(--color-border-quiet)]
                       bg-[var(--color-surface)]/40"
          >
            <select
              value={rule.field}
              onChange={(e) => {
                const f = e.target.value as SmartField;
                const op = isValidOp(f, rule.op) ? rule.op : defaultOpForField(f);
                setRule(i, { field: f, op });
              }}
              className="bg-[var(--color-surface)] border border-[var(--color-border)]
                         rounded px-1.5 py-1 text-[11px] text-[var(--color-text)]
                         focus:outline-none focus:border-[var(--color-smart)]"
            >
              {SMART_FIELDS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>

            <select
              value={rule.op}
              onChange={(e) => setRule(i, { op: e.target.value as SmartOp })}
              className="bg-[var(--color-surface)] border border-[var(--color-border)]
                         rounded px-1.5 py-1 text-[11px] text-[var(--color-text)]
                         focus:outline-none focus:border-[var(--color-smart)]"
            >
              {ALL_OPS.filter((o) => isValidOp(rule.field, o.value)).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>

            {needsValue && (
              <input
                value={String(rule.value ?? "")}
                onChange={(e) => {
                  const raw = e.target.value;
                  // Numeric fields cast to number when input is fully numeric.
                  const asNum = Number(raw);
                  const isNumericFieldValue =
                    raw !== "" &&
                    !Number.isNaN(asNum) &&
                    [
                      "bpm",
                      "year",
                      "energy",
                      "duration",
                      "crate_count",
                      "variant_edit",
                      "variant_remix",
                      "variant_clean",
                      "variant_dirty",
                      "variant_intro",
                    ].includes(rule.field);
                  setRule(i, { value: isNumericFieldValue ? asNum : raw });
                }}
                className="bg-[var(--color-surface)] border border-[var(--color-border)]
                           rounded px-1.5 py-1 text-[11px] text-[var(--color-text)]
                           focus:outline-none focus:border-[var(--color-smart)]
                           w-20"
                placeholder="value"
              />
            )}

            {needsSecond && (
              <>
                <span className="text-[10px] text-[var(--color-text-dim)]">to</span>
                <input
                  value={String(rule.value2 ?? "")}
                  onChange={(e) => {
                    const asNum = Number(e.target.value);
                    setRule(i, {
                      value2: Number.isNaN(asNum) ? undefined : asNum,
                    });
                  }}
                  className="bg-[var(--color-surface)] border border-[var(--color-border)]
                             rounded px-1.5 py-1 text-[11px] text-[var(--color-text)]
                             focus:outline-none focus:border-[var(--color-smart)]
                             w-20"
                  placeholder="upper"
                />
              </>
            )}

            <button
              onClick={() => removeRule(i)}
              className="ml-auto text-[var(--color-text-dim)]
                         hover:text-[var(--color-error)] transition-colors"
              aria-label="Remove rule"
            >
              <X size={11} />
            </button>
          </div>
        );
      })}

      <button
        onClick={addRule}
        className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded
                   border border-dashed border-[var(--color-border)]
                   text-[10px] tracking-[0.18em] uppercase
                   text-[var(--color-text-dim)]
                   hover:text-[var(--color-text)] hover:border-[rgba(var(--color-smart-rgb),0.5)]
                   transition-colors"
      >
        <Plus size={10} />
        Add rule
      </button>
    </div>
  );
}

// ─── Serato pane (right) ───────────────────────────────────────────────────

function SeratoPane({
  crates,
  available,
  catchallName,
  selectedId,
  onSelect,
  selectedSerato,
  onPull,
}: {
  crates: SeratoCrate[];
  available: boolean | null;
  catchallName: string | null;
  selectedId: number | null;
  onSelect: (id: number) => void;
  selectedSerato: SeratoCrate | null;
  onPull: (c: SeratoCrate) => void;
}) {
  return (
    <aside className="border-l border-[var(--color-border)]
                      bg-[var(--color-surface)]/30 overflow-y-auto">
      <header className="px-4 py-3 border-b border-[var(--color-border-quiet)]
                         sticky top-0 bg-[var(--color-surface)]/95 backdrop-blur z-10">
        <div className="flex items-center gap-2">
          <FolderTree size={14} className="text-[var(--color-text-quiet)]" />
          <h2 className="text-[10px] tracking-[0.24em] uppercase font-semibold
                         text-[var(--color-text)]">
            Live Serato Crates
          </h2>
        </div>
        {available === false ? (
          <p className="text-[10px] text-[var(--color-error)] mt-1">
            Serato library not detected on this drive.
          </p>
        ) : (
          <p className="text-[10px] text-[var(--color-text-dim)] mt-1
                        tracking-[0.05em]">
            {crates.length} crates
            {catchallName ? ` · catch-all: ${catchallName}` : ""}
          </p>
        )}
      </header>

      <div className="py-2">
        {available === null ? (
          <p className="px-4 py-3 text-[11px] text-[var(--color-text-dim)] italic">
            Reading Serato library…
          </p>
        ) : crates.length === 0 ? (
          <p className="px-4 py-3 text-[11px] text-[var(--color-text-dim)] italic">
            No Serato crates found.
          </p>
        ) : (
          crates.map((c) => (
            <button
              key={c.id}
              onClick={() => onSelect(c.id)}
              className={`w-full text-left px-4 py-2 border-l-2 transition-colors
                          ${
                            selectedId === c.id
                              ? "bg-[var(--color-accent)]/8 border-l-[var(--color-accent)]"
                              : "border-l-transparent hover:bg-[var(--color-surface-hi)]"
                          }`}
            >
              <div className="text-[12px] text-[var(--color-text)] truncate"
                   style={{ fontFamily: "var(--font-serif)" }}>
                {c.path}
              </div>
              <div className="text-[10px] text-[var(--color-text-dim)] tabular mt-0.5">
                {c.track_count} tracks
              </div>
            </button>
          ))
        )}
      </div>

      {/* Selected Serato crate detail */}
      {selectedSerato && (
        <div className="px-4 py-3 border-t border-[var(--color-border-quiet)]
                        bg-[var(--color-surface)]/60">
          <motion.button
            whileTap={{ scale: 0.98 }}
            onClick={() => onPull(selectedSerato)}
            className="w-full flex items-center justify-center gap-2 mb-3 py-2 rounded-md
                       bg-[var(--color-accent)] text-[var(--color-bg)]
                       text-[10.5px] tracking-[0.22em] uppercase font-semibold
                       hover:brightness-110 transition-colors"
          >
            <DownloadCloud size={12} />
            Pull into TagDeck
          </motion.button>
          <div className="text-[10px] tracking-[0.22em] uppercase
                          text-[var(--color-text-dim)] font-semibold mb-2">
            Sample tracks
          </div>
          <div className="space-y-0.5 max-h-40 overflow-y-auto">
            {selectedSerato.tracks.slice(0, 20).map((p, i) => (
              <div key={`${selectedSerato.id}-${i}`}
                   className="text-[10.5px] text-[var(--color-text-quiet)]
                              truncate"
                   title={p}>
                {p.split("/").pop()}
              </div>
            ))}
            {selectedSerato.tracks.length > 20 && (
              <div className="text-[10px] text-[var(--color-text-dim)] italic pt-1">
                +{selectedSerato.tracks.length - 20} more…
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { useMotion } from "../../hooks/useMotion";
import {
  ArrowLeft,
  ArrowRight,
  BookmarkCheck,
  Copy,
  Pause,
  Play,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useAudioPreview } from "../../hooks/useAudioPreview";
import { MOCK_PLAYLIST, formatTrackDuration } from "../scrape/mock-playlist";
import { BpmCell } from "../../components/cells/BpmCell";
import { KeyCell } from "../../components/cells/KeyCell";
import { EnergyCell } from "../../components/cells/EnergyCell";
import {
  matchPlaylist,
  type Candidate,
  type MatchResult,
  type SourceTrack,
} from "../../lib/match";
import { classifyVariant, dominantVariant } from "../../lib/variants";
import {
  loadCustomMatches,
  lookupSync,
  saveCustomMatch,
} from "../../lib/custom-matches";
import type { Track } from "../../lib/db";

type Props = {
  library: Track[];
  /** Source tracks pasted/scraped in the Scrape step. When null, falls
   * back to MOCK_PLAYLIST so the screen is visible during dev. */
  sources?: SourceTrack[] | null;
  /** Display name for the playlist (shown in the breadcrumb + hero). */
  playlistName?: string;
  onBackToScrape?: () => void;
  onContinueToMix?: (results: MatchResult[]) => void;
  /** Sent when the user clicks "Find in Library" on a missing track or
   * a row's link. Passes a search string like "Artist Title". App.tsx
   * uses it to navigate to Library mode with the search pre-set. */
  onFindInLibrary?: (query: string) => void;
};

type ViewFilter = "all" | "missing" | "matched";
type EditFilter = "both" | "edit_only" | "original_only";

export function MatchView({
  library,
  sources,
  playlistName,
  onBackToScrape,
  onContinueToMix,
  onFindInLibrary,
}: Props) {
  const [view, setView] = useState<ViewFilter>("all");
  const [editFilter, setEditFilter] = useState<EditFilter>("both");
  const [customLoaded, setCustomLoaded] = useState(false);
  // Best-guess promotions: per source-index, the candidate path the user
  // promoted via "Use this". Used to add a synthetic candidate row + auto-
  // select it. Persisted to disk via saveCustomMatch on click so future
  // runs short-circuit through customLookup.
  const [promotions, setPromotions] = useState<Map<number, Candidate>>(new Map());

  // Load the custom-match memory once so the matcher's customLookup hits
  // it synchronously in its hot loop.
  useEffect(() => {
    loadCustomMatches()
      .then(() => setCustomLoaded(true))
      .catch(() => setCustomLoaded(true));
  }, []);

  // Source tracks — use the supplied list, or fall back to the mock
  // playlist while Spotify fetch isn't wired yet.
  const effectiveSources = useMemo<SourceTrack[]>(() => {
    if (sources && sources.length > 0) return sources;
    return MOCK_PLAYLIST.tracks.map((t) => ({
      artist: t.artist,
      title: t.title,
      duration_ms: t.duration_ms,
    }));
  }, [sources]);

  // Run the actual matcher against the real library.
  const baseResults = useMemo<MatchResult[]>(() => {
    if (!customLoaded) return [];
    return matchPlaylist(effectiveSources, library, {
      customLookup: lookupSync,
    });
  }, [effectiveSources, library, customLoaded]);

  // Merge promotions into the matcher results — a promoted best-guess
  // becomes a synthetic candidate with `is_custom_match=true` and is
  // automatically chosen.
  const results = useMemo<MatchResult[]>(() => {
    if (promotions.size === 0) return baseResults;
    return baseResults.map((r, i) => {
      const promoted = promotions.get(i);
      if (!promoted) return r;
      // De-dupe in case the user clicked promote twice.
      const candidates = r.candidates.find((c) => c.path === promoted.path)
        ? r.candidates
        : [{ ...promoted, is_custom_match: true }, ...r.candidates];
      return {
        ...r,
        candidates,
        chosen: [{ ...promoted, is_custom_match: true }],
        note: "remembered pick" as const,
      };
    });
  }, [baseResults, promotions]);

  // Per-group selection state — keyed by stable group index. Defaults
  // pulled from the matcher's `chosen` set when results refresh.
  // The "Filter · Both exist" segment ALSO drives this: clicking
  // "Edit only" / "Original only" doesn't hide rows — it re-applies a
  // check/uncheck preset across every group. Everything stays visible,
  // only the checkbox state changes.
  const [selection, setSelection] = useState<Map<number, Set<string>>>(
    new Map(),
  );
  useEffect(() => {
    const next = new Map<number, Set<string>>();
    results.forEach((r, i) => {
      const picks = new Set<string>();
      for (const c of r.chosen) {
        if (!c.path) continue;
        if (editFilter === "both") picks.add(c.path);
        else if (editFilter === "edit_only" && isEditish(c)) picks.add(c.path);
        else if (editFilter === "original_only" && !isEditish(c))
          picks.add(c.path);
      }
      next.set(i, picks);
    });
    setSelection(next);
  }, [results, editFilter]);

  const summary = useMemo(() => {
    const total = results.length;
    const missing = results.filter((r) => r.chosen.length === 0).length;
    const withEdits = results.filter(
      (r) => r.chosen.length >= 2 && r.note === "edit + original",
    ).length;
    const matched = total - missing;
    const matchedPct = total === 0 ? 0 : Math.round((matched / total) * 100);
    return { total, matched, withEdits, missing, matchedPct };
  }, [results]);

  const visibleResults = useMemo(() => {
    return results.filter((r) => {
      const isMissing = r.chosen.length === 0;
      if (view === "missing" && !isMissing) return false;
      if (view === "matched" && isMissing) return false;
      return true;
    });
  }, [results, view]);

  const toggleSelection = (groupIdx: number, path: string) => {
    setSelection((prev) => {
      const next = new Map(prev);
      const set = new Set(next.get(groupIdx) ?? []);
      if (set.has(path)) set.delete(path);
      else set.add(path);
      next.set(groupIdx, set);
      return next;
    });
  };

  // "Use this" handler — saves the pick as a custom match (so future runs
  // short-circuit through customLookup) and promotes the candidate into
  // the group's chosen set immediately.
  const handlePromoteBestGuess = async (
    groupIdx: number,
    candidate: Candidate,
  ) => {
    const src = effectiveSources[groupIdx];
    if (src) {
      try {
        await saveCustomMatch(src.artist, src.title, candidate.path);
      } catch {
        /* ignore — local persistence isn't critical for the immediate UX */
      }
    }
    setPromotions((prev) => {
      const next = new Map(prev);
      next.set(groupIdx, candidate);
      return next;
    });
    setSelection((prev) => {
      const next = new Map(prev);
      next.set(groupIdx, new Set([candidate.path]));
      return next;
    });
  };

  const handleFindInLibrary = (src: SourceTrack) => {
    const q = `${src.artist ?? ""} ${src.title ?? ""}`.trim();
    if (q) onFindInLibrary?.(q);
  };

  if (library.length === 0) {
    return (
      <div className="h-full flex items-center justify-center bg-[var(--color-bg)]">
        <div className="text-center text-[var(--color-text-dim)]">
          <p className="text-[13px] tracking-wide mb-1">Library is empty.</p>
          <p className="text-[11px]">
            Match runs against your scanned library — scan a drive first.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-[var(--color-bg)] overflow-hidden">
      <div className="px-6 py-2 border-b border-[var(--color-border)]
                      text-[10px] tracking-[0.22em] uppercase
                      text-[var(--color-text-dim)] flex items-center gap-2">
        <span>Crate</span>
        <span className="text-[var(--color-accent)]"
              style={{ fontFamily: "var(--font-serif)", fontSize: 14, letterSpacing: "0.5px" }}>
          {playlistName ?? MOCK_PLAYLIST.name}
        </span>
        <span className="ml-auto">in Match</span>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[1100px] mx-auto px-6 py-6 space-y-6">
          <HeroStatCard
            summary={summary}
            view={view}
            onViewChange={setView}
            editFilter={editFilter}
            onEditFilterChange={setEditFilter}
            onEditInScrape={onBackToScrape}
            playlistName={playlistName ?? MOCK_PLAYLIST.name}
          />

          <div className="space-y-2">
            {visibleResults.map((r, i) => {
              const groupIdx = results.indexOf(r);
              return (
                <MatchGroupCard
                  key={`${r.spotify_track.artist}-${r.spotify_track.title}-${groupIdx}`}
                  result={r}
                  selection={selection.get(groupIdx) ?? new Set()}
                  onTogglePath={(p) => toggleSelection(groupIdx, p)}
                  onPromoteBestGuess={(c) => handlePromoteBestGuess(groupIdx, c)}
                  onFindInLibrary={() => handleFindInLibrary(r.spotify_track)}
                  index={i}
                />
              );
            })}
            {visibleResults.length === 0 && (
              <div className="text-center py-12 text-[var(--color-text-dim)] text-[12px] tracking-wide">
                Nothing matches the current view filter.
              </div>
            )}
          </div>
        </div>
      </div>

      <MatchFooter
        matched={summary.matched}
        missing={summary.missing}
        onBackToScrape={onBackToScrape}
        onContinueToMix={() => {
          // Rebuild results.chosen from the user's actual selections so
          // Mix gets the user's final picks, not the matcher's auto-pick.
          const finalized: MatchResult[] = results.map((r, gi) => {
            const sel = selection.get(gi) ?? new Set<string>();
            return {
              ...r,
              chosen: r.candidates.filter((c) => sel.has(c.path)),
            };
          });
          onContinueToMix?.(finalized);
        }}
      />
    </div>
  );
}

// ─── Hero stat card ─────────────────────────────────────────────────────────

function HeroStatCard({
  summary,
  view,
  onViewChange,
  editFilter,
  onEditFilterChange,
  onEditInScrape,
  playlistName,
}: {
  summary: {
    total: number;
    matched: number;
    withEdits: number;
    missing: number;
    matchedPct: number;
  };
  view: ViewFilter;
  onViewChange: (v: ViewFilter) => void;
  editFilter: EditFilter;
  onEditFilterChange: (e: EditFilter) => void;
  onEditInScrape?: () => void;
  playlistName: string;
}) {
  return (
    <div className="rounded-lg border border-[var(--color-border)]
                    bg-[var(--color-surface)]/30 p-5 space-y-5">
      <div className="grid grid-cols-[220px_1fr] gap-6 items-center">
        <ConcentricDonut summary={summary} />

        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
                Match review
              </div>
              <h2 className="text-[var(--color-text)] leading-tight mt-1"
                  style={{ fontFamily: "var(--font-serif)", fontSize: 28 }}>
                {playlistName}
              </h2>
              <p className="text-[12.5px] text-[var(--color-text-quiet)] mt-1.5 leading-relaxed">
                {summary.matched} of {summary.total} matched · drop tracks with{" "}
                <span className="text-[var(--color-text-dim)] tabular">×</span> to skip them.
              </p>
            </div>
            <button
              onClick={onEditInScrape}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                         border border-[var(--color-border)]
                         text-[10px] tracking-[0.2em] uppercase font-semibold
                         text-[var(--color-text-quiet)]
                         hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                         transition-colors shrink-0"
            >
              <ArrowLeft size={11} />
              Edit in Scrape
            </button>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <StatTile label="Matched"    dotColor="var(--color-success)" value={summary.matched}    of={summary.total} sub="of tracks" />
            <StatTile label="With Edits" dotColor="#e8a05c" value={summary.withEdits}                       sub="edit + original" />
            <StatTile label="Missing"    dotColor="var(--color-error)" value={summary.missing}                         sub="not in your library" />
          </div>
        </div>
      </div>

      <div className="border-t border-[var(--color-border)] pt-4 space-y-2.5">
        <FilterRow label="Filter">
          <span className="text-[9.5px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mr-1.5">
            Both exist
          </span>
          <Segment<EditFilter>
            options={[
              { value: "both", label: "Both" },
              { value: "edit_only", label: "Edit only" },
              { value: "original_only", label: "Original only" },
            ]}
            value={editFilter}
            onChange={onEditFilterChange}
          />
          <span className="text-[9.5px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] ml-4 mr-1.5">
            View
          </span>
          <Segment<ViewFilter>
            options={[
              { value: "all", label: `All ${summary.total}` },
              { value: "missing", label: `Missing ${summary.missing}` },
              { value: "matched", label: `Matched ${summary.matched}` },
            ]}
            value={view}
            onChange={onViewChange}
          />
        </FilterRow>

        <FilterRow label="Copy">
          <CopyButton icon={<Copy size={11} />} label="Missing" count={summary.missing} />
          <CopyButton icon={<Copy size={11} />} label="Flagged" count={0} dim />
          <CopyButton icon={<Copy size={11} />} label="All" count={summary.total} />
        </FilterRow>
      </div>
    </div>
  );
}

function StatTile({
  label,
  dotColor,
  value,
  of,
  sub,
}: {
  label: string;
  dotColor: string;
  value: number;
  of?: number;
  sub: string;
}) {
  return (
    <div className="rounded-md border border-[var(--color-border-quiet)]
                    bg-[var(--color-surface-low)] px-4 py-3">
      <div className="flex items-center gap-1.5">
        <span style={{ color: dotColor }} className="text-[9px]">●</span>
        <span className="text-[10px] tracking-[0.22em] uppercase font-semibold"
              style={{ color: dotColor }}>
          {label}
        </span>
      </div>
      <div className="flex items-baseline gap-2 mt-1.5">
        <div className="tabular leading-none"
             style={{
               fontFamily: "var(--font-display)",
               fontSize: 32,
               color: dotColor,
             }}>
          {value}
        </div>
        {of !== undefined && (
          <div className="text-[10px] tracking-[0.18em] uppercase
                          text-[var(--color-text-dim)] tabular">
            of {of}
          </div>
        )}
      </div>
      <div className="text-[10.5px] text-[var(--color-text-quiet)] mt-1.5
                      tracking-[0.04em]">
        {sub}
      </div>
    </div>
  );
}

function FilterRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 flex-wrap">
      <div className="w-[60px] shrink-0">
        <div className="text-[10px] tracking-[0.22em] uppercase font-semibold text-[var(--color-text-quiet)]">
          {label}
        </div>
      </div>
      <div className="flex items-center gap-2 flex-wrap">{children}</div>
    </div>
  );
}

function Segment<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-md overflow-hidden border border-[var(--color-border)]">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            onClick={() => onChange(opt.value)}
            className={`px-2.5 py-1.5 text-[10px] tracking-[0.16em] uppercase font-semibold
                        transition-colors
                        ${
                          active
                            ? "bg-[var(--color-accent)] text-[var(--color-bg)]"
                            : "text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hi)]"
                        }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function CopyButton({
  icon,
  label,
  count,
  dim = false,
}: {
  icon: React.ReactNode;
  label: string;
  count: number;
  dim?: boolean;
}) {
  return (
    <button
      disabled={dim}
      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md
                  border text-[10.5px] tracking-[0.18em] uppercase font-semibold
                  transition-colors
                  ${
                    dim
                      ? "border-[var(--color-border-quiet)] text-[var(--color-text-dim)]"
                      : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]"
                  }`}
    >
      {icon}
      <span>{label}</span>
      <span className="tabular text-[var(--color-text-dim)] ml-1">{count}</span>
    </button>
  );
}

// ─── Concentric donut ───────────────────────────────────────────────────────

function ConcentricDonut({
  summary,
}: {
  summary: { total: number; matched: number; withEdits: number; missing: number; matchedPct: number };
}) {
  const m = useMotion();
  const total = Math.max(1, summary.total);
  const matchedFrac = summary.matched / total;
  const editsFrac = summary.withEdits / total;
  const missingFrac = summary.missing / total;

  return (
    <div className="flex items-center justify-center">
      <div className="relative w-[200px] h-[200px]">
        <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
          <RingArc cx={50} cy={50} r={43} stroke="var(--color-success)" frac={matchedFrac} thickness={6} />
          <RingArc cx={50} cy={50} r={35} stroke="#e8a05c" frac={editsFrac} thickness={5.5} />
          <RingArc cx={50} cy={50} r={27} stroke="var(--color-error)" frac={missingFrac} thickness={5} />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <motion.div
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={m.spring.gentle}
            className="tabular text-[var(--color-text)] leading-none"
            style={{ fontFamily: "var(--font-display)", fontSize: 44 }}
          >
            {summary.matchedPct}
            <span className="text-[24px] text-[var(--color-text-quiet)]">%</span>
          </motion.div>
          <div className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)] mt-1">
            Overall
          </div>
        </div>
      </div>
    </div>
  );
}

function RingArc({
  cx, cy, r, stroke, frac, thickness,
}: {
  cx: number; cy: number; r: number; stroke: string; frac: number; thickness: number;
}) {
  const m = useMotion();
  const circ = 2 * Math.PI * r;
  const filled = circ * Math.min(1, Math.max(0, frac));
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={stroke} strokeOpacity={0.16} strokeWidth={thickness} />
      <motion.circle
        cx={cx} cy={cy} r={r} fill="none" stroke={stroke} strokeWidth={thickness} strokeLinecap="round"
        strokeDasharray={`${filled} ${circ - filled}`}
        initial={{ strokeDasharray: `0 ${circ}` }}
        animate={{ strokeDasharray: `${filled} ${circ - filled}` }}
        transition={m.tween("cinematic")}
      />
    </>
  );
}

// ─── Match group card ───────────────────────────────────────────────────────

function MatchGroupCard({
  result,
  selection,
  onTogglePath,
  onPromoteBestGuess,
  onFindInLibrary,
  index,
}: {
  result: MatchResult;
  selection: Set<string>;
  onTogglePath: (path: string) => void;
  onPromoteBestGuess: (c: Candidate) => void;
  onFindInLibrary: () => void;
  index: number;
}) {
  // All candidates always render — the "Filter · Both exist" segment up
  // top controls *which boxes are checked*, not which rows are visible.
  // Hiding rows is the job of the "View" segment (All / Missing /
  // Matched) at the top of the screen.
  const candidates = result.candidates;
  const m = useMotion();

  // Dynamic match-note — derived live from selection + candidate set.
  const dynamicNote = useMemo(
    () => computeDynamicNote(result, selection),
    [result, selection],
  );

  const isMissing = result.candidates.length === 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...m.tween("base"), delay: Math.min(index, 8) * 0.02 }}
      className="rounded-lg border border-[var(--color-border)]
                 bg-[var(--color-surface)]/30 overflow-hidden"
    >
      <MatchGroupHeader result={result} note={dynamicNote} />

      {!isMissing && (
        <div className="grid grid-cols-[40px_40px_220px_1fr_70px_60px_60px_60px_70px_40px]
                        gap-2 px-4 py-1.5 text-[9.5px] tracking-[0.22em] uppercase
                        text-[var(--color-text-dim)] font-semibold
                        border-t border-[var(--color-border-quiet)]">
          <div />
          <div />
          <div>Artist</div>
          <div>Title</div>
          <div className="text-right">Crates</div>
          <div className="text-right">BPM</div>
          <div>Key</div>
          <div className="text-right">NRG</div>
          <div className="text-right">Length</div>
          <div />
        </div>
      )}

      {!isMissing && candidates.map((c, i) => (
        <CandidateRow
          key={`${c.path}-${i}`}
          candidate={c}
          checked={selection.has(c.path)}
          onToggle={() => onTogglePath(c.path)}
        />
      ))}

      {/* Missing track empty state — with best-guess block when present */}
      {isMissing && (
        <>
          <div className="px-4 py-4 flex items-center gap-3
                          border-t border-[var(--color-border-quiet)]">
            <span className="text-[10px] tracking-[0.22em] uppercase font-semibold"
                  style={{ color: "var(--color-error)" }}>
              No library matches
            </span>
            <span className="flex-1 text-[12px] text-[var(--color-text-quiet)]">
              Maybe it's there but tagged differently — try searching your library directly.
            </span>
            <FindInLibraryButton size="lg" onClick={onFindInLibrary} />
          </div>
          {result.best_guess.length > 0 && (
            <BestGuessBlock
              guesses={result.best_guess}
              onPromote={onPromoteBestGuess}
            />
          )}
        </>
      )}

      {!isMissing && (
        <div className="flex items-center justify-end gap-2 px-4 py-2
                        border-t border-[var(--color-border-quiet)]">
          <span className="text-[11px] text-[var(--color-text-dim)]">
            Not seeing the right one?
          </span>
          <FindInLibraryButton size="sm" onClick={onFindInLibrary} />
        </div>
      )}
    </motion.div>
  );
}

function isEditish(c: Candidate): boolean {
  const v = classifyVariant(c.filename ?? "", c.title ?? "");
  return v.edit || v.remix || v.qh || v.short;
}

// Dynamic match-note — mirrors CrateScrape's "what's checked, not what's
// auto-picked" rule.
function computeDynamicNote(
  result: MatchResult,
  selection: Set<string>,
): string {
  if (result.candidates.length === 0) return "no match";
  const picked = result.candidates.filter((c) => selection.has(c.path));
  if (picked.length === 0) return "none selected";

  // Single pick: state names match CrateScrape — "edit" / "original" /
  // "exact match" / "remembered pick".
  if (picked.length === 1) {
    const c = picked[0];
    if (c.is_custom_match) return "remembered pick";
    return isEditish(c) ? "edit" : "original";
  }
  const edits = picked.filter(isEditish).length;
  const originals = picked.length - edits;
  if (edits > 0 && originals === 0) return edits === 1 ? "edit" : `${edits} edits`;
  if (originals > 0 && edits === 0)
    return originals === 1 ? "original" : `${originals} originals`;
  if (edits === 1 && originals === 1) return "edit + original";
  return `${edits} edit / ${originals} original`;
}

function MatchGroupHeader({ result, note }: { result: MatchResult; note: string }) {
  const status = result.candidates.length === 0
    ? "missing"
    : result.note === "remembered pick"
      ? "remembered"
      : result.note === "edit + original"
        ? "edit_original"
        : "single";

  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <button
        className="w-7 h-7 rounded-full flex items-center justify-center
                   border border-[var(--color-border)]
                   text-[var(--color-text-dim)]
                   hover:text-[var(--color-error)] hover:border-[rgba(var(--color-error-rgb),0.4)]
                   transition-colors"
        title="Drop this track"
      >
        <X size={12} />
      </button>
      <div className="grid grid-cols-[1fr_1fr] gap-6 flex-1 min-w-0">
        <div className="min-w-0">
          <div className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
            Artist
          </div>
          <div className="text-[var(--color-accent)] truncate"
               style={{ fontFamily: "var(--font-serif)", fontSize: 19 }}>
            {result.spotify_track.artist || "—"}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
            Track
          </div>
          <div className="text-[var(--color-text)] truncate"
               style={{ fontFamily: "var(--font-serif)", fontSize: 19 }}>
            {result.spotify_track.title || "—"}
          </div>
        </div>
      </div>
      <StatusPill status={status} dynamicLabel={note} />
      <button
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                   border border-[var(--color-border)]
                   text-[10px] tracking-[0.2em] uppercase font-semibold
                   text-[var(--color-text-quiet)]
                   hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                   transition-colors"
      >
        <Copy size={11} />
        Copy
      </button>
    </div>
  );
}

function StatusPill({
  status,
  dynamicLabel,
}: {
  status: "remembered" | "edit_original" | "single" | "missing";
  dynamicLabel: string;
}) {
  const config: Record<typeof status, { color: string; defaultLabel: string }> = {
    remembered:    { color: "#7fd5e6", defaultLabel: "Remembered" },
    edit_original: { color: "#e8a05c", defaultLabel: "Edit + Original" },
    single:        { color: "#e8a05c", defaultLabel: "Single match" },
    missing:       { color: "var(--color-error)", defaultLabel: "Missing" },
  };
  const c = config[status];
  // The label shown is the dynamic note — what the user actually has
  // checked — falling back to the default when we don't have one.
  const label = dynamicLabel || c.defaultLabel;
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md
                 text-[10px] tracking-[0.18em] uppercase font-semibold"
      style={{ background: `${c.color}22`, color: c.color }}
    >
      <span>●</span>
      <span>{label}</span>
    </span>
  );
}

function CandidateRow({
  candidate,
  checked,
  onToggle,
}: {
  candidate: Candidate;
  checked: boolean;
  onToggle: () => void;
}) {
  const v = candidate.variant ?? classifyVariant(candidate.filename ?? "", candidate.title ?? "");
  const variant = dominantVariant(v);
  const { playingPath, isPlaying, toggle } = useAudioPreview();
  const isThisPlaying = playingPath === candidate.path && isPlaying;
  return (
    <div className="grid grid-cols-[40px_40px_220px_1fr_70px_60px_60px_60px_70px_40px]
                    gap-2 px-4 py-2 items-center
                    text-[13px] border-t border-[var(--color-border-quiet)]
                    hover:bg-[var(--color-surface)]">
      <div className="flex items-center justify-center">
        <input
          type="checkbox"
          checked={checked}
          onChange={onToggle}
          className="w-4 h-4 rounded border-[var(--color-border)]
                     bg-[var(--color-surface)] accent-[var(--color-accent)]"
        />
      </div>
      <div className="flex items-center justify-center">
        <button
          type="button"
          aria-label={isThisPlaying ? "Pause preview" : "Preview"}
          onClick={(e) => {
            e.stopPropagation();
            void toggle(candidate.path);
          }}
          className={`w-7 h-7 rounded-full border
                     flex items-center justify-center transition-colors
                     ${
                       isThisPlaying
                         ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-bg)]"
                         : "border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-bg)] hover:bg-[var(--color-accent)] hover:border-[var(--color-accent)]"
                     }`}
        >
          {isThisPlaying ? (
            <Pause size={10} fill="currentColor" />
          ) : (
            <Play size={10} fill="currentColor" />
          )}
        </button>
      </div>
      <div className="truncate text-[var(--color-text)]">{candidate.artist}</div>
      <div className="truncate text-[var(--color-text-quiet)] flex items-center gap-1.5">
        <span className="truncate">{candidate.title}</span>
        {variant && <VariantInlinePill variant={variant} />}
        {candidate.is_custom_match && (
          <span title="Remembered from your previous pick"
                className="inline-flex items-center gap-1 px-1.5 h-[18px] rounded-[5px]
                           text-[9.5px] font-bold tracking-[0.08em] uppercase leading-none"
                style={{ background: "rgba(127, 213, 230, 0.20)", color: "#7fd5e6" }}>
            <BookmarkCheck size={9} />
            <span>Remembered</span>
          </span>
        )}
      </div>
      <div className="text-right tabular text-[var(--color-text-dim)]">
        {candidate.crate_count > 0 ? <CrateBadge count={candidate.crate_count} /> : "—"}
      </div>
      <div className="text-right">
        <BpmCell bpm={candidate.bpm} />
      </div>
      <div>
        <KeyCell keyStr={candidate.key} />
      </div>
      <div className="text-right">
        <EnergyCell energy={candidate.energy} />
      </div>
      <div className="text-right tabular text-[var(--color-text-dim)] text-[12px]">
        {formatTrackDuration((candidate.duration ?? 0) * 1000)}
      </div>
      <div className="flex items-center justify-center">
        <button className="w-7 h-7 rounded-full border border-[var(--color-border)]
                           text-[var(--color-text-dim)]
                           hover:text-[var(--color-bg)] hover:bg-[var(--color-accent)] hover:border-[var(--color-accent)]
                           flex items-center justify-center transition-colors">
          <Plus size={11} />
        </button>
      </div>
    </div>
  );
}

function VariantInlinePill({
  variant,
}: {
  variant: "EDIT" | "REMIX" | "QH" | "SHORT" | "TRANSITION" | "TAG";
}) {
  const STYLE: Record<typeof variant, { bg: string; fg: string }> = {
    EDIT:       { bg: "rgba(232, 160, 92, 0.22)", fg: "#f0b478" },
    REMIX:      { bg: "rgba(153, 136, 227, 0.22)", fg: "#a99ce6" },
    QH:         { bg: "rgba(95, 206, 189, 0.22)",  fg: "#7fdac9" },
    SHORT:      { bg: "rgba(95, 196, 220, 0.20)",  fg: "#7fd5e6" },
    TRANSITION: { bg: "rgba(192, 132, 252, 0.20)", fg: "#c084fc" },
    TAG:        { bg: "rgba(255, 213, 107, 0.22)", fg: "#ffd56b" },
  };
  const s = STYLE[variant];
  return (
    <span style={{ background: s.bg, color: s.fg }}
          className="px-1.5 h-[18px] rounded-[5px] inline-flex items-center
                     text-[9.5px] font-bold tracking-[0.08em] uppercase leading-none">
      {variant}
    </span>
  );
}

function CrateBadge({ count }: { count: number }) {
  return (
    <span
      style={{ background: "rgba(95, 196, 220, 0.18)", color: "#7fd5e6" }}
      className="min-w-[20px] h-[20px] inline-flex items-center justify-center
                 px-1.5 rounded-full text-[10px] font-bold tabular"
    >
      {count}
    </span>
  );
}

function FindInLibraryButton({
  size,
  onClick,
}: {
  size: "sm" | "lg";
  onClick?: () => void;
}) {
  const isLg = size === "lg";
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-md
                  border border-[var(--color-accent-quiet)]
                  text-[var(--color-accent)]
                  hover:bg-[var(--color-accent)]/12
                  transition-colors
                  ${isLg ? "px-4 py-2 text-[11px]" : "px-2.5 py-1.5 text-[10px]"}
                  tracking-[0.18em] uppercase font-semibold`}
    >
      <Search size={isLg ? 12 : 10} />
      Find in Library
    </motion.button>
  );
}

// ─── Best-guess block (relaxed scorer fallback for missing tracks) ──────────

function BestGuessBlock({
  guesses,
  onPromote,
}: {
  guesses: Candidate[];
  onPromote: (c: Candidate) => void;
}) {
  return (
    <div className="border-t border-[var(--color-border-quiet)] bg-[var(--color-surface-low)]/50">
      <div className="px-4 py-2 flex items-baseline gap-3">
        <span className="inline-flex items-center gap-1.5 text-[10px] tracking-[0.22em] uppercase font-semibold"
              style={{ color: "#c084fc" }}>
          <Sparkles size={11} />
          Best guess
        </span>
        <span className="text-[11px] text-[var(--color-text-dim)] italic">
          Below match threshold — but closest the library has.
        </span>
      </div>
      <div className="divide-y divide-[var(--color-border-quiet)]">
        {guesses.map((g, i) => (
          <BestGuessRow
            key={`${g.path}-${i}`}
            guess={g}
            onUse={() => onPromote(g)}
          />
        ))}
      </div>
    </div>
  );
}

function BestGuessRow({ guess, onUse }: { guess: Candidate; onUse: () => void }) {
  const meta = [
    guess.bpm ? `${guess.bpm} bpm` : "",
    guess.key || "",
    guess.duration ? formatTrackDuration(guess.duration * 1000) : "",
  ].filter(Boolean).join(" · ");
  const { playingPath, isPlaying, toggle } = useAudioPreview();
  const isThisPlaying = playingPath === guess.path && isPlaying;
  return (
    <div className="grid grid-cols-[40px_1fr_70px_120px] gap-3 items-center px-4 py-2.5">
      <button
        type="button"
        aria-label={isThisPlaying ? "Pause preview" : "Preview"}
        onClick={() => void toggle(guess.path)}
        className={`w-7 h-7 rounded-full border
                   flex items-center justify-center transition-colors
                   ${
                     isThisPlaying
                       ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-bg)]"
                       : "border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-bg)] hover:bg-[var(--color-accent)] hover:border-[var(--color-accent)]"
                   }`}
      >
        {isThisPlaying ? (
          <Pause size={10} fill="currentColor" />
        ) : (
          <Play size={10} fill="currentColor" />
        )}
      </button>
      <div className="min-w-0">
        <div className="text-[13px] text-[var(--color-text)] truncate">
          <span className="font-semibold">{guess.artist || "—"}</span>
          <span className="text-[var(--color-text-dim)] mx-1.5">—</span>
          <span className="text-[var(--color-text-quiet)]">{guess.title || "—"}</span>
        </div>
        {meta && (
          <div className="text-[10.5px] text-[var(--color-text-dim)] tabular mt-0.5">
            {meta}
          </div>
        )}
      </div>
      <div className="text-right tabular text-[12px] font-bold"
           style={{ color: "#c084fc" }}>
        {guess.confidence_pct ?? Math.round(guess.score)}%
      </div>
      <div className="flex justify-end">
        <motion.button
          whileTap={{ scale: 0.97 }}
          onClick={onUse}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                     border border-[var(--color-accent-quiet)]
                     text-[var(--color-accent)]
                     hover:bg-[var(--color-accent)]/15 transition-colors
                     text-[10px] tracking-[0.18em] uppercase font-semibold"
        >
          Use this
        </motion.button>
      </div>
    </div>
  );
}

// ─── Sticky footer ──────────────────────────────────────────────────────────

function MatchFooter({
  matched,
  missing,
  onBackToScrape,
  onContinueToMix,
}: {
  matched: number;
  missing: number;
  onBackToScrape?: () => void;
  /** Called when the user clicks "Continue to Mix". The caller resolves
   * the current selection set into a finalized MatchResult[] for Mix. */
  onContinueToMix?: () => void;
}) {
  return (
    <div className="flex items-center justify-between px-6 py-3
                    border-t border-[var(--color-border)] bg-[var(--color-surface)]">
      <button
        onClick={onBackToScrape}
        className="flex items-center gap-2 px-3 py-1.5 rounded-md
                   border border-[var(--color-border)]
                   text-[11px] tracking-[0.18em] uppercase font-semibold
                   text-[var(--color-text-quiet)]
                   hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                   transition-colors"
      >
        <ArrowLeft size={12} />
        Scrape
      </button>
      <div className="text-[11px] tracking-[0.18em] uppercase text-[var(--color-text-quiet)] tabular">
        {matched} matched · {missing} missing
      </div>
      <motion.button
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.97 }}
        onClick={onContinueToMix}
        className="flex items-center gap-2 px-4 py-2 rounded-md
                   bg-[var(--color-accent)] text-[var(--color-bg)]
                   text-[11px] tracking-[0.22em] uppercase font-semibold
                   hover:brightness-110 transition-colors"
      >
        Continue to Mix
        <ArrowRight size={12} />
      </motion.button>
    </div>
  );
}

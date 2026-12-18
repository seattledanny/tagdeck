/**
 * P1 · Duplicate detection — full-pane library hygiene tool.
 *
 * Scans the in-memory Track[] under one of three rules (exact_filename
 * / title_artist / duration_bpm) and surfaces likely duplicates in a
 * side-by-side comparison view so the user can pick the keeper.
 *
 * IMPORTANT — framing:
 *   This view NEVER deletes. The keeper is *suggested* via rank-0
 *   ordering, but every action goes into a local `removalQueue: Set`
 *   that has no on-disk effect. The footer "Delete (coming soon)"
 *   button is intentionally disabled to make that clear. Don't soften
 *   this language casually — losing a track is worse than missing a
 *   duplicate, and the whole point of the tool is "you decide".
 *
 * Styling mirrors the Card / Section pattern from AnalyticsView.tsx —
 * rounded bordered panels with the surface color at low opacity, sticky
 * header for the mode picker, and design tokens for every color.
 */
import { useMemo, useState } from "react";
import { motion } from "motion/react";
import { useMotion } from "../../hooks/useMotion";
import { AlertTriangle, Check, Star, Trash2, X, ShieldAlert } from "lucide-react";
import { formatDuration, type Track } from "../../lib/db";
import { basename, formatBytes } from "../../lib/format";
import {
  findDuplicates,
  type DupeMode,
  type DuplicateGroup,
} from "../../lib/duplicates";
import { CleanCoveragePanel } from "./CleanCoveragePanel";

type Tool = "duplicates" | "clean";

type Props = {
  library: Track[];
  onClose: () => void;
  /** Jump to the Library view with the search box pre-filled — used by
   *  the clean-coverage "Show in library" action. */
  onFindInLibrary?: (query: string) => void;
};

const TOOL_LABEL: Record<Tool, string> = {
  duplicates: "Duplicates",
  clean: "Clean coverage",
};

const TOOL_EYEBROW: Record<Tool, string> = {
  duplicates: "Library · Duplicates",
  clean: "Library · Clean coverage",
};

const TOOL_TITLE: Record<Tool, string> = {
  duplicates: "Find duplicate tracks",
  clean: "Find clean-version gaps",
};

const TOOL_TAGLINE: Record<Tool, string> = {
  duplicates:
    "Nothing is deleted — you pick the keeper.",
  clean:
    "Songs your library has only the explicit version of — show up to school dances + mitzvahs with the clean cut.",
};

const TOOL_ICON: Record<Tool, typeof AlertTriangle> = {
  duplicates: AlertTriangle,
  clean: ShieldAlert,
};

const MODE_LABEL: Record<DupeMode, string> = {
  exact_filename: "Same filename",
  title_artist: "Same title + artist",
  duration_bpm: "Same duration + BPM",
};

const MODE_HINT: Record<DupeMode, string> = {
  exact_filename:
    "Identical basename across different folders — catches drive backups + double-rips.",
  title_artist:
    "Normalized title + artist match (handles diacritics + punctuation).",
  duration_bpm:
    "Same length to the second and same integer BPM — catches mislabeled remixes + re-encodes.",
};

export function DuplicatesView({
  library,
  onClose,
  onFindInLibrary,
}: Props) {
  const [tool, setTool] = useState<Tool>("duplicates");
  const [mode, setMode] = useState<DupeMode>("title_artist");
  // Set of track.path strings the user has flagged. Lives entirely in
  // component state — nothing reaches disk. Cleared on mode change so
  // we never carry stale "removal" flags between unrelated rules.
  const [removalQueue, setRemovalQueue] = useState<Set<string>>(new Set());

  // The scan is re-derived whenever (library, mode) changes — on a
  // 30K-track library this completes well under 100ms; no need for a
  // worker or progress bar at this scale.
  const groups = useMemo(() => findDuplicates(library, mode), [library, mode]);

  const candidateCount = useMemo(
    () => groups.reduce((s, g) => s + g.tracks.length, 0),
    [groups],
  );

  function toggleRemoval(path: string) {
    setRemovalQueue((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function changeMode(next: DupeMode) {
    if (next === mode) return;
    setMode(next);
    // Different rule = different candidates. Don't carry "marked for
    // removal" flags across — a track that's a dupe under filename
    // mode may not be a dupe under title_artist mode.
    setRemovalQueue(new Set());
  }

  return (
    <div
      className="h-full overflow-y-auto bg-[var(--color-bg)]"
      data-testid="duplicates-view"
    >
      {/* ── Sticky header ───────────────────────────────────────────── */}
      <div
        className="sticky top-0 z-10 bg-[var(--color-bg)]/95
                   backdrop-blur-sm border-b border-[var(--color-border)]"
      >
        <div className="max-w-[1400px] mx-auto px-8 py-5">
          <div className="flex items-start justify-between gap-4 mb-4">
            <div>
              <div className="flex items-center gap-2 mb-2">
                {(() => {
                  const ToolIcon = TOOL_ICON[tool];
                  return (
                    <ToolIcon
                      size={14}
                      className="text-[var(--color-accent)]"
                    />
                  );
                })()}
                <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
                  {TOOL_EYEBROW[tool]}
                </span>
              </div>
              <h1
                className="text-[var(--color-text)] tracking-tight"
                style={{
                  fontFamily: "var(--font-display)",
                  fontSize: "28px",
                  lineHeight: 1,
                }}
              >
                {TOOL_TITLE[tool]}
              </h1>
              <p className="mt-2 text-[12.5px] text-[var(--color-text-quiet)] max-w-2xl">
                {tool === "duplicates" ? (
                  <>
                    {MODE_HINT[mode]}{" "}
                    <span className="text-[var(--color-text-dim)]">
                      {TOOL_TAGLINE.duplicates}
                    </span>
                  </>
                ) : (
                  <span className="text-[var(--color-text-quiet)]">
                    {TOOL_TAGLINE.clean}
                  </span>
                )}
              </p>
            </div>
            <button
              onClick={onClose}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md
                         border border-[var(--color-border)]
                         text-[var(--color-text-quiet)]
                         text-[10.5px] tracking-[0.2em] uppercase
                         hover:text-[var(--color-text)]
                         hover:border-[var(--color-accent-quiet,var(--color-border))]
                         transition-colors"
              data-testid="duplicates-close"
            >
              <X size={12} />
              Close
            </button>
          </div>

          {/* Tool toggle — Duplicates vs Clean coverage. Lives above the
              tool-specific mode picker so the user sees "which tool
              first, which rule second." */}
          <div className="flex items-center gap-2 mb-3" role="tablist">
            {(Object.keys(TOOL_LABEL) as Tool[]).map((t) => {
              const active = t === tool;
              return (
                <button
                  key={t}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTool(t)}
                  className={`px-3 py-1.5 rounded-md text-[11px] font-semibold
                              tracking-[0.18em] uppercase transition-colors
                              border ${
                                active
                                  ? "border-[var(--color-accent)] text-[var(--color-accent)] bg-[var(--color-accent)]/10"
                                  : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet,var(--color-border))]"
                              }`}
                >
                  {TOOL_LABEL[t]}
                </button>
              );
            })}
          </div>

          {/* Duplicate-rule picker + counts. Hidden when the active tool
              isn't duplicates — the clean tool has no equivalent rule
              axis to pick. */}
          {tool === "duplicates" && (
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-2" role="tablist">
              {(Object.keys(MODE_LABEL) as DupeMode[]).map((m) => {
                const active = m === mode;
                return (
                  <button
                    key={m}
                    role="tab"
                    aria-selected={active}
                    onClick={() => changeMode(m)}
                    className={`px-3 py-1.5 rounded-md text-[11px] font-semibold
                                tracking-[0.18em] uppercase transition-colors
                                border ${
                                  active
                                    ? "border-[var(--color-accent)] text-[var(--color-accent)] bg-[var(--color-accent)]/10"
                                    : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet,var(--color-border))]"
                                }`}
                  >
                    {MODE_LABEL[m]}
                  </button>
                );
              })}
            </div>
            <div className="text-[11px] tabular text-[var(--color-text-dim)]">
              <span className="text-[var(--color-text)]">
                {groups.length.toLocaleString()}
              </span>{" "}
              groups,{" "}
              <span className="text-[var(--color-text)]">
                {candidateCount.toLocaleString()}
              </span>{" "}
              candidate tracks
              <span className="ml-3 text-[var(--color-text-dim)]">
                in {library.length.toLocaleString()} library tracks
              </span>
            </div>
          </div>
          )}
        </div>
      </div>

      {/* ── Body ────────────────────────────────────────────────────── */}
      <div className="max-w-[1400px] mx-auto px-8 py-6 pb-32">
        {tool === "clean" ? (
          <CleanCoveragePanel
            library={library}
            onFindInLibrary={(q) => {
              onFindInLibrary?.(q);
              onClose();
            }}
          />
        ) : groups.length === 0 ? (
          <EmptyState mode={mode} />
        ) : (
          <div className="flex flex-col gap-4">
            {groups.map((g) => (
              <GroupCard
                key={g.key}
                group={g}
                removalQueue={removalQueue}
                onToggleRemoval={toggleRemoval}
              />
            ))}
          </div>
        )}
      </div>

      {/* ── Sticky footer summary ───────────────────────────────────── */}
      {tool === "duplicates" && (
        <SummaryFooter
          markedCount={removalQueue.size}
          onClear={() => setRemovalQueue(new Set())}
        />
      )}
    </div>
  );
}

// ─── Group card ─────────────────────────────────────────────────────────────

function GroupCard({
  group,
  removalQueue,
  onToggleRemoval,
}: {
  group: DuplicateGroup;
  removalQueue: Set<string>;
  onToggleRemoval: (path: string) => void;
}) {
  // Group title — for filename mode use the filename; otherwise use
  // the rank-0 track's display info. Keeps the heading readable
  // without leaking the internal hash key.
  const title = useMemo(() => groupTitle(group), [group]);
  const m = useMotion();

  return (
    <motion.section
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={m.tween("base")}
      className="rounded-lg border border-[var(--color-border)]
                 bg-[var(--color-surface)]/30 overflow-hidden"
    >
      <header className="flex items-center justify-between px-5 py-3 border-b border-[var(--color-border)]">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] text-[var(--color-text)] truncate">
            {title}
          </div>
          <div className="text-[10.5px] tracking-[0.18em] uppercase text-[var(--color-text-dim)] mt-0.5">
            {group.tracks.length} tracks · keeper suggested
          </div>
        </div>
      </header>

      <div className="divide-y divide-[var(--color-border)]/60">
        {group.tracks.map((t, i) => (
          <TrackRow
            key={t.path}
            track={t}
            isKeeper={i === 0}
            markedForRemoval={removalQueue.has(t.path)}
            onToggleRemoval={onToggleRemoval}
          />
        ))}
      </div>
    </motion.section>
  );
}

function groupTitle(group: DuplicateGroup): string {
  const first = group.tracks[0];
  if (!first) return group.key;
  switch (group.mode) {
    case "exact_filename":
      return first.filename || basename(first.path);
    case "title_artist": {
      const a = first.artist?.trim() || "Unknown artist";
      const t = first.title?.trim() || "Unknown title";
      return `${a} — ${t}`;
    }
    case "duration_bpm": {
      const dur = first.duration ? formatDuration(first.duration) : "—";
      const bpm = first.bpm != null ? Math.round(first.bpm) : "—";
      return `${dur} · ${bpm} BPM`;
    }
  }
}

// ─── Track row ──────────────────────────────────────────────────────────────

function TrackRow({
  track,
  isKeeper,
  markedForRemoval,
  onToggleRemoval,
}: {
  track: Track;
  isKeeper: boolean;
  markedForRemoval: boolean;
  onToggleRemoval: (path: string) => void;
}) {
  return (
    <div
      className={`grid grid-cols-[1fr_72px_88px_60px_60px_140px] items-center
                  gap-3 px-5 py-2.5 text-[11.5px]
                  ${markedForRemoval ? "opacity-50" : ""}`}
    >
      {/* Path + filename + keeper badge */}
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {isKeeper && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded
                         bg-[var(--color-accent)]/15
                         text-[var(--color-accent)]
                         text-[9px] tracking-[0.2em] uppercase font-semibold"
              title="Suggested keeper — highest bitrate / largest file"
            >
              <Star size={9} />
              Keeper
            </span>
          )}
          <span className="text-[var(--color-text)] truncate">
            {track.filename || basename(track.path)}
          </span>
        </div>
        <div className="text-[10px] text-[var(--color-text-dim)] truncate mt-0.5">
          {track.path}
        </div>
      </div>

      <Cell label="Bitrate" value={track.bitrate ? `${track.bitrate}` : "—"} />
      <Cell label="Size" value={formatBytes(track.file_size)} />
      <Cell
        label="Length"
        value={track.duration ? formatDuration(track.duration) : "—"}
      />
      <Cell label="BPM" value={track.bpm != null ? `${Math.round(track.bpm)}` : "—"} />

      <button
        onClick={() => onToggleRemoval(track.path)}
        className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md
                    text-[10px] tracking-[0.18em] uppercase font-semibold
                    transition-colors border ${
                      markedForRemoval
                        ? "border-[var(--color-accent)] bg-[var(--color-accent)]/10 text-[var(--color-accent)]"
                        : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet,var(--color-border))]"
                    }`}
        title={
          markedForRemoval
            ? "Unmark — keeps this track in the list"
            : "Mark this copy for removal (nothing happens until you confirm)"
        }
      >
        {markedForRemoval ? (
          <>
            <Check size={11} />
            Marked
          </>
        ) : (
          <>
            <Trash2 size={11} />
            Mark
          </>
        )}
      </button>
    </div>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="text-right">
      <div className="text-[8.5px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]">
        {label}
      </div>
      <div className="tabular text-[var(--color-text-quiet)] mt-0.5">
        {value}
      </div>
    </div>
  );
}

// ─── Footer summary ─────────────────────────────────────────────────────────

function SummaryFooter({
  markedCount,
  onClear,
}: {
  markedCount: number;
  onClear: () => void;
}) {
  return (
    <div
      className="sticky bottom-0 z-20
                 bg-[var(--color-bg)]/95 backdrop-blur-sm
                 border-t border-[var(--color-border)]"
    >
      <div className="max-w-[1400px] mx-auto px-8 py-3 flex items-center justify-between gap-4">
        <div className="text-[11.5px] text-[var(--color-text-quiet)]">
          <span className="text-[var(--color-text)] tabular">
            {markedCount.toLocaleString()}
          </span>{" "}
          {markedCount === 1 ? "track" : "tracks"} marked for removal
          <span className="ml-3 text-[10px] tracking-[0.18em] uppercase text-[var(--color-text-dim)]">
            Marks are local only — nothing has been deleted.
          </span>
        </div>
        <div className="flex items-center gap-2">
          {markedCount > 0 && (
            <button
              onClick={onClear}
              className="px-3 py-1.5 rounded-md
                         border border-[var(--color-border)]
                         text-[var(--color-text-quiet)]
                         text-[10.5px] tracking-[0.2em] uppercase
                         hover:text-[var(--color-text)] transition-colors"
            >
              Clear marks
            </button>
          )}
          <button
            disabled
            title="Destructive delete is intentionally not yet wired — coming in a later pass with confirm + undo."
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md
                       border border-[var(--color-border)]
                       text-[var(--color-text-dim)]
                       text-[10.5px] tracking-[0.2em] uppercase font-semibold
                       opacity-60 cursor-not-allowed"
          >
            <Trash2 size={12} />
            Delete (coming soon)
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Empty state ────────────────────────────────────────────────────────────

function EmptyState({ mode }: { mode: DupeMode }) {
  return (
    <div
      className="rounded-lg border border-dashed border-[var(--color-border)]
                 p-12 text-center"
    >
      <div className="text-[13px] text-[var(--color-text)] mb-1">
        No duplicates by this rule.
      </div>
      <div className="text-[11.5px] text-[var(--color-text-quiet)]">
        Try a different mode — you're currently scanning by{" "}
        <span className="text-[var(--color-text)]">
          {MODE_LABEL[mode].toLowerCase()}
        </span>
        .
      </div>
    </div>
  );
}

// ─── Formatting helpers ────────────────────────────────────────────────────


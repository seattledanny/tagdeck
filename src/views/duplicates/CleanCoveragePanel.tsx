/**
 * Clean-coverage panel — surfaces tracks where the library has only the
 * dirty/explicit version, no clean sibling. Rendered as a sibling
 * "tool" inside the Duplicates / Hygiene view.
 *
 * Each row is one song with a list of the files involved + actions:
 *   - "Show in library" → close, set library search to "artist title",
 *     so the user can inspect / re-tag / decide.
 *   - "Search Spotify clean" → open Spotify web search for the song
 *     with a clean-version hint, in the system browser.
 *
 * No writes happen here. The variant flags themselves are owned by the
 * scanner and the inline editor.
 */
import { useMemo } from "react";
import { motion } from "motion/react";
import { ShieldAlert, Search, ExternalLink } from "lucide-react";
import type { Track } from "../../lib/db";
import { basename } from "../../lib/format";
import { findCleanGaps, type CleanGap } from "../../lib/clean-coverage";

type Props = {
  library: Track[];
  /** Jump back to the library view with the search box pre-filled. */
  onFindInLibrary: (query: string) => void;
};

export function CleanCoveragePanel({ library, onFindInLibrary }: Props) {
  const gaps = useMemo(() => findCleanGaps(library), [library]);

  if (gaps.length === 0) {
    return <EmptyState />;
  }

  return (
    <div className="flex flex-col gap-3">
      {gaps.map((gap) => (
        <GapRow key={gapKey(gap)} gap={gap} onFindInLibrary={onFindInLibrary} />
      ))}
    </div>
  );
}

function gapKey(gap: CleanGap): string {
  return `${gap.artist}|${gap.title}|${gap.dirty_files[0]?.path ?? ""}`;
}

// ─── Row ──────────────────────────────────────────────────────────────────

function GapRow({
  gap,
  onFindInLibrary,
}: {
  gap: CleanGap;
  onFindInLibrary: (query: string) => void;
}) {
  const primaryArtist = (gap.artist || "").split(",")[0]?.trim() ?? gap.artist;
  const spotifyQuery = encodeURIComponent(
    `${primaryArtist} ${gap.title} clean`,
  );
  const spotifyUrl = `https://open.spotify.com/search/${spotifyQuery}/tracks`;

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      className="rounded-md border border-[var(--color-border-quiet)]
                 bg-[var(--color-surface)] p-4"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] tracking-[0.2em] uppercase font-semibold
                          text-[var(--color-warn,var(--color-accent))] mb-1
                          flex items-center gap-1.5">
            <ShieldAlert size={11} />
            Dirty only · no clean version
          </div>
          <h3
            className="text-[var(--color-text)] leading-tight truncate"
            style={{ fontFamily: "var(--font-serif)", fontSize: 17 }}
            title={gap.title}
          >
            {gap.title}
          </h3>
          <div
            className="text-[var(--color-text-dim)] truncate mt-0.5"
            style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}
            title={gap.artist}
          >
            {gap.artist}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => onFindInLibrary(`${primaryArtist} ${gap.title}`)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                       border border-[var(--color-border)]
                       text-[10.5px] tracking-[0.18em] uppercase font-semibold
                       text-[var(--color-text-quiet)]
                       hover:text-[var(--color-text)]
                       hover:border-[var(--color-accent-quiet,var(--color-border))]
                       transition-colors"
          >
            <Search size={11} />
            Show in library
          </button>
          <a
            href={spotifyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md
                       bg-[var(--color-accent)] text-[var(--color-bg)]
                       text-[10.5px] tracking-[0.18em] uppercase font-semibold
                       hover:brightness-110 transition-all"
          >
            <ExternalLink size={11} />
            Find clean
          </a>
        </div>
      </div>

      {/* Files breakdown — dirty + unflagged (might be silently clean). */}
      <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
        <FileList
          label={`${gap.dirty_files.length} dirty file${
            gap.dirty_files.length === 1 ? "" : "s"
          }`}
          tone="warn"
          tracks={gap.dirty_files}
        />
        {gap.unflagged_files.length > 0 && (
          <FileList
            label={`${gap.unflagged_files.length} unflagged · re-tag if clean`}
            tone="quiet"
            tracks={gap.unflagged_files}
          />
        )}
      </div>
    </motion.div>
  );
}

function FileList({
  label,
  tone,
  tracks,
}: {
  label: string;
  tone: "warn" | "quiet";
  tracks: Track[];
}) {
  return (
    <div>
      <div
        className={`text-[9.5px] tracking-[0.18em] uppercase font-semibold mb-1.5 ${
          tone === "warn"
            ? "text-[var(--color-warn,var(--color-accent))]"
            : "text-[var(--color-text-dim)]"
        }`}
      >
        {label}
      </div>
      <ul className="space-y-0.5">
        {tracks.map((t) => (
          <li
            key={t.path}
            className="text-[11px] text-[var(--color-text-quiet)] truncate"
            title={t.path}
            style={{ fontFamily: "var(--font-mono)" }}
          >
            {basename(t.path)}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── Empty ────────────────────────────────────────────────────────────────

function EmptyState() {
  return (
    <div
      className="rounded-md border border-dashed border-[var(--color-border)]
                 px-4 py-10 text-center text-[12px] text-[var(--color-text-dim)]"
    >
      No clean-coverage gaps detected — every dirty-tagged track in your
      library has a clean sibling, or none of your files are flagged as
      dirty yet.
    </div>
  );
}

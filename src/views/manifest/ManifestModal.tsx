/**
 * C2 · Import-from-manifest modal. User pastes a manifest JSON (or
 * the clipboard contents on open), TagDeck parses + resolves against
 * the library, then offers "Save as new crate" which creates a
 * SavedList with the matched paths.
 *
 * Two-pane: left = parse status + resolve summary, right = per-track
 * resolution table.
 */
import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { Modal } from "../../components/Modal";
import {
  Check,
  ClipboardPaste,
  Download,
  FileJson,
  Loader2,
  X,
  AlertCircle,
} from "lucide-react";
import {
  buildManifest,
  manifestToJson,
  parseManifest,
  resolveManifest,
  type ResolveReport,
} from "../../lib/manifest";
import { createSavedList } from "../../lib/saved-lists";
import { publishManifestToFile } from "../../lib/community";
import type { Track } from "../../lib/db";
import type { MatchResult } from "../../lib/match";

type Props = {
  open: boolean;
  onClose: () => void;
  library: Track[];
  /** When provided, the modal swaps into "export current crate"
   *  preset: the textarea is pre-filled with a manifest built from
   *  the given tracks. */
  exportFromTracks?: { tracks: Track[]; name: string } | null;
  /** When provided, the modal opens in import mode with this JSON
   *  pre-loaded (used by the Community discovery flow). */
  initialImportJson?: string | null;
};

export function ManifestModal({
  open,
  onClose,
  library,
  exportFromTracks,
  initialImportJson,
}: Props) {
  const [input, setInput] = useState("");
  const [report, setReport] = useState<ResolveReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [mode, setMode] = useState<"import" | "export">("import");

  // Pre-fill from clipboard when opening, OR with an exported manifest.
  useEffect(() => {
    if (!open) return;
    setReport(null);
    setError(null);
    setSaveMsg(null);
    if (exportFromTracks) {
      setMode("export");
      const m = buildManifest({
        kind: "crate",
        name: exportFromTracks.name,
        tracks: exportFromTracks.tracks,
      });
      setInput(manifestToJson(m));
    } else if (initialImportJson) {
      setMode("import");
      setInput(initialImportJson);
    } else {
      setMode("import");
      setInput("");
    }
  }, [open, exportFromTracks, initialImportJson]);


  // Try to parse + resolve whenever input changes (import mode only).
  useEffect(() => {
    if (mode !== "import") {
      setReport(null);
      setError(null);
      return;
    }
    if (!input.trim()) {
      setReport(null);
      setError(null);
      return;
    }
    try {
      const m = parseManifest(input);
      setReport(resolveManifest(m, library));
      setError(null);
    } catch (e) {
      setReport(null);
      setError((e as Error).message);
    }
  }, [input, library, mode]);

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setInput(text);
    } catch (e) {
      setError(`Couldn't read clipboard: ${(e as Error).message}`);
    }
  };

  const copyToClipboard = async () => {
    try {
      await navigator.clipboard.writeText(input);
      setSaveMsg("Copied to clipboard");
      setTimeout(() => setSaveMsg(null), 2400);
    } catch (e) {
      setSaveMsg(`Copy failed: ${(e as Error).message}`);
    }
  };

  const saveToFile = async () => {
    if (!exportFromTracks) return;
    try {
      const m = buildManifest({
        kind: "crate",
        name: exportFromTracks.name,
        tracks: exportFromTracks.tracks,
      });
      const dest = await publishManifestToFile(m);
      setSaveMsg(dest ? `Saved → ${dest}` : "Downloaded");
      setTimeout(() => setSaveMsg(null), 4000);
    } catch (e) {
      setSaveMsg(`Save failed: ${(e as Error).message}`);
    }
  };

  const saveAsCrate = async () => {
    if (!report || mode !== "import") return;
    setSaving(true);
    setSaveMsg(null);
    try {
      const matched = report.resolved.filter((r) => r.match);
      const paths = matched.map((r) => r.match!.path);
      const results: MatchResult[] = matched.map((r) => ({
        spotify_track: {
          artist: r.source.artist,
          title: r.source.title,
        },
        candidates: [],
        chosen: [
          {
            ...r.match!,
            score: 100,
            variant: {
              edit: !!r.match!.variant_edit,
              qh: false,
              short: false,
              long: false,
              remix: !!r.match!.variant_remix,
              transition: false,
              clean: !!r.match!.variant_clean,
              dirty: !!r.match!.variant_dirty,
              intro: !!r.match!.variant_intro,
              tag: false,
            },
          },
        ],
        note: "single match",
        best_guess: [],
      }));
      const list = await createSavedList({
        name: report.manifest.name,
        results,
        selectedPaths: paths,
        targetCrateName: report.manifest.name,
        seratoLinkedCrate: null,
      });
      setSaveMsg(`Saved "${list.name}" with ${paths.length} tracks`);
    } catch (e) {
      setSaveMsg(`Save failed: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={saving}
      label="Crate / mix manifest"
      className="w-[960px] max-w-[95vw] h-[80vh] flex flex-col"
    >
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-2">
                <FileJson size={16} className="text-[var(--color-accent)]" />
                <h2 className="text-[20px] text-[var(--color-text)]"
                    style={{ fontFamily: "var(--font-serif)" }}>
                  {mode === "import" ? "Import crate manifest" : "Export as manifest"}
                </h2>
              </div>
              <button
                onClick={onClose}
                aria-label="Close"
                className="w-7 h-7 rounded-full flex items-center justify-center
                           text-[var(--color-text-dim)]
                           hover:text-[var(--color-text)]
                           hover:bg-[var(--color-surface-hi)] transition-colors"
              >
                <X size={14} />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 grid grid-cols-[1fr_1fr] overflow-hidden">
              {/* Left — JSON input */}
              <div className="border-r border-[var(--color-border-quiet)] flex flex-col">
                <div className="flex items-center justify-between
                                px-4 py-2 border-b border-[var(--color-border-quiet)]">
                  <span className="text-[10px] tracking-[0.22em] uppercase
                                    text-[var(--color-text-dim)] font-semibold">
                    Manifest JSON
                  </span>
                  {mode === "import" ? (
                    <button
                      onClick={pasteFromClipboard}
                      className="flex items-center gap-1.5 px-2 py-1 rounded
                                 text-[10px] tracking-[0.18em] uppercase font-semibold
                                 text-[var(--color-text-quiet)]
                                 hover:text-[var(--color-text)]
                                 hover:bg-[var(--color-surface-hi)] transition-colors"
                    >
                      <ClipboardPaste size={11} />
                      Paste
                    </button>
                  ) : (
                    <button
                      onClick={copyToClipboard}
                      className="flex items-center gap-1.5 px-2 py-1 rounded
                                 text-[10px] tracking-[0.18em] uppercase font-semibold
                                 text-[var(--color-accent)]
                                 hover:bg-[var(--color-accent)]/10 transition-colors"
                    >
                      <Download size={11} />
                      Copy
                    </button>
                  )}
                </div>
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  readOnly={mode === "export"}
                  placeholder='Paste a manifest JSON here…'
                  className="flex-1 p-4 bg-[var(--color-bg)] resize-none
                             font-mono text-[11px] leading-relaxed
                             text-[var(--color-text)]
                             focus:outline-none"
                />
              </div>

              {/* Right — resolution report */}
              <div className="flex flex-col overflow-hidden">
                {error && mode === "import" && (
                  <div className="p-4 m-4 rounded-md bg-[rgba(var(--color-error-rgb),0.1)]
                                  border border-[rgba(var(--color-error-rgb),0.4)]
                                  text-[12px] text-[var(--color-error)]
                                  flex items-start gap-2">
                    <AlertCircle size={13} className="mt-0.5 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}
                {!error && !report && mode === "import" && (
                  <div className="flex-1 flex items-center justify-center
                                  text-[12px] text-[var(--color-text-dim)] italic px-6 text-center">
                    Paste a manifest JSON on the left. Resolution against
                    your library shows up here live as you type.
                  </div>
                )}
                {!report && mode === "export" && (
                  <div className="flex-1 flex items-center justify-center
                                  text-[12px] text-[var(--color-text-dim)] italic px-6 text-center">
                    Copy the manifest on the left + share. The recipient
                    can paste it into their TagDeck to load your crate
                    against their own library.
                  </div>
                )}
                {report && <ReportPane report={report} />}
              </div>
            </div>

            {/* Footer */}
            <div className="px-6 py-3 border-t border-[var(--color-border-quiet)]
                            flex items-center justify-between
                            bg-[var(--color-surface-low)]">
              <span className="text-[10.5px] text-[var(--color-text-dim)]">
                {report
                  ? `${report.matched_count} matched · ${report.missing_count} missing`
                  : mode === "export"
                  ? `${exportFromTracks?.tracks.length ?? 0} tracks in manifest`
                  : "Schema: groovix://manifest/v1"}
              </span>
              <div className="flex items-center gap-3">
                {saveMsg && (
                  <span className="text-[11px] text-[var(--color-accent)]">
                    {saveMsg}
                  </span>
                )}
                {mode === "export" && (
                  <motion.button
                    whileTap={{ scale: 0.97 }}
                    onClick={saveToFile}
                    className="flex items-center gap-2 px-4 py-2 rounded-md
                               border border-[var(--color-accent-quiet)]
                               text-[var(--color-accent)]
                               text-[11px] tracking-[0.22em] uppercase font-semibold
                               hover:bg-[var(--color-accent)]/12 transition-colors"
                  >
                    <Download size={12} />
                    Save .json
                  </motion.button>
                )}
                {mode === "import" && report && (
                  <motion.button
                    whileTap={{ scale: 0.97 }}
                    onClick={saveAsCrate}
                    disabled={saving || report.matched_count === 0}
                    className="flex items-center gap-2 px-4 py-2 rounded-md
                               bg-[var(--color-accent)] text-[var(--color-bg)]
                               text-[11px] tracking-[0.22em] uppercase font-semibold
                               hover:brightness-110 transition-colors
                               disabled:opacity-50"
                  >
                    {saving ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Check size={12} />
                    )}
                    Save as crate
                  </motion.button>
                )}
              </div>
            </div>
    </Modal>
  );
}

function ReportPane({ report }: { report: ResolveReport }) {
  const matched = useMemo(
    () => report.resolved.filter((r) => r.match != null),
    [report],
  );
  const missing = useMemo(
    () => report.resolved.filter((r) => r.match == null),
    [report],
  );

  return (
    <div className="flex-1 overflow-y-auto">
      {/* Header card */}
      <div className="p-4 border-b border-[var(--color-border-quiet)]">
        <h3 className="text-[var(--color-text)]"
            style={{ fontFamily: "var(--font-serif)", fontSize: 20 }}>
          {report.manifest.name}
        </h3>
        {report.manifest.description && (
          <p className="text-[11.5px] text-[var(--color-text-quiet)] mt-1">
            {report.manifest.description}
          </p>
        )}
        <div className="flex items-center gap-3 mt-2 text-[10.5px]">
          {report.manifest.curator && (
            <span className="text-[var(--color-text-dim)]">
              by{" "}
              <span className="text-[var(--color-accent)]">
                {report.manifest.curator}
              </span>
            </span>
          )}
          <span className="text-[var(--color-text-dim)]">
            {report.resolved.length} tracks
          </span>
          <span className="text-[var(--color-success)]">
            {report.matched_count} matched
          </span>
          {report.missing_count > 0 && (
            <span className="text-[var(--color-error)]">
              {report.missing_count} missing
            </span>
          )}
        </div>
      </div>

      {/* Matched */}
      {matched.length > 0 && (
        <div className="p-4">
          <SectionLabel>Matched</SectionLabel>
          <div className="space-y-0.5">
            {matched.map((r, i) => (
              <ResolvedRow key={`m-${i}`} r={r} />
            ))}
          </div>
        </div>
      )}

      {/* Missing */}
      {missing.length > 0 && (
        <div className="p-4 border-t border-[var(--color-border-quiet)]">
          <SectionLabel>Missing</SectionLabel>
          <div className="space-y-0.5">
            {missing.map((r, i) => (
              <ResolvedRow key={`x-${i}`} r={r} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] tracking-[0.22em] uppercase
                    text-[var(--color-text-dim)] font-semibold mb-2">
      {children}
    </div>
  );
}

function ResolvedRow({
  r,
}: {
  r: import("../../lib/manifest").ResolvedManifestTrack;
}) {
  const hasMatch = !!r.match;
  return (
    <div
      className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded
                  text-[11.5px]
                  ${
                    hasMatch
                      ? "hover:bg-[var(--color-surface-low)]"
                      : "opacity-70"
                  }`}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate">
          <span className="text-[var(--color-text)]"
                style={{ fontFamily: "var(--font-serif)", fontSize: 13 }}>
            {r.source.title || "—"}
          </span>
          <span className="text-[var(--color-text-dim)] mx-1.5">·</span>
          <span className="text-[10.5px] tracking-[0.08em] uppercase
                            text-[var(--color-text-quiet)]"
                style={{ fontFamily: "var(--font-mono)" }}>
            {r.source.artist || "—"}
          </span>
        </div>
      </div>
      <span
        className="text-[9.5px] tracking-[0.18em] uppercase font-semibold
                   px-1.5 py-0.5 rounded shrink-0"
        style={{
          background: hasMatch
            ? r.confidence === "isrc"
              ? "rgba(95, 209, 144, 0.20)"
              : r.confidence === "title-artist"
              ? "rgba(95, 209, 144, 0.20)"
              : "rgba(232, 160, 92, 0.18)"
            : "rgba(217, 104, 104, 0.18)",
          color: hasMatch
            ? r.confidence === "isrc" || r.confidence === "title-artist"
              ? "var(--color-success)"
              : "#e8a05c"
            : "var(--color-error)",
        }}
      >
        {hasMatch ? r.confidence : "missing"}
      </span>
    </div>
  );
}

/**
 * D1 + D2 · Drive tools modal — clone (additive copy) or sync (mirror
 * with deletes) between two drive paths, via rsync. Dry-run defaults
 * ON; a real sync (with deletes) requires an explicit confirm.
 */
import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Modal } from "../../components/Modal";
import {
  AlertTriangle,
  ArrowRight,
  Copy,
  HardDriveDownload,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import {
  cloneDrive,
  syncDrives,
  type DriveOpReport,
} from "../../lib/drive-ops";

type Mode = "clone" | "sync";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Suggested source path (the active drive mount). */
  defaultSource?: string;
};

export function DriveToolsModal({ open, onClose, defaultSource }: Props) {
  const [mode, setMode] = useState<Mode>("clone");
  const [source, setSource] = useState(defaultSource ?? "");
  const [dest, setDest] = useState("");
  const [dryRun, setDryRun] = useState(true);
  const [running, setRunning] = useState(false);
  const [progressLines, setProgressLines] = useState<string[]>([]);
  const [filesSoFar, setFilesSoFar] = useState(0);
  const [report, setReport] = useState<DriveOpReport | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setSource(defaultSource ?? "");
      setDest("");
      setReport(null);
      setProgressLines([]);
      setFilesSoFar(0);
      setDryRun(true);
    }
  }, [open, defaultSource]);

  // Auto-scroll the log as lines stream in.
  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [progressLines]);

  const run = async () => {
    if (!source.trim() || !dest.trim()) return;
    // Hard confirm for a real (non-dry) mirror sync since it deletes.
    if (mode === "sync" && !dryRun) {
      const ok = window.confirm(
        `MIRROR SYNC will DELETE files at:\n${dest}\nthat don't exist at:\n${source}\n\nThis can't be undone. Continue?`,
      );
      if (!ok) return;
    }
    setRunning(true);
    setReport(null);
    setProgressLines([]);
    setFilesSoFar(0);
    const onProgress = (p: { line: string; files_so_far: number }) => {
      setFilesSoFar(p.files_so_far);
      setProgressLines((prev) => {
        const next = [...prev, p.line];
        // Cap the rendered log so a huge sync doesn't blow up the DOM.
        return next.length > 400 ? next.slice(next.length - 400) : next;
      });
    };
    try {
      const r =
        mode === "clone"
          ? await cloneDrive(source.trim(), dest.trim(), { dryRun, onProgress })
          : await syncDrives(source.trim(), dest.trim(), { dryRun, onProgress });
      setReport(r);
    } catch (e) {
      setReport({
        mode,
        source,
        dest,
        dry_run: dryRun,
        files_changed: 0,
        deletes: 0,
        elapsed_ms: 0,
        exit_code: -1,
        stderr_tail: [(e as Error).message],
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={running}
      label="Drive tools — clone and sync"
      className="w-[760px] max-w-[94vw] max-h-[84vh] flex flex-col"
    >
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-2">
                <HardDriveDownload size={16} className="text-[var(--color-accent)]" />
                <h2 className="text-[20px] text-[var(--color-text)]"
                    style={{ fontFamily: "var(--font-serif)" }}>
                  Drive tools
                </h2>
              </div>
              <button
                onClick={onClose}
                disabled={running}
                aria-label="Close"
                className="w-7 h-7 rounded-full flex items-center justify-center
                           text-[var(--color-text-dim)]
                           hover:text-[var(--color-text)]
                           hover:bg-[var(--color-surface-hi)] transition-colors
                           disabled:opacity-50"
              >
                <X size={14} />
              </button>
            </div>

            {/* Mode toggle */}
            <div className="flex border-b border-[var(--color-border-quiet)]">
              <ModeTab
                active={mode === "clone"}
                icon={<Copy size={13} />}
                label="Clone"
                sub="Additive copy"
                onClick={() => setMode("clone")}
              />
              <ModeTab
                active={mode === "sync"}
                icon={<RefreshCw size={13} />}
                label="Sync"
                sub="Mirror (deletes extras)"
                onClick={() => setMode("sync")}
              />
            </div>

            <div className="px-6 py-5 space-y-4 overflow-y-auto">
              {/* Path inputs */}
              <div className="grid grid-cols-[1fr_auto_1fr] gap-3 items-end">
                <PathField label="Source" value={source} onChange={setSource} />
                <div className="pb-2 text-[var(--color-text-dim)]">
                  <ArrowRight size={16} />
                </div>
                <PathField label="Destination" value={dest} onChange={setDest} />
              </div>

              {/* Options */}
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-[12px]
                                  text-[var(--color-text-quiet)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dryRun}
                    onChange={(e) => setDryRun(e.target.checked)}
                    className="accent-[var(--color-accent)]"
                  />
                  Dry run (preview only — nothing is written)
                </label>
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  onClick={run}
                  disabled={running || !source.trim() || !dest.trim()}
                  className="flex items-center gap-2 px-4 py-2 rounded-md
                             bg-[var(--color-accent)] text-[var(--color-bg)]
                             text-[11px] tracking-[0.22em] uppercase font-semibold
                             hover:brightness-110 transition-colors
                             disabled:opacity-50"
                >
                  {running ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : mode === "clone" ? (
                    <Copy size={12} />
                  ) : (
                    <RefreshCw size={12} />
                  )}
                  {running
                    ? "Running…"
                    : dryRun
                    ? "Preview"
                    : mode === "clone"
                    ? "Clone"
                    : "Sync"}
                </motion.button>
              </div>

              {/* Danger note for real sync */}
              {mode === "sync" && !dryRun && (
                <div className="flex items-start gap-2 px-3 py-2 rounded-md
                                bg-[rgba(var(--color-error-rgb),0.1)] border border-[rgba(var(--color-error-rgb),0.4)]
                                text-[11px] text-[var(--color-error)]">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  <span>
                    Mirror sync will DELETE files at the destination that
                    aren't at the source. Run a dry run first.
                  </span>
                </div>
              )}

              {/* Progress log */}
              {(running || progressLines.length > 0) && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[9.5px] tracking-[0.22em] uppercase
                                      text-[var(--color-text-dim)] font-semibold">
                      {dryRun ? "Preview" : "Transfer"} log
                    </span>
                    <span className="text-[10px] tabular text-[var(--color-text-dim)]">
                      {filesSoFar} files
                    </span>
                  </div>
                  <div
                    ref={logRef}
                    className="h-[200px] overflow-y-auto rounded-md
                               bg-[var(--color-bg)] border border-[var(--color-border-quiet)]
                               p-2 font-mono text-[10.5px] leading-relaxed
                               text-[var(--color-text-quiet)]"
                  >
                    {progressLines.length === 0 ? (
                      <span className="text-[var(--color-text-dim)] italic">
                        Waiting for rsync…
                      </span>
                    ) : (
                      progressLines.map((l, i) => (
                        <div key={i} className="truncate">
                          {l}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* Result */}
              {report && (
                <div
                  className={`px-3 py-2.5 rounded-md text-[12px] ${
                    report.exit_code === 0
                      ? "bg-[var(--color-accent)]/8 text-[var(--color-text)] border border-[var(--color-accent-quiet)]"
                      : "bg-[rgba(var(--color-error-rgb),0.1)] text-[var(--color-error)] border border-[rgba(var(--color-error-rgb),0.4)]"
                  }`}
                >
                  {report.exit_code === 0 ? (
                    <span>
                      {report.dry_run ? "Preview" : "Done"} ·{" "}
                      <strong>{report.files_changed}</strong>{" "}
                      {report.dry_run ? "would change" : "changed"}
                      {report.deletes > 0 && (
                        <>
                          {" "}· <strong>{report.deletes}</strong>{" "}
                          {report.dry_run ? "would delete" : "deleted"}
                        </>
                      )}{" "}
                      ({(report.elapsed_ms / 1000).toFixed(1)}s)
                    </span>
                  ) : (
                    <span>
                      rsync exited {report.exit_code}.{" "}
                      {report.stderr_tail.slice(-2).join(" · ")}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Footer hint */}
            <div className="px-6 py-2.5 border-t border-[var(--color-border-quiet)]
                            text-[10px] text-[var(--color-text-dim)]
                            bg-[var(--color-surface-low)]">
              Powered by rsync. Clone = additive (never deletes). Sync =
              mirror (destination becomes an exact copy of source).
            </div>
    </Modal>
  );
}

function ModeTab({
  active,
  icon,
  label,
  sub,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  sub: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex-1 flex flex-col items-center gap-0.5 py-2.5
                  transition-colors
                  ${
                    active
                      ? "text-[var(--color-accent)] border-b-2 border-[var(--color-accent)]"
                      : "text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]"
                  }`}
    >
      <span className="flex items-center gap-2 text-[10.5px] tracking-[0.18em] uppercase font-semibold">
        {icon}
        {label}
      </span>
      <span className="text-[9.5px] tracking-[0.04em] text-[var(--color-text-dim)] normal-case">
        {sub}
      </span>
    </button>
  );
}

function PathField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <div className="text-[10px] tracking-[0.22em] uppercase font-semibold
                      text-[var(--color-text-quiet)] mb-1">
        {label}
      </div>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="/Volumes/…"
        className="w-full bg-[var(--color-bg)]
                   border border-[var(--color-border)] rounded-md
                   px-3 py-2 text-[12px]
                   text-[var(--color-text)]
                   placeholder:text-[var(--color-text-dim)]
                   focus:outline-none focus:border-[var(--color-accent)]"
      />
    </label>
  );
}

/**
 * Bulk rename / move modal. Type a pattern with {tokens}; see a live
 * old → new preview for every selected track; apply once it looks right.
 *
 * Renaming changes file paths, which Serato's own crate files reference by
 * absolute path — so we surface a clear warning. TagDeck's own DB follows
 * the move; Serato needs a re-link / re-scan afterwards.
 */
import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { Modal } from "../../components/Modal";
import { Loader2, FileText, X, TriangleAlert, ArrowRight } from "lucide-react";
import type { Track } from "../../lib/db";
import { loadSettings, saveSettings } from "../../lib/settings";
import {
  DEFAULT_RENAME_PATTERN,
  RENAME_TOKENS,
  planRenames,
  renameFiles,
  type PlannedRename,
} from "../../lib/file-ops";

type Props = {
  open: boolean;
  onClose: () => void;
  tracks: Track[];
  onApplied?: (summary: string) => void;
};

export function BulkRenameModal({ open, onClose, tracks, onApplied }: Props) {
  const [pattern, setPattern] = useState(DEFAULT_RENAME_PATTERN);
  const [targetDir, setTargetDir] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setRunning(false);
      loadSettings().then((s) => {
        if (s.renamePattern) setPattern(s.renamePattern);
      });
    }
  }, [open]);


  const plans = useMemo(
    () => planRenames(tracks, pattern, targetDir),
    [tracks, pattern, targetDir],
  );
  const actionable = plans.filter((p) => p.to && !p.problem);
  const blocked = plans.filter((p) => p.problem && p.problem !== "unchanged");

  const insertToken = (tok: string) => setPattern((p) => `${p}{${tok}}`);

  const apply = async () => {
    if (actionable.length === 0) return;
    const moving = targetDir.trim().length > 0;
    const ok = window.confirm(
      `${moving ? "Move" : "Rename"} ${actionable.length} file${actionable.length === 1 ? "" : "s"} on disk?\n\n` +
        "This changes file paths. TagDeck updates its own library, but " +
        "Serato crates referencing these files will need a re-scan.",
    );
    if (!ok) return;
    setRunning(true);
    setError(null);
    try {
      await saveSettings({ ...(await loadSettings()), renamePattern: pattern });
      const ops = actionable.map((p) => ({ from: p.from, to: p.to as string }));
      const report = await renameFiles(ops);
      const summary =
        report.errors.length === 0
          ? `${report.renamed.length} file${report.renamed.length === 1 ? "" : "s"} ${moving ? "moved" : "renamed"}.`
          : `${report.renamed.length} done, ${report.errors.length} failed.`;
      onApplied?.(summary);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={running}
      label="Rename / move files"
      className="w-[760px] max-w-[94vw] max-h-[84vh] flex flex-col"
    >
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-2">
                <FileText size={16} className="text-[var(--color-accent)]" />
                <div>
                  <h2 className="text-[20px] text-[var(--color-text)]"
                      style={{ fontFamily: "var(--font-serif)" }}>
                    Rename / move files
                  </h2>
                  <p className="text-[11px] text-[var(--color-text-quiet)] mt-0.5">
                    {tracks.length.toLocaleString()} track
                    {tracks.length === 1 ? "" : "s"} selected
                  </p>
                </div>
              </div>
              <button
                onClick={onClose}
                disabled={running}
                aria-label="Close"
                className="w-7 h-7 rounded-full flex items-center justify-center
                           text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                           hover:bg-[var(--color-surface-hi)] transition-colors disabled:opacity-50"
              >
                <X size={14} />
              </button>
            </div>

            <div className="px-6 py-4 space-y-3 overflow-y-auto flex-1">
              {/* Pattern */}
              <div>
                <Label>Filename pattern</Label>
                <input
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder={DEFAULT_RENAME_PATTERN}
                  className="w-full bg-[var(--color-bg)] border border-[var(--color-border)]
                             rounded-md px-3 py-2 text-[13px] font-mono
                             text-[var(--color-text)]
                             focus:outline-none focus:border-[var(--color-accent)]"
                />
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {RENAME_TOKENS.map((tok) => (
                    <button
                      key={tok}
                      onClick={() => insertToken(tok)}
                      className="px-2 py-0.5 rounded text-[10px] font-mono
                                 border border-[var(--color-border)]
                                 text-[var(--color-text-dim)]
                                 hover:border-[var(--color-accent-quiet)]
                                 hover:text-[var(--color-accent)] transition-colors"
                    >
                      {`{${tok}}`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Optional move target */}
              <div>
                <Label>Move to folder (optional)</Label>
                <input
                  value={targetDir}
                  onChange={(e) => setTargetDir(e.target.value)}
                  placeholder="leave empty to rename in place · e.g. /Volumes/Drive/Sorted"
                  className="w-full bg-[var(--color-bg)] border border-[var(--color-border)]
                             rounded-md px-3 py-2 text-[12px]
                             text-[var(--color-text)]
                             focus:outline-none focus:border-[var(--color-accent)]"
                />
              </div>

              {/* Serato warning */}
              <div className="flex items-start gap-2 px-3 py-2 rounded-md
                              bg-[rgba(var(--color-warning-rgb),0.1)] border border-[rgba(var(--color-warning-rgb),0.4)]">
                <TriangleAlert size={13} className="text-[var(--color-warning)] mt-0.5 shrink-0" />
                <span className="text-[10.5px] text-[var(--color-text-quiet)] leading-relaxed">
                  Renaming changes file paths. TagDeck's library follows the
                  move automatically, but <strong>Serato crates</strong> that
                  reference these files will show them as missing until you
                  re-scan in Serato.
                </span>
              </div>

              {/* Preview */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <Label>Preview</Label>
                  <span className="text-[10px] text-[var(--color-text-dim)]">
                    {actionable.length} will change
                    {blocked.length > 0 && ` · ${blocked.length} blocked`}
                  </span>
                </div>
                <div className="space-y-1 max-h-[260px] overflow-y-auto pr-1">
                  {plans.slice(0, 300).map((p) => (
                    <PreviewRow key={p.from} plan={p} />
                  ))}
                  {plans.length > 300 && (
                    <p className="text-[10px] text-[var(--color-text-dim)] italic pt-1">
                      …and {plans.length - 300} more.
                    </p>
                  )}
                </div>
              </div>

              {error && (
                <div className="px-3 py-2 rounded-md bg-[rgba(var(--color-error-rgb),0.1)]
                                border border-[rgba(var(--color-error-rgb),0.4)] text-[11px] text-[var(--color-error)]">
                  {error}
                </div>
              )}
            </div>

            <div className="px-6 py-3 border-t border-[var(--color-border-quiet)]
                            flex items-center justify-between bg-[var(--color-surface-low)]">
              <span className="text-[10.5px] text-[var(--color-text-dim)]">
                Revertable from History after applying.
              </span>
              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={apply}
                disabled={running || actionable.length === 0}
                className="flex items-center gap-2 px-4 py-2 rounded-md
                           bg-[var(--color-accent)] text-[var(--color-bg)]
                           text-[11px] tracking-[0.22em] uppercase font-semibold
                           hover:brightness-110 transition-colors disabled:opacity-50"
              >
                {running ? <Loader2 size={12} className="animate-spin" /> : null}
                {targetDir.trim() ? "Move" : "Rename"} {actionable.length || ""}
              </motion.button>
            </div>
    </Modal>
  );
}

function PreviewRow({ plan }: { plan: PlannedRename }) {
  const fromName = plan.from.split("/").pop() ?? plan.from;
  const toName = plan.to ? plan.to.split("/").pop() ?? plan.to : "—";
  const blocked = plan.problem && plan.problem !== "unchanged";
  return (
    <div
      className="flex items-center gap-2 text-[11px] px-2 py-1 rounded"
      style={{ opacity: plan.problem ? 0.5 : 1 }}
    >
      <span className="text-[var(--color-text-dim)] truncate flex-1 text-right font-mono">
        {fromName}
      </span>
      <ArrowRight size={11} className="text-[var(--color-text-dim)] shrink-0" />
      <span
        className="truncate flex-1 font-mono"
        style={{ color: blocked ? "var(--color-error)" : "var(--color-accent)" }}
      >
        {plan.problem ? plan.problem : toName}
      </span>
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] tracking-[0.22em] uppercase font-semibold
                    text-[var(--color-text-quiet)] mb-1">
      {children}
    </div>
  );
}

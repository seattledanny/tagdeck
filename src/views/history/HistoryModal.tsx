/**
 * Edit history modal — the "map" of everything TagDeck has changed, newest
 * first. Each batch (one user action) can be expanded to see the per-track
 * before → after, and reverted with one click.
 */
import { useEffect, useState } from "react";
import { Modal } from "../../components/Modal";
import {
  History as HistoryIcon,
  Loader2,
  Undo2,
  X,
  ChevronRight,
  ChevronDown,
  Sparkles,
  FileText,
  Tag as TagIcon,
  Replace,
} from "lucide-react";
import {
  describeBatch,
  listHistory,
  revertBatch,
  PATH_FIELD,
  type EditSource,
  type HistoryBatch,
} from "../../lib/edit-history";
import { relativeTime } from "../../lib/format";

type Props = {
  open: boolean;
  onClose: () => void;
  onReverted?: (summary: string) => void;
};

const sourceIcon: Record<EditSource, React.ReactNode> = {
  manual: <TagIcon size={12} />,
  bulk: <TagIcon size={12} />,
  "find-replace": <Replace size={12} />,
  autofill: <Sparkles size={12} />,
  rename: <FileText size={12} />,
  undo: <Undo2 size={12} />,
};

export function HistoryModal({ open, onClose, onReverted }: Props) {
  const [batches, setBatches] = useState<HistoryBatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [reverting, setReverting] = useState<string | null>(null);

  const reload = async () => {
    setLoading(true);
    try {
      setBatches(await listHistory(200));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setExpanded(new Set());
      reload();
    }
  }, [open]);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const doRevert = async (b: HistoryBatch) => {
    setReverting(b.batch_id);
    try {
      const res = await revertBatch(b.batch_id);
      onReverted?.(
        res.errors.length === 0
          ? `Reverted ${res.reverted} change${res.reverted === 1 ? "" : "s"}.`
          : `Reverted ${res.reverted}, ${res.errors.length} error(s).`,
      );
      await reload();
    } finally {
      setReverting(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={!!reverting}
      label="Edit history"
      className="w-[680px] max-w-[94vw] max-h-[82vh] flex flex-col"
    >
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-2">
                <HistoryIcon size={16} className="text-[var(--color-accent)]" />
                <h2 className="text-[20px] text-[var(--color-text)]"
                    style={{ fontFamily: "var(--font-serif)" }}>
                  Edit history
                </h2>
              </div>
              <button
                onClick={onClose}
                disabled={!!reverting}
                aria-label="Close"
                className="w-7 h-7 rounded-full flex items-center justify-center
                           text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                           hover:bg-[var(--color-surface-hi)] transition-colors disabled:opacity-50"
              >
                <X size={14} />
              </button>
            </div>

            <div className="px-6 py-4 overflow-y-auto flex-1">
              {loading && (
                <div className="text-center py-10">
                  <Loader2 size={20} className="animate-spin text-[var(--color-accent)] mx-auto" />
                </div>
              )}
              {!loading && batches.length === 0 && (
                <p className="text-center py-10 text-[12px] text-[var(--color-text-dim)] italic">
                  No edits yet. Bulk edits, autofill, and renames will show up
                  here — and you'll be able to take any of them back.
                </p>
              )}
              <div className="space-y-1.5">
                {batches.map((b) => {
                  const isOpen = expanded.has(b.batch_id);
                  return (
                    <div
                      key={b.batch_id}
                      className="rounded-md border border-[var(--color-border-quiet)]
                                 bg-[var(--color-surface-low)] overflow-hidden"
                      style={{ opacity: b.fully_undone ? 0.55 : 1 }}
                    >
                      <div className="flex items-center gap-2 px-3 py-2">
                        <button
                          onClick={() => toggle(b.batch_id)}
                          className="text-[var(--color-text-dim)] hover:text-[var(--color-text)]"
                        >
                          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </button>
                        <span className="text-[var(--color-text-dim)]">
                          {sourceIcon[b.source]}
                        </span>
                        <span className="text-[12.5px] text-[var(--color-text)] flex-1">
                          {describeBatch(b)}
                          {b.fully_undone && (
                            <span className="ml-2 text-[10px] text-[var(--color-text-dim)] uppercase tracking-wide">
                              reverted
                            </span>
                          )}
                        </span>
                        <span className="text-[10px] text-[var(--color-text-dim)]">
                          {relativeTime(b.ts)}
                        </span>
                        {!b.fully_undone && (
                          <button
                            onClick={() => doRevert(b)}
                            disabled={!!reverting}
                            className="flex items-center gap-1 px-2 py-1 rounded
                                       text-[10px] tracking-[0.14em] uppercase font-semibold
                                       border border-[var(--color-border)]
                                       text-[var(--color-text-dim)]
                                       hover:border-[var(--color-accent-quiet)]
                                       hover:text-[var(--color-accent)] transition-colors
                                       disabled:opacity-50"
                          >
                            {reverting === b.batch_id ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : (
                              <Undo2 size={10} />
                            )}
                            Revert
                          </button>
                        )}
                      </div>
                      {isOpen && (
                        <div className="px-3 pb-2.5 pt-0.5 space-y-0.5 border-t border-[var(--color-border-quiet)]">
                          {b.entries.slice(0, 60).map((e) => (
                            <div
                              key={e.id}
                              className="text-[10.5px] flex items-center gap-2"
                              style={{ opacity: e.undone ? 0.5 : 1 }}
                            >
                              <span className="text-[var(--color-text-dim)] uppercase tracking-wide w-[64px] shrink-0">
                                {e.field === PATH_FIELD ? "file" : e.field}
                              </span>
                              <span className="text-[var(--color-text-dim)] truncate flex-1 text-right">
                                {fmt(e.old_value, e.field)}
                              </span>
                              <ChevronRight size={9} className="text-[var(--color-text-dim)] shrink-0" />
                              <span className="text-[var(--color-text-quiet)] truncate flex-1">
                                {fmt(e.new_value, e.field)}
                              </span>
                            </div>
                          ))}
                          {b.entries.length > 60 && (
                            <p className="text-[10px] text-[var(--color-text-dim)] italic pt-1">
                              …and {b.entries.length - 60} more.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
    </Modal>
  );
}

/** For path fields, show just the filename; for others, the value or "∅". */
function fmt(v: string | null, field: string): string {
  if (v == null || v === "") return "∅";
  if (field === PATH_FIELD) return v.split("/").pop() ?? v;
  return v;
}

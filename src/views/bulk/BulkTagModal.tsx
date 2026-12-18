/**
 * Bulk tag / metadata editor — applies an operation across all
 * currently-selected library tracks. Three tabs: apply tag, remove
 * tag, edit field. Each tab calls into lib/bulk-edit.ts and reports
 * progress + a final toast-friendly summary.
 */
import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { Modal } from "../../components/Modal";
import {
  Edit3,
  Loader2,
  Plus,
  Tag as TagIcon,
  X,
  XCircle,
} from "lucide-react";
import {
  applyTagToTracks,
  loadCommonTagsForSelection,
  queueFieldEdit,
  removeTagFromTracks,
  type BulkProgress,
  type BulkResult,
  type FieldName,
} from "../../lib/bulk-edit";
import {
  createTag,
  deterministicColor,
  listAllTags,
  type Tag,
} from "../../lib/tags";

const FIELDS: { name: FieldName; label: string }[] = [
  { name: "artist", label: "Artist" },
  { name: "title", label: "Title" },
  { name: "album", label: "Album" },
  { name: "year", label: "Year" },
  { name: "genre", label: "Genre" },
  { name: "bpm", label: "BPM" },
  { name: "key", label: "Key" },
  { name: "energy", label: "Energy" },
  { name: "comment", label: "Comment" },
];

type Tab = "apply" | "remove" | "edit";

type Props = {
  open: boolean;
  onClose: () => void;
  paths: string[];
};

export function BulkTagModal({ open, onClose, paths }: Props) {
  const [tab, setTab] = useState<Tab>("apply");
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [commonTags, setCommonTags] = useState<Tag[]>([]);
  const [pickedApply, setPickedApply] = useState<number | null>(null);
  const [pickedRemove, setPickedRemove] = useState<number | null>(null);
  const [newTagName, setNewTagName] = useState("");
  const [field, setField] = useState<FieldName>("genre");
  const [newValue, setNewValue] = useState("");
  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [findReplaceMode, setFindReplaceMode] = useState(false);
  const [progress, setProgress] = useState<BulkProgress | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!open) return;
    setProgress(null);
    setResult(null);
    setNewTagName("");
    setNewValue("");
    setFindText("");
    setReplaceText("");
    listAllTags().then(setAllTags);
    loadCommonTagsForSelection(paths).then(setCommonTags);
  }, [open, paths]);

  const doApplyTag = async () => {
    let tagId = pickedApply;
    if (!tagId && newTagName.trim()) {
      const created = await createTag(newTagName.trim());
      tagId = created.id;
      setAllTags(await listAllTags());
    }
    if (!tagId) return;
    setRunning(true);
    setResult(null);
    const res = await applyTagToTracks(paths, tagId, setProgress);
    setResult(res);
    setRunning(false);
  };

  const doRemoveTag = async () => {
    if (!pickedRemove) return;
    setRunning(true);
    setResult(null);
    const res = await removeTagFromTracks(paths, pickedRemove, setProgress);
    setResult(res);
    setRunning(false);
  };

  const doEditField = async () => {
    setRunning(true);
    setResult(null);
    const res = await queueFieldEdit(paths, field, newValue || null, {
      findReplace: findReplaceMode
        ? { find: findText, replace: replaceText }
        : undefined,
      onProgress: setProgress,
    });
    setResult(res);
    setRunning(false);
  };

  const tabConfig: Record<Tab, { label: string; icon: React.ReactNode }> = useMemo(
    () => ({
      apply: { label: "Apply tag", icon: <TagIcon size={13} /> },
      remove: { label: "Remove tag", icon: <XCircle size={13} /> },
      edit: { label: "Edit field", icon: <Edit3 size={13} /> },
    }),
    [],
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={running}
      label="Bulk edit"
      overlayClassName="items-start pt-24"
      className="w-[640px] max-w-[92vw]"
    >
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div>
                <h2 className="text-[20px] text-[var(--color-text)]"
                    style={{ fontFamily: "var(--font-serif)" }}>
                  Bulk edit
                </h2>
                <p className="text-[11px] text-[var(--color-text-quiet)] mt-0.5">
                  {paths.length.toLocaleString()} track
                  {paths.length === 1 ? "" : "s"} selected
                </p>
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

            {/* Tabs */}
            <div className="flex border-b border-[var(--color-border-quiet)]">
              {(Object.keys(tabConfig) as Tab[]).map((t) => {
                const active = tab === t;
                return (
                  <button
                    key={t}
                    onClick={() => setTab(t)}
                    className={`flex-1 flex items-center justify-center gap-2 py-2.5
                                text-[10.5px] tracking-[0.18em] uppercase font-semibold
                                transition-colors
                                ${
                                  active
                                    ? "text-[var(--color-accent)] border-b-2 border-[var(--color-accent)]"
                                    : "text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]"
                                }`}
                  >
                    {tabConfig[t].icon}
                    {tabConfig[t].label}
                  </button>
                );
              })}
            </div>

            {/* Body */}
            <div className="px-6 py-5 space-y-4 min-h-[260px]">
              {tab === "apply" && (
                <ApplyTagPanel
                  allTags={allTags}
                  pickedId={pickedApply}
                  onPick={setPickedApply}
                  newName={newTagName}
                  onNewNameChange={setNewTagName}
                />
              )}
              {tab === "remove" && (
                <RemoveTagPanel
                  commonTags={commonTags}
                  pickedId={pickedRemove}
                  onPick={setPickedRemove}
                />
              )}
              {tab === "edit" && (
                <EditFieldPanel
                  field={field}
                  onFieldChange={setField}
                  newValue={newValue}
                  onNewValueChange={setNewValue}
                  findReplaceMode={findReplaceMode}
                  onFindReplaceModeChange={setFindReplaceMode}
                  findText={findText}
                  onFindTextChange={setFindText}
                  replaceText={replaceText}
                  onReplaceTextChange={setReplaceText}
                />
              )}

              {progress && (
                <div className="text-[11px] text-[var(--color-text-quiet)]">
                  {progress.done.toLocaleString()} of{" "}
                  {progress.total.toLocaleString()} processed
                </div>
              )}
              {result && (
                <div
                  className={`text-[11px] px-3 py-2 rounded-md ${
                    result.errors === 0
                      ? "bg-[var(--color-accent)]/8 text-[var(--color-accent)] border border-[var(--color-accent-quiet)]"
                      : "bg-[rgba(var(--color-error-rgb),0.08)] text-[var(--color-error)] border border-[rgba(var(--color-error-rgb),0.3)]"
                  }`}
                >
                  {result.errors === 0
                    ? `Done — ${result.applied ?? result.removed ?? result.queued ?? 0} tracks updated.`
                    : `${result.errors} errors. ${result.errorMessages.slice(0, 2).join(" · ")}`}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-3 border-t border-[var(--color-border-quiet)]
                            flex items-center justify-between
                            bg-[var(--color-surface-low)]">
              <span className="text-[10.5px] text-[var(--color-text-dim)]">
                {tab === "edit"
                  ? "Edits queue to pending_tag_edits — Sync edits flushes to ID3."
                  : "Tag changes apply immediately."}
              </span>
              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={() =>
                  tab === "apply"
                    ? doApplyTag()
                    : tab === "remove"
                    ? doRemoveTag()
                    : doEditField()
                }
                disabled={
                  running ||
                  (tab === "apply" && !pickedApply && !newTagName.trim()) ||
                  (tab === "remove" && !pickedRemove) ||
                  (tab === "edit" &&
                    !findReplaceMode &&
                    newValue === "" &&
                    !pickedRemove)
                }
                className="flex items-center gap-2 px-4 py-2 rounded-md
                           bg-[var(--color-accent)] text-[var(--color-bg)]
                           text-[11px] tracking-[0.22em] uppercase font-semibold
                           hover:brightness-110 transition-colors
                           disabled:opacity-50"
              >
                {running ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : null}
                Apply
              </motion.button>
            </div>
    </Modal>
  );
}

function ApplyTagPanel({
  allTags,
  pickedId,
  onPick,
  newName,
  onNewNameChange,
}: {
  allTags: Tag[];
  pickedId: number | null;
  onPick: (id: number | null) => void;
  newName: string;
  onNewNameChange: (n: string) => void;
}) {
  return (
    <div className="space-y-3">
      <div>
        <Label>Pick an existing tag</Label>
        <div className="flex flex-wrap gap-1.5">
          {allTags.length === 0 && (
            <span className="text-[11px] text-[var(--color-text-dim)] italic">
              No tags yet — create one below.
            </span>
          )}
          {allTags.map((t) => {
            const active = pickedId === t.id;
            const color = t.color ?? deterministicColor(t.name);
            return (
              <button
                key={t.id}
                onClick={() => onPick(active ? null : t.id)}
                className="px-2 py-1 rounded-md text-[11px] tracking-wide
                           transition-colors border"
                style={{
                  background: active ? color : "transparent",
                  color: active ? "var(--color-bg)" : color,
                  borderColor: color,
                }}
              >
                {t.name}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <Label>Or create a new tag</Label>
        <div className="flex items-center gap-2">
          <input
            value={newName}
            onChange={(e) => onNewNameChange(e.target.value)}
            placeholder="wedding-banger / club-ready / …"
            className="flex-1 bg-[var(--color-bg)]
                       border border-[var(--color-border)] rounded-md
                       px-3 py-2 text-[12.5px]
                       text-[var(--color-text)]
                       focus:outline-none focus:border-[var(--color-accent)]"
          />
          <Plus size={14} className="text-[var(--color-text-dim)]" />
        </div>
      </div>
    </div>
  );
}

function RemoveTagPanel({
  commonTags,
  pickedId,
  onPick,
}: {
  commonTags: Tag[];
  pickedId: number | null;
  onPick: (id: number | null) => void;
}) {
  return (
    <div className="space-y-3">
      <Label>Tags present on selected tracks</Label>
      {commonTags.length === 0 ? (
        <p className="text-[11px] text-[var(--color-text-dim)] italic">
          None of the selected tracks have any tags yet.
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {commonTags.map((t) => {
            const active = pickedId === t.id;
            const color = t.color ?? deterministicColor(t.name);
            return (
              <button
                key={t.id}
                onClick={() => onPick(active ? null : t.id)}
                className="px-2 py-1 rounded-md text-[11px] tracking-wide
                           transition-colors border"
                style={{
                  background: active ? color : "transparent",
                  color: active ? "var(--color-bg)" : color,
                  borderColor: color,
                }}
              >
                {t.name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function EditFieldPanel({
  field,
  onFieldChange,
  newValue,
  onNewValueChange,
  findReplaceMode,
  onFindReplaceModeChange,
  findText,
  onFindTextChange,
  replaceText,
  onReplaceTextChange,
}: {
  field: FieldName;
  onFieldChange: (f: FieldName) => void;
  newValue: string;
  onNewValueChange: (v: string) => void;
  findReplaceMode: boolean;
  onFindReplaceModeChange: (b: boolean) => void;
  findText: string;
  onFindTextChange: (s: string) => void;
  replaceText: string;
  onReplaceTextChange: (s: string) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[180px_1fr] gap-3 items-end">
        <div>
          <Label>Field</Label>
          <select
            value={field}
            onChange={(e) => onFieldChange(e.target.value as FieldName)}
            className="w-full bg-[var(--color-bg)]
                       border border-[var(--color-border)] rounded-md
                       px-2 py-2 text-[12.5px]
                       text-[var(--color-text)]
                       focus:outline-none focus:border-[var(--color-accent)]"
          >
            {FIELDS.map((f) => (
              <option key={f.name} value={f.name}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <div className="flex items-center justify-between">
            <Label>
              {findReplaceMode ? "Find & replace" : "New value"}
            </Label>
            <label className="text-[10.5px] text-[var(--color-text-dim)] flex items-center gap-1">
              <input
                type="checkbox"
                checked={findReplaceMode}
                onChange={(e) => onFindReplaceModeChange(e.target.checked)}
                className="accent-[var(--color-accent)]"
              />
              find &amp; replace mode
            </label>
          </div>
          {findReplaceMode ? (
            <div className="grid grid-cols-2 gap-2">
              <input
                value={findText}
                onChange={(e) => onFindTextChange(e.target.value)}
                placeholder="find"
                className="bg-[var(--color-bg)]
                           border border-[var(--color-border)] rounded-md
                           px-3 py-2 text-[12.5px]
                           text-[var(--color-text)]
                           focus:outline-none focus:border-[var(--color-accent)]"
              />
              <input
                value={replaceText}
                onChange={(e) => onReplaceTextChange(e.target.value)}
                placeholder="replace with"
                className="bg-[var(--color-bg)]
                           border border-[var(--color-border)] rounded-md
                           px-3 py-2 text-[12.5px]
                           text-[var(--color-text)]
                           focus:outline-none focus:border-[var(--color-accent)]"
              />
            </div>
          ) : (
            <input
              value={newValue}
              onChange={(e) => onNewValueChange(e.target.value)}
              placeholder="new value (empty = clear)"
              className="w-full bg-[var(--color-bg)]
                         border border-[var(--color-border)] rounded-md
                         px-3 py-2 text-[12.5px]
                         text-[var(--color-text)]
                         focus:outline-none focus:border-[var(--color-accent)]"
            />
          )}
        </div>
      </div>
      <p className="text-[10.5px] text-[var(--color-text-dim)]">
        Field edits queue to <code>pending_tag_edits</code>. Run{" "}
        <strong>Sync edits</strong> (footer link) afterwards to flush them
        to the actual ID3 tags.
      </p>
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

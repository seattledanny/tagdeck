/**
 * Save-as-crate modal — "I filtered the library, now turn the result
 * into a real Serato crate."
 *
 * Modes:
 *   • New crate   → writes a brand-new .crate file
 *   • Add to existing → appends tracks (deduped) to a chosen crate
 *
 * Dynamic toggle (only on "New crate"):
 *   When checked, also persists the FilterState + query as a
 *   `SavedList` with a `RuleSet`, so the crate can be re-evaluated
 *   against the current library later. Doesn't affect the .crate file
 *   itself — Serato has no concept of smart crates, so the snapshot is
 *   what loads into Serato.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { CheckCircle2, FolderPlus, FolderTree, Save, Sparkles, X } from "lucide-react";
import { Modal } from "../../components/Modal";
import { useMotion } from "../../hooks/useMotion";
import type { Track } from "../../lib/db";
import { writeCrateFromTracks } from "../../lib/crate-writer";
import { loadCrates } from "../../lib/serato-reader";
import {
  filterStateToRuleSet,
  isLossyConversion,
} from "../../lib/filter-to-ruleset";
import { createSavedList } from "../../lib/saved-lists";
import type { FilterState } from "../../components/filters";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Filtered Track[] that will land in the crate. */
  tracks: Track[];
  /** Current filter spec — persisted to the smart-crate ruleset when
   *  "Make dynamic" is checked. */
  filters: FilterState;
  /** Free-text search portion — also folded into the ruleset. */
  query: string;
  /** Active drive root (e.g. `/Volumes/My Music Drive`). Required for
   *  writing to `_Serato_/Subcrates`. */
  drivePath: string | null;
  /** User-facing summary chips describing the filter — e.g.
   *  ["BPM 120-139", "Decade 2010s", "Genre Pop"]. Just labels. */
  filterChips: string[];
  /** Toast hook for the success / failure flash. */
  onToast: (msg: string, ms?: number) => void;
};

type Mode = "new" | "existing";

export function SaveAsCrateModal({
  open,
  onClose,
  tracks,
  filters,
  query,
  drivePath,
  filterChips,
  onToast,
}: Props) {
  const m = useMotion();
  const [mode, setMode] = useState<Mode>("new");
  const [name, setName] = useState("");
  const [dynamic, setDynamic] = useState(false);
  const [existing, setExisting] = useState<string[]>([]);
  const [existingChoice, setExistingChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement | null>(null);

  // Reset on each open. Critical — otherwise a previous "saved" state
  // sticks around and the next open looks pre-filled.
  useEffect(() => {
    if (!open) return;
    setMode("new");
    setName("");
    setDynamic(false);
    setExistingChoice("");
    setBusy(false);
    // Focus into the name input. The Modal shell focuses the first
    // focusable element automatically, but we want the input
    // specifically (the existing-crate dropdown wins focus otherwise
    // when it's visible).
    const t = window.setTimeout(() => nameRef.current?.focus(), 60);
    return () => window.clearTimeout(t);
  }, [open]);

  // Lazy-load existing crate names whenever the modal opens with a
  // drive set. Same call used for the row hover popover so it's
  // already cached on the OS side after one open.
  useEffect(() => {
    if (!open || !drivePath) return;
    let cancelled = false;
    loadCrates(drivePath)
      .then((sum) => {
        if (cancelled) return;
        if (!sum.available) {
          setExisting([]);
          return;
        }
        const names = sum.crates
          .map((c) => (c.path && c.path.length > 0 ? c.path : c.name))
          .sort((a, b) => a.localeCompare(b));
        setExisting(names);
      })
      .catch(() => {
        if (!cancelled) setExisting([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, drivePath]);

  const lossy = useMemo(
    () => isLossyConversion(filters, query),
    [filters, query],
  );

  const canSave =
    !busy &&
    tracks.length > 0 &&
    drivePath != null &&
    (mode === "existing"
      ? existingChoice.trim().length > 0
      : name.trim().length > 0);

  async function handleSave() {
    if (!canSave || !drivePath) return;
    setBusy(true);
    try {
      const targetName =
        mode === "existing" ? existingChoice.trim() : name.trim();
      const report = await writeCrateFromTracks({
        drivePath,
        playlistName: targetName,
        tracks,
        appendToExisting: mode === "existing",
      });

      if (mode === "new" && dynamic) {
        const ruleSet = filterStateToRuleSet(filters, query);
        if (ruleSet) {
          await createSavedList({
            name: targetName,
            sourceText: query,
            selectedPaths: tracks.map((t) => t.path),
            ruleSet,
            targetCrateName: targetName,
            seratoLinkedCrate: targetName,
          });
        }
      }

      const verb = mode === "existing" ? "Updated" : "Saved";
      const dynBadge = mode === "new" && dynamic ? " · dynamic" : "";
      onToast(
        `${verb} "${targetName}"${dynBadge} · ${report.trackCount.toLocaleString()} track${
          report.trackCount === 1 ? "" : "s"
        } in crate`,
        3500,
      );
      onClose();
    } catch (err) {
      onToast(
        `Save failed · ${err instanceof Error ? err.message : String(err)}`,
        4500,
      );
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={busy}
      label="Save as crate"
      className="w-[520px] max-h-[90vh] flex flex-col bg-[var(--color-surface)]
                 border border-[var(--color-border)] rounded-lg
                 shadow-[0_24px_80px_rgba(0,0,0,0.55)]"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4 border-b border-[var(--color-border)]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <Save size={13} className="text-[var(--color-accent)]" />
            <span className="text-[10px] tracking-[0.24em] uppercase font-semibold text-[var(--color-text-dim)]">
              Save as crate
            </span>
          </div>
          <h2
            className="text-[var(--color-text)] tracking-tight"
            style={{ fontFamily: "var(--font-display)", fontSize: "22px", lineHeight: 1.1 }}
          >
            {tracks.length.toLocaleString()} track
            {tracks.length === 1 ? "" : "s"} ready
          </h2>
        </div>
        <button
          onClick={onClose}
          disabled={busy}
          className="w-7 h-7 rounded-md flex items-center justify-center
                     text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                     hover:bg-[var(--color-surface-hi)] transition-colors
                     disabled:opacity-40 disabled:cursor-not-allowed"
          aria-label="Close"
        >
          <X size={14} />
        </button>
      </div>

      {/* Filter chip summary */}
      {filterChips.length > 0 && (
        <div className="px-6 pt-3">
          <div className="text-[9.5px] tracking-[0.24em] uppercase font-semibold text-[var(--color-text-dim)] mb-2">
            From these filters
          </div>
          <div className="flex flex-wrap gap-1.5">
            {filterChips.map((chip, i) => (
              <motion.span
                key={chip}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...m.spring.gentle, delay: 0.02 * i }}
                className="px-2 py-0.5 rounded-md text-[10.5px]
                           bg-[var(--color-accent)]/10
                           text-[var(--color-accent)]
                           border border-[var(--color-accent-quiet)]"
              >
                {chip}
              </motion.span>
            ))}
          </div>
        </div>
      )}

      {/* Body */}
      <div className="px-6 py-4 flex flex-col gap-4 overflow-y-auto">
        {/* Mode picker */}
        <div className="grid grid-cols-2 gap-2">
          <ModeButton
            label="New crate"
            icon={<FolderPlus size={13} />}
            active={mode === "new"}
            onClick={() => setMode("new")}
          />
          <ModeButton
            label="Add to existing"
            icon={<FolderTree size={13} />}
            active={mode === "existing"}
            onClick={() => setMode("existing")}
            disabled={existing.length === 0}
          />
        </div>

        {/* Name input or existing-crate picker */}
        {mode === "new" ? (
          <div className="flex flex-col gap-1.5">
            <label className="text-[9.5px] tracking-[0.24em] uppercase font-semibold text-[var(--color-text-dim)]">
              Crate name
            </label>
            <input
              ref={nameRef}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Wedding 2026 · Late Night Dancefloor"
              disabled={busy}
              className="w-full px-3 py-2 rounded-md
                         bg-[var(--color-surface-low)]
                         border border-[var(--color-border)]
                         text-[13px] text-[var(--color-text)]
                         placeholder:text-[var(--color-text-dim)]
                         focus:outline-none
                         focus:border-[var(--color-accent)]
                         transition-colors"
              onKeyDown={(e) => {
                if (e.key === "Enter" && canSave) {
                  e.preventDefault();
                  void handleSave();
                }
              }}
            />
            <div className="text-[10.5px] text-[var(--color-text-dim)]">
              Use <span className="tabular">%%</span> as a folder separator for
              nested crates (e.g. <span className="tabular">Weddings%%2026</span>).
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <label className="text-[9.5px] tracking-[0.24em] uppercase font-semibold text-[var(--color-text-dim)]">
              Pick a crate
            </label>
            {existing.length === 0 ? (
              <div className="text-[12px] italic text-[var(--color-text-dim)]">
                No existing crates on this drive yet.
              </div>
            ) : (
              <select
                value={existingChoice}
                onChange={(e) => setExistingChoice(e.target.value)}
                disabled={busy}
                className="w-full px-3 py-2 rounded-md
                           bg-[var(--color-surface-low)]
                           border border-[var(--color-border)]
                           text-[13px] text-[var(--color-text)]
                           focus:outline-none
                           focus:border-[var(--color-accent)]
                           transition-colors"
              >
                <option value="">— Pick a crate —</option>
                {existing.map((path) => (
                  <option key={path} value={path}>
                    {path.replace(/%%/g, " / ")}
                  </option>
                ))}
              </select>
            )}
            <div className="text-[10.5px] text-[var(--color-text-dim)]">
              Existing tracks stay. New ones are appended (deduped).
            </div>
          </div>
        )}

        {/* Dynamic toggle — only on New crate */}
        {mode === "new" && (
          <DynamicToggle
            value={dynamic}
            onChange={setDynamic}
            disabled={busy}
            lossy={lossy}
          />
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-[var(--color-border)] bg-[var(--color-surface-low)]/50">
        <div className="text-[11px] text-[var(--color-text-dim)]">
          {drivePath ? (
            <>
              Writes to{" "}
              <span className="tabular">
                {drivePath.replace(/^.*\//, "")}/_Serato_/Subcrates/
              </span>
            </>
          ) : (
            <span className="text-[var(--color-warning,#f5a524)]">
              No drive selected
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="px-3 py-1.5 rounded-md text-[11.5px] tracking-[0.18em] uppercase font-semibold
                       text-[var(--color-text-quiet)]
                       hover:text-[var(--color-text)]
                       hover:bg-[var(--color-surface-hi)]
                       transition-colors
                       disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={() => void handleSave()}
            disabled={!canSave}
            className="flex items-center gap-2 px-4 py-1.5 rounded-md
                       text-[11.5px] tracking-[0.18em] uppercase font-semibold
                       bg-[var(--color-accent)] text-[var(--color-bg)]
                       hover:opacity-90 transition-opacity
                       disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy ? (
              <>
                <Sparkles size={12} className="animate-pulse" />
                <span>Saving…</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={12} />
                <span>Save crate</span>
              </>
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Mode button ───────────────────────────────────────────────────────────

function ModeButton({
  label,
  icon,
  active,
  onClick,
  disabled,
}: {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  const m = useMotion();
  return (
    <motion.button
      whileHover={!disabled && !active ? { y: -1 } : undefined}
      transition={m.spring.snappy}
      onClick={onClick}
      disabled={disabled}
      className={`flex items-center gap-2 px-3 py-2.5 rounded-md
                  text-[11.5px] tracking-[0.18em] uppercase font-semibold
                  border transition-colors
                  ${
                    active
                      ? "border-[var(--color-accent)] text-[var(--color-accent)] bg-[var(--color-accent)]/8"
                      : "border-[var(--color-border)] text-[var(--color-text-quiet)] hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]"
                  }
                  disabled:opacity-40 disabled:cursor-not-allowed`}
    >
      {icon}
      <span>{label}</span>
    </motion.button>
  );
}

// ─── Dynamic toggle ────────────────────────────────────────────────────────

function DynamicToggle({
  value,
  onChange,
  disabled,
  lossy,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  disabled: boolean;
  lossy: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!value)}
      disabled={disabled}
      className={`flex items-start gap-3 p-3 rounded-md text-left
                  border transition-colors
                  ${
                    value
                      ? "border-[var(--color-accent-quiet)] bg-[var(--color-accent)]/6"
                      : "border-[var(--color-border)] hover:border-[var(--color-accent-quiet)]"
                  }
                  disabled:opacity-40 disabled:cursor-not-allowed`}
    >
      <span
        className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center transition-colors shrink-0
                    ${
                      value
                        ? "border-[var(--color-accent)] bg-[var(--color-accent)]"
                        : "border-[var(--color-border)]"
                    }`}
      >
        {value && (
          <CheckCircle2 size={10} className="text-[var(--color-bg)]" />
        )}
      </span>
      <div className="flex-1 min-w-0">
        <div className="text-[12px] font-semibold text-[var(--color-text)]">
          Make this a dynamic crate
        </div>
        <div className="text-[11px] text-[var(--color-text-quiet)] mt-0.5 leading-relaxed">
          Saves the filter spec alongside the .crate file. Re-evaluates
          against the live library next time you open it from the Crates
          view — new tracks matching the filter get pulled in automatically.
        </div>
        {value && lossy && (
          <div className="mt-2 text-[10.5px] text-[var(--color-warning,#f5a524)] leading-relaxed">
            Heads up: your filter combines multiple OR-style axes (or has
            a field-prefix query). The dynamic spec will keep one OR axis
            and drop the rest — exact re-evaluation only works for simpler
            filters.
          </div>
        )}
      </div>
    </button>
  );
}

/**
 * Add Drive wizard.
 *
 * Three-step flow that's substantially smarter than the existing
 * "+ Add folder" path:
 *
 *   1. User picks a drive root via the native folder picker.
 *   2. We inspect the drive — detect `_Serato_/Library/location.sqlite`,
 *      list the immediate subdirectories (minus junk).
 *   3. User checks the folders they want indexed as music; we kick a
 *      scan against each. Serato data is loaded into the existing
 *      crates index automatically when the active drive points at it.
 *
 * UI is one modal; the steps swap content inside it so the user
 * always has the same destination + cancel target.
 */
import { useEffect, useState } from "react";
import { ImageIcon, Loader2 } from "lucide-react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import {
  inspectDirectory,
  type DirectoryInspection,
} from "../lib/scanner";
import { Modal } from "./Modal";

type Step = "picking" | "inspecting" | "choose" | "error";

export function AddDriveWizard({
  open,
  defaultDrivePath,
  onClose,
  onConfirm,
  pullCovers,
  onPullCoversChange,
}: {
  open: boolean;
  /** Optional pre-selected drive path (e.g. the active drive). */
  defaultDrivePath?: string | null;
  onClose: () => void;
  /** Called when the user confirms their selection. Host runs the
   *  actual scans + Serato pull. Wizard closes itself after firing. */
  onConfirm: (params: {
    drivePath: string;
    selectedFolders: string[];
    hasSerato: boolean;
    seratoPath: string | null;
    pullCovers: boolean;
  }) => void;
  pullCovers: boolean;
  onPullCoversChange: (next: boolean) => void;
}) {
  const [step, setStep] = useState<Step>("picking");
  const [drivePath, setDrivePath] = useState<string | null>(null);
  const [inspection, setInspection] = useState<DirectoryInspection | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  // Reset on close so a second open doesn't show stale state.
  useEffect(() => {
    if (!open) {
      setStep("picking");
      setDrivePath(null);
      setInspection(null);
      setSelected(new Set());
      setError(null);
    }
  }, [open]);

  // Kick the native picker as soon as the modal opens. The Modal shell
  // stays mounted to host the loading + checklist states that follow.
  useEffect(() => {
    if (!open || step !== "picking") return;
    let cancelled = false;
    (async () => {
      try {
        const picked = await openFolderDialog({
          directory: true,
          multiple: false,
          title: "Add drive — pick a drive root",
          defaultPath: defaultDrivePath ?? "/Volumes",
        });
        if (cancelled) return;
        if (!picked || typeof picked !== "string") {
          onClose();
          return;
        }
        setDrivePath(picked);
        setStep("inspecting");
      } catch (e) {
        if (cancelled) return;
        setError((e as Error).message);
        setStep("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, step, defaultDrivePath, onClose]);

  // Inspection pass once the drive is picked.
  useEffect(() => {
    if (step !== "inspecting" || !drivePath) return;
    let cancelled = false;
    (async () => {
      try {
        const result = await inspectDirectory(drivePath);
        if (cancelled) return;
        setInspection(result);
        // Default selection: every folder pre-checked. The user is
        // usually opting OUT of "Backups" / "Stems" / etc., not opting
        // IN one by one, so opt-out is the faster shape.
        setSelected(new Set(result.folders.map((f) => f.path)));
        setStep("choose");
      } catch (e) {
        if (cancelled) return;
        setError((e as Error).message);
        setStep("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [step, drivePath]);

  const toggle = (path: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  const selectAll = () => {
    if (!inspection) return;
    setSelected(new Set(inspection.folders.map((f) => f.path)));
  };
  const selectNone = () => setSelected(new Set());

  const driveName = drivePath
    ? drivePath.split("/").filter(Boolean).pop() || drivePath
    : "";

  return (
    <Modal
      open={open}
      onClose={onClose}
      label={`Add drive · ${driveName || "choose a drive"}`}
      className="w-[640px] max-h-[80vh] flex flex-col
                 bg-[var(--color-surface)] border border-[var(--color-border)]
                 rounded-lg overflow-hidden"
    >
      <header
        className="px-5 py-4 border-b border-[var(--color-border)]
                   flex items-center justify-between"
      >
        <div>
          <h2
            className="text-[10px] tracking-[0.28em] uppercase font-semibold
                       text-[var(--color-accent)]"
          >
            Add Drive
          </h2>
          <p className="text-[15px] text-[var(--color-text)] mt-1 truncate max-w-[480px]">
            {driveName || "Pick a drive to add"}
          </p>
          {drivePath && (
            <p className="text-[10.5px] font-mono text-[var(--color-text-dim)] mt-1 truncate max-w-[480px]">
              {drivePath}
            </p>
          )}
        </div>
        {inspection?.has_serato && (
          <div
            className="text-[9.5px] tracking-[0.22em] uppercase font-semibold
                       px-2 py-1 rounded
                       bg-[rgba(232,160,92,0.10)] text-[var(--color-accent)]
                       border border-[var(--color-accent-quiet)]"
            title={inspection.serato_path ?? "_Serato_/Library/location.sqlite"}
          >
            Serato Detected
          </div>
        )}
      </header>

      {(step === "picking" || step === "inspecting") && (
        <div className="flex-1 flex items-center justify-center gap-3 px-6 py-12 text-[var(--color-text-quiet)]">
          <Loader2 size={16} className="animate-spin" />
          <span className="text-[13px]">
            {step === "picking" ? "Waiting for drive…" : "Inspecting drive…"}
          </span>
        </div>
      )}

      {step === "error" && (
        <div className="flex-1 px-6 py-12 text-center">
          <p className="text-[13px] text-[var(--color-error)] mb-2">
            Couldn't read the drive.
          </p>
          <p className="text-[11px] text-[var(--color-text-dim)] font-mono">
            {error}
          </p>
        </div>
      )}

      {step === "choose" && inspection && (
        <>
          <div
            className="px-5 py-3 border-b border-[var(--color-border-quiet)]
                       flex items-center justify-between"
          >
            <div className="text-[11px] text-[var(--color-text-quiet)]">
              <b className="text-[var(--color-text)]">
                {inspection.folders.length}
              </b>{" "}
              folder{inspection.folders.length === 1 ? "" : "s"} on this drive.
              Check the ones you want indexed as music.
            </div>
            <div className="flex gap-2">
              <button
                onClick={selectAll}
                className="text-[10px] tracking-[0.22em] uppercase font-semibold
                           text-[var(--color-text-quiet)] hover:text-[var(--color-accent)]
                           transition-colors"
              >
                All
              </button>
              <span className="text-[var(--color-text-dim)]">·</span>
              <button
                onClick={selectNone}
                className="text-[10px] tracking-[0.22em] uppercase font-semibold
                           text-[var(--color-text-quiet)] hover:text-[var(--color-accent)]
                           transition-colors"
              >
                None
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-3 py-2">
            {inspection.folders.length === 0 ? (
              <div className="px-3 py-8 text-center text-[12px] text-[var(--color-text-dim)] italic">
                No top-level folders found on this drive.
              </div>
            ) : (
              inspection.folders.map((f) => {
                const checked = selected.has(f.path);
                return (
                  <button
                    key={f.path}
                    onClick={() => toggle(f.path)}
                    className={`w-full flex items-center gap-3 px-3 py-2 rounded-md
                                text-left transition-colors
                                ${
                                  checked
                                    ? "bg-[rgba(232,160,92,0.06)]"
                                    : "hover:bg-[var(--color-surface-hi)]"
                                }`}
                  >
                    <span
                      className={`w-[16px] h-[16px] rounded-[3px] border flex items-center justify-center
                                  shrink-0 transition-colors
                                  ${
                                    checked
                                      ? "bg-[var(--color-accent)] border-[var(--color-accent)] text-[var(--color-bg)]"
                                      : "border-[var(--color-border)]"
                                  }`}
                    >
                      {checked && "✓"}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13px] text-[var(--color-text)] truncate">
                        {f.name}
                      </div>
                      <div className="text-[10px] font-mono text-[var(--color-text-dim)] truncate">
                        {f.path}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <footer
            className="px-5 py-3 border-t border-[var(--color-border)]
                       bg-[var(--color-surface-low)]
                       flex items-center justify-between gap-3"
          >
            <label
              className={`flex items-center gap-2 text-[11px] tracking-[0.18em] uppercase font-semibold
                          select-none cursor-pointer
                          ${pullCovers ? "text-[var(--color-accent)]" : "text-[var(--color-text-quiet)] hover:text-[var(--color-text)]"}`}
            >
              <input
                type="checkbox"
                checked={pullCovers}
                onChange={(e) => onPullCoversChange(e.target.checked)}
                className="sr-only"
              />
              <span
                className={`w-[14px] h-[14px] rounded-[3px] border flex items-center justify-center
                            transition-colors text-[var(--color-bg)]
                            ${
                              pullCovers
                                ? "bg-[var(--color-accent)] border-[var(--color-accent)]"
                                : "border-[var(--color-border)]"
                            }`}
              >
                {pullCovers && "✓"}
              </span>
              <ImageIcon size={11} />
              Pull cover art
            </label>

            <div className="flex gap-2">
              <button
                onClick={onClose}
                className="px-3 py-1.5 rounded-md
                           border border-[var(--color-border)]
                           text-[10px] tracking-[0.22em] uppercase font-semibold
                           text-[var(--color-text-quiet)] hover:text-[var(--color-text)]
                           transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  if (!drivePath) return;
                  onConfirm({
                    drivePath,
                    selectedFolders: Array.from(selected),
                    hasSerato: inspection.has_serato,
                    seratoPath: inspection.serato_path,
                    pullCovers,
                  });
                }}
                disabled={selected.size === 0}
                className="px-3 py-1.5 rounded-md font-semibold
                           text-[10px] tracking-[0.22em] uppercase
                           bg-[var(--color-accent)] text-[var(--color-bg)]
                           hover:brightness-110 disabled:opacity-40
                           disabled:cursor-not-allowed transition"
              >
                Scan {selected.size} folder{selected.size === 1 ? "" : "s"}
              </button>
            </div>
          </footer>
        </>
      )}
    </Modal>
  );
}

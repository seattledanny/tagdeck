/**
 * Serato Import Wizard.
 *
 * Three-step modal that mirrors a Serato library into the active drive's
 * `library.db`:
 *
 *   1. Auto-discover every Serato library currently mounted
 *      (`~/Music/_Serato_` + every `/Volumes/*​/_Serato_`).
 *   2. User picks one (or hits "Browse" for a custom path).
 *   3. Populate `serato_crate` / `serato_enrichment` /
 *      `serato_crate_membership` in library.db. Show counts on completion.
 *
 * Decoupled from "active drive" so the user can pull crates from a
 * portable Serato drive even when their music files live elsewhere.
 */
import { useEffect, useState } from "react";
import { Loader2, RefreshCcw } from "lucide-react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import {
  discoverSeratoLibraries,
  populateSeratoSql,
  type PopulateReport,
  type SeratoLibraryHit,
} from "../lib/scanner";
import { Modal } from "./Modal";

type Step = "discovering" | "choose" | "importing" | "done" | "error";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function SeratoImportWizard({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  /** Fires after a successful import — host should rerun crate
   *  loading + bump the tracks state so the column updates. */
  onImported: (report: PopulateReport) => void;
}) {
  const [step, setStep] = useState<Step>("discovering");
  const [hits, setHits] = useState<SeratoLibraryHit[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [report, setReport] = useState<PopulateReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Re-discover on every open so newly-mounted drives show up.
  useEffect(() => {
    if (!open) {
      setStep("discovering");
      setHits([]);
      setSelected(null);
      setReport(null);
      setError(null);
      return;
    }
    discover();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const discover = async () => {
    setStep("discovering");
    try {
      const found = await discoverSeratoLibraries();
      setHits(found);
      setSelected(found[0]?.root ?? null);
      setStep("choose");
    } catch (e) {
      setError((e as Error).message);
      setStep("error");
    }
  };

  const browseManual = async () => {
    try {
      const picked = await openFolderDialog({
        directory: true,
        multiple: false,
        title: "Pick a Serato drive root (the folder that contains _Serato_)",
        defaultPath: "/Volumes",
      });
      if (!picked || typeof picked !== "string") return;
      // Reuse the discover endpoint by faking a hit; the Rust side
      // will validate that `_Serato_/Library/location.sqlite` exists.
      const fake: SeratoLibraryHit = {
        label: picked.split("/").filter(Boolean).pop() || picked,
        root: picked,
        sqlite_path: `${picked}/_Serato_/Library/location.sqlite`,
        sqlite_bytes: 0,
        crate_files: 0,
        has_history: false,
      };
      setHits((prev) => {
        if (prev.some((h) => h.root === picked)) return prev;
        return [...prev, fake];
      });
      setSelected(picked);
    } catch (e) {
      setError((e as Error).message);
      setStep("error");
    }
  };

  const runImport = async () => {
    if (!selected) return;
    setStep("importing");
    try {
      const r = await populateSeratoSql(selected);
      setReport(r);
      setStep("done");
      onImported(r);
    } catch (e) {
      setError((e as Error).message);
      setStep("error");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      label="Serato Library Import"
      className="w-[680px] max-h-[80vh] flex flex-col
                 bg-[var(--color-surface)] border border-[var(--color-border)]
                 rounded-lg overflow-hidden"
    >
      <header className="px-5 py-4 border-b border-[var(--color-border)]">
        <h2
          className="text-[10px] tracking-[0.28em] uppercase font-semibold
                     text-[var(--color-accent)]"
        >
          Serato Library Import
        </h2>
        <p className="text-[15px] text-[var(--color-text)] mt-1">
          {step === "done"
            ? "Imported successfully"
            : step === "importing"
              ? "Mirroring crates into your library…"
              : "Pick a Serato library to mirror crates from"}
        </p>
        <p className="text-[11px] text-[var(--color-text-quiet)] mt-1.5 leading-relaxed">
          Writes <code>serato_crate</code>, <code>serato_enrichment</code>, and{" "}
          <code>serato_crate_membership</code> into the active drive's library
          database so the Crates column survives restarts — and so Serato data
          on a different drive than your music still binds correctly.
        </p>
      </header>

      {step === "discovering" && (
        <div className="flex-1 flex items-center justify-center gap-3 px-6 py-16 text-[var(--color-text-quiet)]">
          <Loader2 size={16} className="animate-spin" />
          <span className="text-[13px]">Scanning for Serato libraries…</span>
        </div>
      )}

      {step === "choose" && (
        <>
          <div className="flex-1 overflow-y-auto px-3 py-3">
            {hits.length === 0 ? (
              <div className="px-3 py-10 text-center text-[12px] text-[var(--color-text-dim)] italic">
                No Serato libraries found in <code>~/Music</code> or any{" "}
                <code>/Volumes/*</code>. Plug in your Serato drive (or use
                Browse) and try Refresh.
              </div>
            ) : (
              hits.map((h) => {
                const checked = selected === h.root;
                return (
                  <button
                    key={h.root}
                    onClick={() => setSelected(h.root)}
                    className={`w-full flex items-start gap-3 px-3 py-3 rounded-md text-left
                                transition-colors mb-1
                                ${
                                  checked
                                    ? "bg-[rgba(232,160,92,0.10)]"
                                    : "hover:bg-[var(--color-surface-hi)]"
                                }`}
                  >
                    <span
                      className={`mt-0.5 w-[16px] h-[16px] rounded-full border flex items-center justify-center shrink-0
                                  ${
                                    checked
                                      ? "border-[var(--color-accent)] bg-[var(--color-accent)]"
                                      : "border-[var(--color-border)]"
                                  }`}
                    >
                      {checked && (
                        <span className="w-[6px] h-[6px] rounded-full bg-[var(--color-bg)]" />
                      )}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-[13.5px] text-[var(--color-text)] font-semibold truncate">
                          {h.label}
                        </span>
                        <span className="text-[10px] tracking-[0.18em] uppercase text-[var(--color-text-dim)] shrink-0">
                          {formatBytes(h.sqlite_bytes)}
                        </span>
                      </div>
                      <div className="text-[10.5px] font-mono text-[var(--color-text-dim)] truncate mt-0.5">
                        {h.root}
                      </div>
                      <div className="text-[10.5px] text-[var(--color-text-quiet)] mt-1.5 flex gap-3">
                        <span>{h.crate_files.toLocaleString()} .crate files</span>
                        {h.has_history && (
                          <span className="text-[var(--color-accent)]">
                            History available
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <footer
            className="px-5 py-3 border-t border-[var(--color-border)]
                       bg-[var(--color-surface-low)] flex items-center justify-between"
          >
            <div className="flex gap-2">
              <button
                onClick={discover}
                title="Re-scan for newly-mounted drives"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md
                           border border-[var(--color-border)]
                           text-[10px] tracking-[0.22em] uppercase font-semibold
                           text-[var(--color-text-quiet)]
                           hover:text-[var(--color-text)]
                           transition-colors"
              >
                <RefreshCcw size={11} /> Refresh
              </button>
              <button
                onClick={browseManual}
                className="px-3 py-1.5 rounded-md border border-[var(--color-border)]
                           text-[10px] tracking-[0.22em] uppercase font-semibold
                           text-[var(--color-text-quiet)]
                           hover:text-[var(--color-text)]
                           transition-colors"
              >
                Browse…
              </button>
            </div>

            <div className="flex gap-2">
              <button
                onClick={onClose}
                className="px-3 py-1.5 rounded-md border border-[var(--color-border)]
                           text-[10px] tracking-[0.22em] uppercase font-semibold
                           text-[var(--color-text-quiet)]
                           hover:text-[var(--color-text)]
                           transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={runImport}
                disabled={!selected}
                className="px-3 py-1.5 rounded-md font-semibold
                           text-[10px] tracking-[0.22em] uppercase
                           bg-[var(--color-accent)] text-[var(--color-bg)]
                           hover:brightness-110 disabled:opacity-40
                           disabled:cursor-not-allowed transition"
              >
                Import
              </button>
            </div>
          </footer>
        </>
      )}

      {step === "importing" && (
        <div className="flex-1 flex items-center justify-center gap-3 px-6 py-16 text-[var(--color-text-quiet)]">
          <Loader2 size={16} className="animate-spin" />
          <span className="text-[13px]">Importing…</span>
        </div>
      )}

      {step === "done" && report && (
        <>
          <div className="flex-1 px-6 py-8 grid grid-cols-2 gap-3 content-start">
            <ReportRow k="Crates imported" v={report.crates_imported} accent />
            <ReportRow k="Tracks indexed" v={report.assets_imported} />
            <ReportRow
              k="Tracks resolved"
              v={`${report.assets_resolved.toLocaleString()} / ${report.assets_imported.toLocaleString()}`}
            />
            <ReportRow
              k="Memberships"
              v={report.memberships_imported}
            />
            <div className="col-span-2 text-[11px] text-[var(--color-text-dim)] mt-3 leading-relaxed">
              Done in {(report.elapsed_ms / 1000).toFixed(1)}s. The Crates
              column should fill in immediately — if not, refresh the window.
              {report.assets_resolved < report.assets_imported && (
                <>
                  {" "}
                  {(
                    report.assets_imported - report.assets_resolved
                  ).toLocaleString()}{" "}
                  Serato tracks couldn't be matched to a file in this
                  library — usually because they live on a drive that isn't
                  in TagDeck. They're stored regardless.
                </>
              )}
            </div>
          </div>
          <footer
            className="px-5 py-3 border-t border-[var(--color-border)]
                       bg-[var(--color-surface-low)] flex justify-end"
          >
            <button
              onClick={onClose}
              className="px-3 py-1.5 rounded-md font-semibold
                         text-[10px] tracking-[0.22em] uppercase
                         bg-[var(--color-accent)] text-[var(--color-bg)]"
            >
              Done
            </button>
          </footer>
        </>
      )}

      {step === "error" && (
        <>
          <div className="flex-1 px-6 py-10 text-center">
            <p className="text-[14px] text-[var(--color-error)] mb-2 font-semibold">
              Serato import failed.
            </p>
            <p className="text-[11px] font-mono text-[var(--color-text-dim)] whitespace-pre-wrap">
              {error}
            </p>
          </div>
          <footer
            className="px-5 py-3 border-t border-[var(--color-border)]
                       bg-[var(--color-surface-low)] flex justify-between"
          >
            <button
              onClick={discover}
              className="px-3 py-1.5 rounded-md border border-[var(--color-border)]
                         text-[10px] tracking-[0.22em] uppercase font-semibold
                         text-[var(--color-text-quiet)] hover:text-[var(--color-text)]
                         transition-colors"
            >
              Retry
            </button>
            <button
              onClick={onClose}
              className="px-3 py-1.5 rounded-md border border-[var(--color-border)]
                         text-[10px] tracking-[0.22em] uppercase font-semibold
                         text-[var(--color-text-quiet)]"
            >
              Close
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}

function ReportRow({
  k,
  v,
  accent = false,
}: {
  k: string;
  v: string | number;
  accent?: boolean;
}) {
  const display = typeof v === "number" ? v.toLocaleString() : v;
  return (
    <div
      className="flex flex-col gap-1 px-3 py-2 rounded-md
                 bg-[var(--color-surface-low)] border border-[var(--color-border-quiet)]"
    >
      <span className="text-[9px] tracking-[0.22em] uppercase font-semibold text-[var(--color-text-dim)]">
        {k}
      </span>
      <span
        className={`text-[18px] tabular ${
          accent ? "text-[var(--color-accent)]" : "text-[var(--color-text)]"
        }`}
        style={{ fontFamily: "var(--font-display)" }}
      >
        {display}
      </span>
    </div>
  );
}

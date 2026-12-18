/**
 * Reports modal — pre-built report templates over the library + plays +
 * ratings + events tables, with CSV export to ~/Downloads. Mounted by
 * App.tsx + opened from a Cmd+K command and the Analytics page.
 */
import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { Modal } from "../../components/Modal";
import {
  Download,
  FileBarChart,
  Loader2,
  Play,
  X,
} from "lucide-react";
import {
  downloadCsv,
  REPORT_CATALOG,
  runReport,
  type DateRange,
  type ReportName,
  type ReportResult,
} from "../../lib/reports";
import type { Track } from "../../lib/db";

type Props = {
  open: boolean;
  onClose: () => void;
  library: Track[];
};

export function ReportsModal({ open, onClose, library }: Props) {
  const [picked, setPicked] = useState<ReportName | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limit, setLimit] = useState(50);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ReportResult | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);


  // Reset transient state when the modal opens.
  useEffect(() => {
    if (open) {
      setResult(null);
      setExportMsg(null);
    }
  }, [open]);

  const pickedDef = useMemo(
    () => REPORT_CATALOG.find((r) => r.name === picked) ?? null,
    [picked],
  );

  const run = async () => {
    if (!picked) return;
    setRunning(true);
    setResult(null);
    setExportMsg(null);
    try {
      const dateRange: DateRange =
        from && to ? { from, to } : null;
      const r = await runReport(picked, { dateRange, limit, library });
      setResult(r);
    } catch (e) {
      setResult({
        name: picked,
        headers: ["_error"],
        rows: [{ _error: (e as Error).message }],
        generated_at: Date.now(),
        date_range: null,
      });
    } finally {
      setRunning(false);
    }
  };

  const exportCsv = async () => {
    if (!result) return;
    try {
      const dest = await downloadCsv(result);
      setExportMsg(dest ? `Saved → ${dest}` : "Downloaded");
      setTimeout(() => setExportMsg(null), 4000);
    } catch (e) {
      setExportMsg(`Export failed: ${(e as Error).message}`);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      label="Reports"
      className="w-[1040px] max-w-[95vw] h-[78vh] flex flex-col"
    >
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-2">
                <FileBarChart size={16} className="text-[var(--color-accent)]" />
                <h2 className="text-[20px] text-[var(--color-text)]"
                    style={{ fontFamily: "var(--font-serif)" }}>
                  Reports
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
            <div className="flex-1 flex overflow-hidden">
              {/* Left rail */}
              <aside className="w-[280px] shrink-0 border-r border-[var(--color-border-quiet)]
                                overflow-y-auto py-2">
                {REPORT_CATALOG.map((r) => {
                  const active = picked === r.name;
                  return (
                    <button
                      key={r.name}
                      onClick={() => {
                        setPicked(r.name);
                        setResult(null);
                      }}
                      className={`w-full text-left px-4 py-2.5 border-l-2 transition-colors
                                  ${
                                    active
                                      ? "bg-[var(--color-accent)]/8 border-l-[var(--color-accent)]"
                                      : "border-l-transparent hover:bg-[var(--color-surface-hi)]"
                                  }`}
                    >
                      <div className="text-[12.5px] text-[var(--color-text)]">
                        {r.label}
                      </div>
                      <div className="text-[10.5px] text-[var(--color-text-dim)] mt-0.5 leading-snug">
                        {r.description}
                      </div>
                      {r.needsHistory && (
                        <div className="mt-1 inline-block text-[9px] tracking-[0.18em]
                                        uppercase font-semibold
                                        text-[var(--color-accent)]">
                          Needs history
                        </div>
                      )}
                    </button>
                  );
                })}
              </aside>

              {/* Right pane */}
              <div className="flex-1 overflow-y-auto p-6 space-y-5">
                {!pickedDef ? (
                  <div className="h-full flex items-center justify-center
                                  text-[var(--color-text-dim)] text-[13px]">
                    Pick a report from the left.
                  </div>
                ) : (
                  <>
                    <div>
                      <h3 className="text-[var(--color-text)]"
                          style={{ fontFamily: "var(--font-serif)", fontSize: 22 }}>
                        {pickedDef.label}
                      </h3>
                      <p className="text-[12.5px] text-[var(--color-text-quiet)] mt-1">
                        {pickedDef.description}
                      </p>
                    </div>

                    <div className="grid grid-cols-3 gap-3 items-end">
                      <Field label="From (yyyy-mm-dd)">
                        <input
                          type="date"
                          value={from}
                          onChange={(e) => setFrom(e.target.value)}
                          className="w-full bg-[var(--color-bg)]
                                     border border-[var(--color-border)] rounded-md
                                     px-2 py-1.5 text-[12.5px]
                                     text-[var(--color-text)]
                                     focus:outline-none focus:border-[var(--color-accent)]"
                        />
                      </Field>
                      <Field label="To (yyyy-mm-dd)">
                        <input
                          type="date"
                          value={to}
                          onChange={(e) => setTo(e.target.value)}
                          className="w-full bg-[var(--color-bg)]
                                     border border-[var(--color-border)] rounded-md
                                     px-2 py-1.5 text-[12.5px]
                                     text-[var(--color-text)]
                                     focus:outline-none focus:border-[var(--color-accent)]"
                        />
                      </Field>
                      <Field label="Limit">
                        <input
                          type="number"
                          min={1}
                          max={5000}
                          value={limit}
                          onChange={(e) =>
                            setLimit(parseInt(e.target.value, 10) || 50)
                          }
                          className="w-full bg-[var(--color-bg)]
                                     border border-[var(--color-border)] rounded-md
                                     px-2 py-1.5 text-[12.5px]
                                     text-[var(--color-text)] tabular
                                     focus:outline-none focus:border-[var(--color-accent)]"
                        />
                      </Field>
                    </div>

                    <div className="flex items-center gap-3">
                      <motion.button
                        whileTap={{ scale: 0.97 }}
                        onClick={run}
                        disabled={running}
                        className="flex items-center gap-2 px-4 py-2 rounded-md
                                   bg-[var(--color-accent)] text-[var(--color-bg)]
                                   text-[11px] tracking-[0.22em] uppercase font-semibold
                                   hover:brightness-110 transition-colors
                                   disabled:opacity-50"
                      >
                        {running ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Play size={13} fill="currentColor" />
                        )}
                        {running ? "Running…" : "Generate"}
                      </motion.button>
                      {result && (
                        <motion.button
                          whileTap={{ scale: 0.97 }}
                          onClick={exportCsv}
                          className="flex items-center gap-2 px-4 py-2 rounded-md
                                     border border-[var(--color-accent-quiet)]
                                     text-[var(--color-accent)]
                                     text-[11px] tracking-[0.22em] uppercase font-semibold
                                     hover:bg-[var(--color-accent)]/12
                                     transition-colors"
                        >
                          <Download size={13} />
                          Export CSV
                        </motion.button>
                      )}
                      {exportMsg && (
                        <span className="text-[11px] text-[var(--color-text-quiet)] truncate">
                          {exportMsg}
                        </span>
                      )}
                    </div>

                    {result && <ResultTable result={result} />}
                  </>
                )}
              </div>
            </div>
    </Modal>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <div className="text-[10px] tracking-[0.22em] uppercase
                      text-[var(--color-text-quiet)] font-semibold mb-1">
        {label}
      </div>
      {children}
    </label>
  );
}

function ResultTable({ result }: { result: ReportResult }) {
  if (result.rows.length === 0) {
    return (
      <div className="text-[12px] text-[var(--color-text-dim)] italic py-4">
        No rows returned.
      </div>
    );
  }
  return (
    <div className="border border-[var(--color-border)] rounded-md overflow-hidden">
      <div className="px-3 py-1.5 text-[10px] tracking-[0.22em] uppercase
                      text-[var(--color-text-dim)] font-semibold
                      bg-[var(--color-surface-low)]
                      border-b border-[var(--color-border-quiet)]">
        {result.rows.length} row{result.rows.length === 1 ? "" : "s"}
      </div>
      <div className="overflow-auto max-h-[50vh]">
        <table className="w-full text-[11.5px]">
          <thead className="bg-[var(--color-surface-low)] sticky top-0">
            <tr>
              {result.headers.map((h) => (
                <th
                  key={h}
                  className="text-left px-3 py-2 text-[9.5px] tracking-[0.22em]
                             uppercase font-semibold
                             text-[var(--color-text-dim)]
                             border-b border-[var(--color-border-quiet)]"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, i) => (
              <tr
                key={i}
                className="hover:bg-[var(--color-surface-low)]"
              >
                {result.headers.map((h) => {
                  const v = row[h];
                  const isNumeric = typeof v === "number";
                  return (
                    <td
                      key={h}
                      className={`px-3 py-1.5 truncate max-w-[280px]
                                  border-b border-[var(--color-border-quiet)]
                                  text-[var(--color-text-quiet)]
                                  ${isNumeric ? "tabular text-right" : ""}`}
                      title={v == null ? "" : String(v)}
                    >
                      {v == null ? "—" : String(v)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

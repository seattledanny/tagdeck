/**
 * A5 · EventsManager — full-screen modal for managing gig metadata.
 *
 * Lists every event sorted by date descending. Each row is inline-
 * editable (date input + type dropdown + name + venue + notes textarea).
 * Header carries two CTAs:
 *   - "+ New event" — opens an empty editable row.
 *   - "Auto-create from plays" — back-fills placeholder events for any
 *     gig_date in plays that isn't yet represented in events.
 *
 * Patterns mirror SettingsModal.tsx — same overlay chrome, accent
 * vocabulary, save/saved-at toast feedback.
 */
import { useCallback, useEffect, useState } from "react";
import { Calendar, Plus, Sparkles, Trash2, X } from "lucide-react";
import { Modal } from "../../components/Modal";
import {
  EVENT_TYPES,
  autoCreateEventsFromPlays,
  createEvent,
  deleteEvent,
  listEvents,
  updateEvent,
  type Event,
  type EventType,
} from "../../lib/events";

type Props = {
  open: boolean;
  onClose: () => void;
};

/** A draft row — either a brand-new event being filled out (id < 0) or
 *  an existing one in edit-mode. We keep an "isDirty" flag locally so
 *  the Save button can highlight pending changes. */
type DraftRow = {
  id: number; // negative = unsaved
  date: string;
  name: string;
  type: EventType;
  venue: string;
  notes: string;
  isDirty: boolean;
};

function rowFromEvent(e: Event): DraftRow {
  return {
    id: e.id,
    date: e.date,
    name: e.name ?? "",
    type: e.type,
    venue: e.venue ?? "",
    notes: e.notes ?? "",
    isDirty: false,
  };
}

function isoToday(): string {
  // Local-time ISO date — `toISOString()` is UTC and shifts the day for
  // most US users on weddings booked late in the evening.
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

let _draftIdSeq = -1;
function nextDraftId(): number {
  _draftIdSeq -= 1;
  return _draftIdSeq;
}

export function EventsManager({ open, onClose }: Props) {
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const events = await listEvents();
      setRows(events.map(rowFromEvent));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setBusyMsg(null);
    reload();
  }, [open, reload]);

  const patchRow = (id: number, patch: Partial<DraftRow>) => {
    setRows((rs) =>
      rs.map((r) => (r.id === id ? { ...r, ...patch, isDirty: true } : r)),
    );
  };

  const saveRow = async (row: DraftRow) => {
    setErrorMsg(null);
    try {
      if (row.id < 0) {
        // Insert path.
        const created = await createEvent({
          date: row.date,
          name: row.name.trim() || null,
          type: row.type,
          venue: row.venue.trim() || null,
          notes: row.notes.trim() || null,
        });
        setRows((rs) =>
          rs.map((r) => (r.id === row.id ? rowFromEvent(created) : r)),
        );
      } else {
        const updated = await updateEvent(row.id, {
          date: row.date,
          name: row.name.trim() || null,
          type: row.type,
          venue: row.venue.trim() || null,
          notes: row.notes.trim() || null,
        });
        setRows((rs) =>
          rs.map((r) => (r.id === row.id ? rowFromEvent(updated) : r)),
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const removeRow = async (row: DraftRow) => {
    if (row.id < 0) {
      // Local-only draft — just drop it.
      setRows((rs) => rs.filter((r) => r.id !== row.id));
      return;
    }
    try {
      await deleteEvent(row.id);
      setRows((rs) => rs.filter((r) => r.id !== row.id));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const addNew = () => {
    const draft: DraftRow = {
      id: nextDraftId(),
      date: isoToday(),
      name: "",
      type: "wedding",
      venue: "",
      notes: "",
      isDirty: true,
    };
    setRows((rs) => [draft, ...rs]);
  };

  const autoCreate = async () => {
    setBusyMsg("Scanning plays…");
    try {
      const { created } = await autoCreateEventsFromPlays();
      setBusyMsg(
        created === 0
          ? "No new gig dates to back-fill."
          : `Created ${created} placeholder event${created === 1 ? "" : "s"}.`,
      );
      await reload();
      setTimeout(() => setBusyMsg(null), 2400);
    } catch (err) {
      setBusyMsg(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      label="Manage events"
      overlayClassName="items-start pt-20"
      className="w-[960px] max-w-[94vw] max-h-[80vh] flex flex-col"
    >
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-2">
                <Calendar size={14} className="text-[var(--color-accent)]" />
                <h2 className="text-[20px] text-[var(--color-text)]"
                    style={{ fontFamily: "var(--font-serif)" }}>
                  Events
                </h2>
                <span className="text-[10px] tracking-[0.22em] uppercase
                                 text-[var(--color-text-dim)] ml-2">
                  {rows.length} {rows.length === 1 ? "event" : "events"}
                </span>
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

            {/* Toolbar */}
            <div className="flex items-center gap-2 px-6 py-3
                            border-b border-[var(--color-border-quiet)]
                            bg-[var(--color-surface-low)]">
              <button
                onClick={addNew}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md
                           bg-[var(--color-accent)] text-[var(--color-bg)]
                           text-[10.5px] tracking-[0.18em] uppercase font-semibold
                           hover:brightness-110 transition-colors"
              >
                <Plus size={12} />
                New event
              </button>
              <button
                onClick={autoCreate}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md
                           border border-[var(--color-accent-quiet)]
                           text-[var(--color-accent)]
                           text-[10.5px] tracking-[0.18em] uppercase font-semibold
                           hover:bg-[var(--color-accent)]/12 transition-colors"
                title="Create placeholder events for every gig_date in plays without one"
              >
                <Sparkles size={12} />
                Auto-create from plays
              </button>
              <div className="ml-auto text-[11px] text-[var(--color-text-dim)]">
                {busyMsg ?? errorMsg ?? "Inline-edit rows save individually."}
                {errorMsg && (
                  <span className="text-[var(--color-accent)] ml-1">·</span>
                )}
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto">
              {loading && (
                <div className="px-6 py-12 text-[12px] text-[var(--color-text-dim)] text-center">
                  Loading events…
                </div>
              )}
              {!loading && rows.length === 0 && (
                <div className="px-6 py-16 text-[12.5px] text-[var(--color-text-quiet)] text-center">
                  No events yet. Hit{" "}
                  <span className="text-[var(--color-accent)]">New event</span>{" "}
                  or{" "}
                  <span className="text-[var(--color-accent)]">
                    Auto-create from plays
                  </span>{" "}
                  to bootstrap from your Serato history.
                </div>
              )}
              {!loading && rows.length > 0 && (
                <table className="w-full text-[12px] text-[var(--color-text)]">
                  <thead className="text-[9.5px] tracking-[0.18em] uppercase
                                    text-[var(--color-text-dim)]
                                    border-b border-[var(--color-border-quiet)]
                                    sticky top-0 bg-[var(--color-surface)] z-10">
                    <tr>
                      <Th>Date</Th>
                      <Th>Type</Th>
                      <Th>Name</Th>
                      <Th>Venue</Th>
                      <Th>Notes</Th>
                      <Th className="w-[88px] text-right">Actions</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <Row
                        key={row.id}
                        row={row}
                        onPatch={(p) => patchRow(row.id, p)}
                        onSave={() => saveRow(row)}
                        onDelete={() => removeRow(row)}
                      />
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-3 border-t border-[var(--color-border-quiet)]
                            flex items-center justify-between bg-[var(--color-surface-low)]">
              <span className="text-[11px] text-[var(--color-text-dim)]">
                Events join to plays by{" "}
                <code style={{ fontFamily: "var(--font-mono)" }}>gig_date</code>.
              </span>
              <button
                onClick={onClose}
                className="px-4 py-1.5 rounded-md
                           text-[var(--color-text-quiet)]
                           text-[11px] tracking-[0.22em] uppercase font-semibold
                           hover:text-[var(--color-text)] transition-colors"
              >
                Close
              </button>
            </div>
    </Modal>
  );
}

// ─── Row ───────────────────────────────────────────────────────────────────

function Row({
  row,
  onPatch,
  onSave,
  onDelete,
}: {
  row: DraftRow;
  onPatch: (p: Partial<DraftRow>) => void;
  onSave: () => void;
  onDelete: () => void;
}) {
  return (
    <tr
      className={
        "border-b border-[var(--color-border-quiet)] " +
        (row.isDirty ? "bg-[var(--color-accent)]/5" : "hover:bg-[var(--color-surface-hi)]/30")
      }
    >
      <Td>
        <input
          type="date"
          value={row.date}
          onChange={(e) => onPatch({ date: e.target.value })}
          className="bg-transparent outline-none w-[120px]
                     text-[var(--color-text)]
                     focus:text-[var(--color-accent)]"
        />
      </Td>
      <Td>
        <select
          value={row.type}
          onChange={(e) => onPatch({ type: e.target.value as EventType })}
          className="bg-[var(--color-bg)]
                     border border-[var(--color-border)] rounded
                     px-1.5 py-0.5 text-[11.5px]
                     text-[var(--color-text)]
                     focus:border-[var(--color-accent)] outline-none"
        >
          {EVENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </Td>
      <Td>
        <input
          type="text"
          value={row.name}
          onChange={(e) => onPatch({ name: e.target.value })}
          placeholder="Sarah & Tom"
          className="bg-transparent outline-none w-full
                     text-[var(--color-text)]
                     placeholder:text-[var(--color-text-dim)]
                     focus:text-[var(--color-accent)]"
        />
      </Td>
      <Td>
        <input
          type="text"
          value={row.venue}
          onChange={(e) => onPatch({ venue: e.target.value })}
          placeholder="Cedar Hall"
          className="bg-transparent outline-none w-full
                     text-[var(--color-text-quiet)]
                     placeholder:text-[var(--color-text-dim)]
                     focus:text-[var(--color-accent)]"
        />
      </Td>
      <Td>
        <input
          type="text"
          value={row.notes}
          onChange={(e) => onPatch({ notes: e.target.value })}
          placeholder=""
          className="bg-transparent outline-none w-full
                     text-[var(--color-text-quiet)]
                     placeholder:text-[var(--color-text-dim)]
                     focus:text-[var(--color-accent)]"
        />
      </Td>
      <Td className="text-right">
        <div className="flex items-center justify-end gap-1">
          {row.isDirty && (
            <button
              onClick={onSave}
              className="px-2 py-0.5 rounded
                         bg-[var(--color-accent)] text-[var(--color-bg)]
                         text-[10px] tracking-[0.18em] uppercase font-semibold
                         hover:brightness-110 transition-colors"
            >
              Save
            </button>
          )}
          <button
            onClick={onDelete}
            className="w-6 h-6 rounded flex items-center justify-center
                       text-[var(--color-text-dim)]
                       hover:text-[var(--color-accent)]
                       hover:bg-[var(--color-surface-hi)] transition-colors"
            title="Delete event"
          >
            <Trash2 size={11} />
          </button>
        </div>
      </Td>
    </tr>
  );
}

function Th({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <th
      className={
        "px-3 py-2 text-left font-semibold " + (className ?? "")
      }
    >
      {children}
    </th>
  );
}

function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={"px-3 py-2 align-middle " + (className ?? "")}>{children}</td>;
}

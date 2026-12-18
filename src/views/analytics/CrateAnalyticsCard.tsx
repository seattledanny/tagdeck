/**
 * A6 · CrateAnalyticsCard — drop-in card for the AnalyticsView grid.
 *
 * Dropdown picks any saved crate (smart or matched — drafts hide since
 * they have no selectedPaths yet) and the card renders the rolled-up
 * analytics: stat tiles, event-type histogram bars, dominant keys
 * chips, top venues. Uses the same `Card`-styled shell as the sibling
 * cards in AnalyticsView.tsx but lives in its own file so the host can
 * mount it independently.
 */
import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { useMotion } from "../../hooks/useMotion";
import { Layers, KeyRound, MapPin } from "lucide-react";
import type { Track } from "../../lib/db";
import { listSavedLists, type SavedList } from "../../lib/saved-lists";
import {
  computeCrateAnalytics,
  type CrateAnalytics,
} from "../../lib/crate-analytics";
import { EVENT_TYPES, type EventType } from "../../lib/events";

type Props = {
  library: Track[];
  /** Optional pre-loaded crates list — when the host already has it in
   *  a store, pass it through to avoid the extra `listSavedLists()`
   *  round-trip. */
  crates?: SavedList[];
};

export function CrateAnalyticsCard({ library, crates: cratesProp }: Props) {
  const [crates, setCrates] = useState<SavedList[]>(cratesProp ?? []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [analytics, setAnalytics] = useState<CrateAnalytics | null>(null);
  const [loading, setLoading] = useState(false);
  const m = useMotion();

  // Load crates when no prop supplied.
  useEffect(() => {
    if (cratesProp) {
      setCrates(cratesProp);
      return;
    }
    let cancelled = false;
    listSavedLists().then((rows) => {
      if (!cancelled) setCrates(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [cratesProp]);

  // Only show crates that actually have tracks to analyze. A "draft"
  // with no selectedPaths just renders an empty card.
  const usable = useMemo(
    () =>
      crates.filter(
        (c) => (c.selectedPaths?.length ?? 0) > 0 && c.kind !== "draft",
      ),
    [crates],
  );

  // Auto-select the most-recently-updated crate the first time the
  // list arrives. Re-select if the previously-picked crate vanishes.
  useEffect(() => {
    if (usable.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !usable.some((c) => c.id === selectedId)) {
      setSelectedId(usable[0].id);
    }
  }, [usable, selectedId]);

  // Recompute analytics when the picker changes OR when the library
  // reference changes (e.g. drive switch).
  useEffect(() => {
    if (!selectedId) {
      setAnalytics(null);
      return;
    }
    const list = usable.find((c) => c.id === selectedId);
    if (!list) {
      setAnalytics(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    computeCrateAnalytics(list, library)
      .then((res) => {
        if (!cancelled) setAnalytics(res);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, usable, library]);

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={m.tween("base")}
      className="rounded-lg border border-[var(--color-border)]
                 bg-[var(--color-surface)]/30 p-5 flex flex-col gap-3"
      data-testid="crate-analytics-card"
    >
      <div className="flex items-center gap-2">
        <span className="text-[var(--color-accent)]">
          <Layers size={13} />
        </span>
        <h2 className="text-[11px] tracking-[0.22em] uppercase font-semibold text-[var(--color-text)]">
          Crate analytics
        </h2>
        {usable.length > 0 && (
          <select
            value={selectedId ?? ""}
            onChange={(e) => setSelectedId(e.target.value)}
            className="ml-auto bg-[var(--color-bg)]
                       border border-[var(--color-border)] rounded
                       px-2 py-1 text-[11px] max-w-[180px]
                       text-[var(--color-text)]
                       focus:border-[var(--color-accent)] outline-none"
          >
            {usable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {usable.length === 0 && (
        <div className="text-[12px] italic text-[var(--color-text-dim)] py-6 text-center">
          No saved crates yet. Build one in the Match or Crates view.
        </div>
      )}

      {usable.length > 0 && loading && !analytics && (
        <div className="text-[12px] italic text-[var(--color-text-dim)] py-6 text-center">
          Computing…
        </div>
      )}

      {analytics && <AnalyticsBody a={analytics} />}
    </motion.section>
  );
}

// ─── Body ──────────────────────────────────────────────────────────────────

function AnalyticsBody({ a }: { a: CrateAnalytics }) {
  return (
    <div className="flex flex-col gap-4">
      {/* Stat tiles */}
      <div className="grid grid-cols-4 gap-3">
        <Stat label="Tracks" value={a.track_count.toLocaleString()} />
        <Stat
          label="Avg BPM"
          value={a.avg_bpm != null ? a.avg_bpm.toString() : "—"}
          sub={
            a.bpm_range
              ? `${a.bpm_range[0]}–${a.bpm_range[1]}`
              : undefined
          }
        />
        <Stat label="Plays" value={a.total_plays.toLocaleString()} />
        <Stat label="Runtime" value={formatRuntime(a.total_runtime_seconds)} />
      </div>

      {/* Event-type histogram */}
      <Section
        icon={null}
        title="Played at"
        hint={
          Object.values(a.event_type_histogram).reduce((s, n) => s + (n ?? 0), 0) > 0
            ? "by event type"
            : "needs play history"
        }
      >
        <HistogramBars histogram={a.event_type_histogram} />
      </Section>

      {/* Dominant keys */}
      <Section
        icon={<KeyRound size={11} />}
        title="Dominant keys"
        hint={a.dominant_keys.length > 0 ? `top ${a.dominant_keys.length}` : undefined}
      >
        {a.dominant_keys.length === 0 ? (
          <Empty text="No keys tagged in this crate." />
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {a.dominant_keys.map((k) => (
              <span
                key={k.key}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded
                           border border-[var(--color-accent-quiet)]
                           bg-[var(--color-accent)]/10
                           text-[10.5px] tabular text-[var(--color-text)]"
              >
                <span className="font-semibold text-[var(--color-accent)]">
                  {k.key}
                </span>
                <span className="text-[var(--color-text-dim)]">
                  {k.count}
                </span>
              </span>
            ))}
          </div>
        )}
      </Section>

      {/* Top venues */}
      <Section
        icon={<MapPin size={11} />}
        title="Top venues"
        hint={a.top_play_venues.length > 0 ? `${a.top_play_venues.length}` : undefined}
      >
        {a.top_play_venues.length === 0 ? (
          <Empty text="No venue-tagged events match this crate's plays." />
        ) : (
          <ul className="space-y-1">
            {a.top_play_venues.map((v) => (
              <li
                key={v.venue}
                className="flex items-center justify-between text-[11.5px]
                           text-[var(--color-text-quiet)]"
              >
                <span className="truncate">{v.venue}</span>
                <span className="tabular text-[var(--color-text-dim)] ml-2">
                  {v.count.toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

// ─── Sub-components ────────────────────────────────────────────────────────

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-1">
        {label}
      </div>
      <div className="text-[18px] tabular text-[var(--color-text)] leading-tight">
        {value}
      </div>
      {sub && (
        <div className="text-[9.5px] tabular text-[var(--color-text-dim)] mt-0.5">
          {sub}
        </div>
      )}
    </div>
  );
}

function Section({
  icon,
  title,
  hint,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        {icon && <span className="text-[var(--color-text-quiet)]">{icon}</span>}
        <span className="text-[9.5px] tracking-[0.18em] uppercase font-semibold text-[var(--color-text-quiet)]">
          {title}
        </span>
        {hint && (
          <span className="ml-auto text-[9px] tracking-[0.18em] uppercase text-[var(--color-text-dim)]">
            {hint}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

function HistogramBars({
  histogram,
}: {
  histogram: Partial<Record<EventType, number>>;
}) {
  const m = useMotion();
  const total = Object.values(histogram).reduce((s, n) => s + (n ?? 0), 0);
  if (total === 0) {
    return <Empty text="No matching plays yet. Import history + tag events." />;
  }
  const max = Math.max(1, ...Object.values(histogram).map((n) => n ?? 0));
  // Render in canonical type order, hide buckets with zero plays so the
  // card stays compact for single-type crates.
  const visible = EVENT_TYPES.filter((t) => (histogram[t] ?? 0) > 0);
  return (
    <div className="space-y-1">
      {visible.map((t, i) => {
        const count = histogram[t] ?? 0;
        const pct = Math.max(6, Math.round((count / max) * 100));
        return (
          <div key={t} className="flex items-center gap-2">
            <span className="text-[10.5px] text-[var(--color-text-quiet)] w-[64px] shrink-0 capitalize">
              {t}
            </span>
            <div className="flex-1 h-1.5 rounded-sm bg-[var(--color-surface-low)] overflow-hidden">
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${pct}%` }}
                transition={{ ...m.spring.gentle, delay: 0.04 * i }}
                className="h-full rounded-sm"
                style={{ background: "var(--color-accent)" }}
              />
            </div>
            <span className="text-[10px] tabular text-[var(--color-text-dim)] w-[36px] text-right">
              {count.toLocaleString()}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="text-[11px] italic text-[var(--color-text-dim)] py-1.5">
      {text}
    </div>
  );
}

function formatRuntime(seconds: number): string {
  if (!seconds || seconds <= 0) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  if (days > 0) return `${days}d ${hours}h`;
  const mins = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

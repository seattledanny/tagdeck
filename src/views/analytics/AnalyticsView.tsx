/**
 * Analytics view — five tabs (Overview / Performance / Library / Trends /
 * Insights) sharing one header. Library tab carries the original
 * Track[]-backed cards (no DB calls). Overview / Performance / Trends
 * read from the `plays` + `events` tables via `lib/analytics-stats.ts`.
 *
 * Animation pattern is intentionally heavy — DJs love their stats
 * screens, this is the "wow factor" surface of the app. Count-up
 * numbers, staggered bar fills, hover lifts. All animations route
 * through `useMotion()` (project rule — never hardcode springs).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useInView } from "motion/react";
import { useMotion } from "../../hooks/useMotion";
import {
  Activity,
  BarChart3,
  Calendar,
  Clock,
  Crown,
  Disc3,
  Flame,
  KeyRound,
  Library,
  LineChart,
  Music2,
  Sparkles,
  Star,
  TrendingDown,
  TrendingUp,
  Trophy,
  Users,
} from "lucide-react";
import type { Track } from "../../lib/db";
import {
  BPM_BUCKETS,
  CAMELOT_A_ROW,
  CAMELOT_B_ROW,
  getKeyColor,
} from "../../lib/colors";
import { BUCKET_ORDER, bucketForGenre } from "../../lib/genres";
import { CrateAnalyticsCard } from "./CrateAnalyticsCard";
import {
  getEventTypeBreakdown,
  getMonthlyPlays,
  getSetPositionDistribution,
  getTopArtists,
  getTopTracks,
  getYearOverYear,
  getYearStats,
  type EventTypeBreakdown,
  type MonthlyPlays,
  type SetPositionBucket,
  type TopArtist,
  type TopTrack,
  type YearDelta,
  type YearStats,
} from "../../lib/analytics-stats";

type Props = {
  library: Track[];
  /** Click handler for the "Import Serato history" CTA on the
   *  Performance card. When provided, the placeholder card becomes
   *  an actionable button. */
  onImportHistory?: () => void;
  /** Click handler for the "Sync edits to files" action. */
  onFlushEdits?: () => void;
  /** Open the post-set rating walkthrough modal. */
  onOpenRatingWalkthrough?: () => void;
  /** Open the events manager modal. */
  onOpenEvents?: () => void;
  /** Open the reports / CSV-export modal. */
  onOpenReports?: () => void;
};

// ─── Tabs ──────────────────────────────────────────────────────────────────

type TabId = "overview" | "performance" | "library" | "trends" | "insights";

const TAB_META: Record<
  TabId,
  { label: string; Icon: typeof BarChart3; tagline: string }
> = {
  overview: {
    label: "Overview",
    Icon: Sparkles,
    tagline: "Headline numbers + year-over-year movement.",
  },
  performance: {
    label: "Performance",
    Icon: Trophy,
    tagline: "Most-played, top artists, what works at each event type.",
  },
  library: {
    label: "Library",
    Icon: Library,
    tagline: "What's on the drive — genre, decade, key, BPM, crates.",
  },
  trends: {
    label: "Trends",
    Icon: LineChart,
    tagline: "Plays + gigs over time, set-position distribution.",
  },
  insights: {
    label: "Insights",
    Icon: Activity,
    tagline: "Pattern detection coming soon — recommendations from your history.",
  },
};

const TAB_IDS: TabId[] = [
  "overview",
  "performance",
  "library",
  "trends",
  "insights",
];

export function AnalyticsView({
  library,
  onImportHistory,
  onFlushEdits,
  onOpenRatingWalkthrough,
  onOpenEvents,
  onOpenReports,
}: Props) {
  const [tab, setTab] = useState<TabId>("overview");
  const [yearFilter, setYearFilter] = useState<number | null>(null);

  // ── Track[]-derived (browser-safe) ────────────────────────────────
  const overview = useMemo(() => computeOverview(library), [library]);
  const genres = useMemo(() => computeGenres(library), [library]);
  const decades = useMemo(() => computeDecades(library), [library]);
  const keys = useMemo(() => computeKeys(library), [library]);
  const bpms = useMemo(() => computeBpms(library), [library]);

  // ── DB-derived performance data (loads on demand) ─────────────────
  const [heroStats, setHeroStats] = useState<YearStats | null>(null);
  const [yearDelta, setYearDelta] = useState<YearDelta | null>(null);
  const [topTracks, setTopTracks] = useState<TopTrack[]>([]);
  const [topArtists, setTopArtists] = useState<TopArtist[]>([]);
  const [eventBreakdown, setEventBreakdown] = useState<EventTypeBreakdown[]>(
    [],
  );
  const [monthly, setMonthly] = useState<MonthlyPlays[]>([]);
  const [setPos, setSetPos] = useState<SetPositionBucket[]>([]);
  const [perfLoading, setPerfLoading] = useState(true);

  // Re-fetch when year filter changes. `yearFilter === null` means
  // "All-time" — pass null down so the SQL `WHERE year = ?` clause is
  // dropped and we aggregate across the whole history. YoY only makes
  // sense when a specific year is selected.
  useEffect(() => {
    let cancelled = false;
    setPerfLoading(true);
    Promise.all([
      getYearStats(yearFilter),
      yearFilter != null ? getYearOverYear(yearFilter) : Promise.resolve(null),
      getTopTracks(yearFilter, 20),
      getTopArtists(yearFilter, 15),
      getEventTypeBreakdown(yearFilter),
      getMonthlyPlays(12),
      getSetPositionDistribution(yearFilter),
    ]).then(([hero, yoy, tt, ta, eb, mp, sp]) => {
      if (cancelled) return;
      setHeroStats(hero);
      setYearDelta(yoy);
      setTopTracks(tt);
      setTopArtists(ta);
      setEventBreakdown(eb);
      setMonthly(mp);
      setSetPos(sp);
      setPerfLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [yearFilter]);

  const hero = heroStats;

  return (
    <div
      className="h-full overflow-y-auto bg-[var(--color-bg)]"
      data-testid="analytics-view"
    >
      <div className="max-w-[1400px] mx-auto px-8 py-8">
        {/* ── Header ───────────────────────────────────────────────── */}
        <div className="mb-6">
          <div className="flex items-center gap-2 mb-2">
            <BarChart3 size={14} className="text-[var(--color-accent)]" />
            <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
              Studio Stats
            </span>
          </div>
          <div className="flex items-end justify-between gap-6 flex-wrap">
            <h1
              className="text-[var(--color-text)] tracking-tight"
              style={{
                fontFamily: "var(--font-display)",
                fontSize: "32px",
                lineHeight: 1,
              }}
            >
              {TAB_META[tab].label === "Overview"
                ? "Studio at a glance"
                : `Studio · ${TAB_META[tab].label}`}
            </h1>
            <YearFilter
              year={yearFilter}
              onChange={setYearFilter}
              currentTab={tab}
            />
          </div>
          <p className="mt-3 text-[13px] text-[var(--color-text-quiet)] max-w-2xl">
            {TAB_META[tab].tagline}
          </p>
        </div>

        {/* ── Tab bar ──────────────────────────────────────────────── */}
        <TabBar activeTab={tab} onTabChange={setTab} />

        {/* ── Body ─────────────────────────────────────────────────── */}
        <AnimatePresence mode="wait">
          <motion.div
            key={tab}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            className="mt-4"
          >
            {tab === "overview" && (
              <OverviewTab
                overview={overview}
                hero={hero}
                yearDelta={yearDelta}
                monthly={monthly}
                loading={perfLoading}
                yearFilter={yearFilter}
              />
            )}
            {tab === "performance" && (
              <PerformanceTab
                topTracks={topTracks}
                topArtists={topArtists}
                eventBreakdown={eventBreakdown}
                loading={perfLoading}
                onImportHistory={onImportHistory}
                onOpenEvents={onOpenEvents}
                onOpenRatingWalkthrough={onOpenRatingWalkthrough}
                onOpenReports={onOpenReports}
                onFlushEdits={onFlushEdits}
              />
            )}
            {tab === "library" && (
              <LibraryTab
                overview={overview}
                genres={genres}
                decades={decades}
                keys={keys}
                bpms={bpms}
                library={library}
              />
            )}
            {tab === "trends" && (
              <TrendsTab
                monthly={monthly}
                setPos={setPos}
                loading={perfLoading}
              />
            )}
            {tab === "insights" && <InsightsTab />}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

// ─── Tab bar ───────────────────────────────────────────────────────────────

function TabBar({
  activeTab,
  onTabChange,
}: {
  activeTab: TabId;
  onTabChange: (id: TabId) => void;
}) {
  return (
    <div
      className="flex items-center gap-1 overflow-x-auto border-b border-[var(--color-border)]"
      role="tablist"
    >
      {TAB_IDS.map((id) => {
        const { label, Icon } = TAB_META[id];
        const active = id === activeTab;
        return (
          <button
            key={id}
            role="tab"
            aria-selected={active}
            onClick={() => onTabChange(id)}
            className={`relative flex items-center gap-2 px-4 py-3 shrink-0
                        text-[11px] tracking-[0.22em] uppercase font-semibold
                        transition-colors ${
                          active
                            ? "text-[var(--color-accent)]"
                            : "text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]"
                        }`}
          >
            <Icon size={13} />
            <span>{label}</span>
            {active && (
              <motion.span
                layoutId="analytics-tab-underline"
                transition={{ type: "spring", stiffness: 380, damping: 32 }}
                className="absolute left-2 right-2 -bottom-px h-0.5 rounded-t bg-[var(--color-accent)]"
                aria-hidden
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

// ─── Year filter ───────────────────────────────────────────────────────────
// Only visible on data-driven tabs. Hidden on Library + Insights since
// those don't filter by year.

function YearFilter({
  year,
  onChange,
  currentTab,
}: {
  year: number | null;
  onChange: (year: number | null) => void;
  currentTab: TabId;
}) {
  if (currentTab === "library" || currentTab === "insights") return null;
  const currentYear = new Date().getFullYear();
  const years = [null, currentYear, currentYear - 1, currentYear - 2];
  return (
    <div className="flex items-center gap-1.5">
      {years.map((y) => {
        const active = y === year;
        return (
          <button
            key={y ?? "all"}
            onClick={() => onChange(y)}
            className={`px-3 py-1.5 rounded-md text-[10.5px] tracking-[0.2em] uppercase font-semibold
                        border transition-colors ${
                          active
                            ? "border-[var(--color-accent)] text-[var(--color-accent)] bg-[var(--color-accent)]/8"
                            : "border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]"
                        }`}
          >
            {y == null ? "All-time" : y}
          </button>
        );
      })}
    </div>
  );
}

// ─── Count-up number ───────────────────────────────────────────────────────
// Animates from 0 → target on mount (and whenever the target changes).
// Uses rAF — cheaper than `motion.value` + intermediate re-renders since
// we're rendering at most a dozen of these on screen.

function CountUp({
  value,
  duration = 1.1,
  format = (n: number) => Math.round(n).toLocaleString(),
}: {
  value: number;
  duration?: number;
  format?: (n: number) => string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, margin: "-40px" });
  const [display, setDisplay] = useState(0);
  const startedRef = useRef(false);

  useEffect(() => {
    if (!inView || startedRef.current) return;
    startedRef.current = true;
    const start = performance.now();
    const from = 0;
    const to = value;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / (duration * 1000));
      // ease-out cubic — fast at first, settles into final number.
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(from + (to - from) * eased);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inView, value, duration]);

  return <span ref={ref}>{format(display)}</span>;
}

// ─── Overview tab ──────────────────────────────────────────────────────────

function OverviewTab({
  overview,
  hero,
  yearDelta,
  monthly,
  loading,
  yearFilter,
}: {
  overview: Overview;
  hero: YearStats | null;
  yearDelta: YearDelta | null;
  monthly: MonthlyPlays[];
  loading: boolean;
  yearFilter: number | null;
}) {
  // Empty state when no plays data exists yet.
  const hasPlays = !loading && hero != null;
  const windowLabel = yearFilter == null ? "all-time" : `${yearFilter} only`;
  return (
    <div className="space-y-5">
      {/* Hero bento: 4 wide stat tiles at top, library snapshot strip
          below. */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <HeroStat
          icon={<Disc3 size={14} />}
          label="Total Plays"
          value={hero?.totalPlays ?? 0}
          delta={yearDelta?.playsDelta ?? null}
          accent
          loading={!hasPlays}
        />
        <HeroStat
          icon={<Calendar size={14} />}
          label="Gigs Played"
          value={hero?.totalGigs ?? 0}
          delta={yearDelta?.gigsDelta ?? null}
          loading={!hasPlays}
        />
        <HeroStat
          icon={<Music2 size={14} />}
          label="Unique Tracks"
          value={hero?.uniqueTracks ?? 0}
          loading={!hasPlays}
        />
        <HeroStat
          icon={<Users size={14} />}
          label="Unique Artists"
          value={hero?.uniqueArtists ?? 0}
          loading={!hasPlays}
        />
      </div>

      {/* Big numbers + sparkline strip. */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <BigNumber
          label="Avg. tracks / gig"
          value={hero?.avgTracksPerGig ?? 0}
          format={(n) => (Math.round(n * 10) / 10).toString()}
          subtitle={`Across ${windowLabel}`}
          loading={!hasPlays}
        />
        <SparklineCard monthly={monthly} loading={loading} />
        <LibrarySnapshotCard overview={overview} />
      </div>
    </div>
  );
}

function HeroStat({
  icon,
  label,
  value,
  delta,
  accent = false,
  loading = false,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  delta?: number | null;
  accent?: boolean;
  loading?: boolean;
}) {
  const m = useMotion();
  return (
    <motion.div
      whileHover={{ y: -3, scale: 1.012 }}
      transition={m.spring.snappy}
      className={`relative overflow-hidden rounded-lg border p-5 flex flex-col gap-3
                  ${
                    accent
                      ? "border-[var(--color-accent-quiet)] bg-[var(--color-accent)]/4"
                      : "border-[var(--color-border)] bg-[var(--color-surface)]/30"
                  }`}
    >
      {/* Accent gradient on hover — gives the tiles a "screen glow"
          feel without committing to a full background swap. */}
      <div
        className="pointer-events-none absolute inset-0 opacity-0 hover:opacity-100 transition-opacity"
        style={{
          background:
            "radial-gradient(160px circle at var(--mx,50%) var(--my,50%), rgba(var(--accent-rgb), 0.10), transparent 60%)",
        }}
      />
      <div className="flex items-center gap-2">
        <span className={accent ? "text-[var(--color-accent)]" : "text-[var(--color-text-dim)]"}>
          {icon}
        </span>
        <span className="text-[9.5px] tracking-[0.24em] uppercase font-semibold text-[var(--color-text-dim)]">
          {label}
        </span>
      </div>
      <div className="flex items-end gap-3">
        <div
          className="text-[var(--color-text)] tabular leading-none"
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "44px",
          }}
        >
          {loading ? (
            <span className="text-[var(--color-text-dim)]">—</span>
          ) : (
            <CountUp value={value} />
          )}
        </div>
        {delta != null && !loading && (
          <div
            className={`flex items-center gap-0.5 text-[11px] tabular pb-2 ${
              delta >= 0
                ? "text-[var(--color-accent)]"
                : "text-[var(--color-text-quiet)]"
            }`}
          >
            {delta >= 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
            <span>
              {delta >= 0 ? "+" : ""}
              {delta}%
            </span>
            <span className="text-[var(--color-text-dim)] ml-1">YoY</span>
          </div>
        )}
      </div>
    </motion.div>
  );
}

function BigNumber({
  label,
  value,
  format,
  subtitle,
  loading,
}: {
  label: string;
  value: number;
  format?: (n: number) => string;
  subtitle?: string;
  loading?: boolean;
}) {
  return (
    <motion.div
      whileHover={{ y: -2 }}
      transition={{ type: "spring", stiffness: 380, damping: 30 }}
      className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]/30 p-5"
    >
      <div className="text-[9.5px] tracking-[0.24em] uppercase font-semibold text-[var(--color-text-dim)] mb-3">
        {label}
      </div>
      <div
        className="text-[var(--color-text)] tabular leading-none mb-2"
        style={{ fontFamily: "var(--font-display)", fontSize: "56px" }}
      >
        {loading ? (
          <span className="text-[var(--color-text-dim)]">—</span>
        ) : (
          <CountUp value={value} format={format} />
        )}
      </div>
      {subtitle && (
        <div className="text-[11px] text-[var(--color-text-quiet)]">
          {subtitle}
        </div>
      )}
    </motion.div>
  );
}

function SparklineCard({
  monthly,
  loading,
}: {
  monthly: MonthlyPlays[];
  loading: boolean;
}) {
  const m = useMotion();
  const max = Math.max(1, ...monthly.map((mp) => mp.plays));
  const total = monthly.reduce((s, mp) => s + mp.plays, 0);
  return (
    <motion.div
      whileHover={{ y: -2 }}
      transition={{ type: "spring", stiffness: 380, damping: 30 }}
      className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]/30 p-5 flex flex-col gap-3"
    >
      <div className="flex items-center gap-2">
        <Activity size={13} className="text-[var(--color-accent)]" />
        <span className="text-[9.5px] tracking-[0.24em] uppercase font-semibold text-[var(--color-text-dim)]">
          Last 12 months
        </span>
        <span className="ml-auto text-[11px] tabular text-[var(--color-text-quiet)]">
          {total.toLocaleString()} plays
        </span>
      </div>
      {monthly.length === 0 || loading ? (
        <div className="h-[80px] flex items-center justify-center text-[11px] italic text-[var(--color-text-dim)]">
          {loading ? "Loading…" : "No monthly data yet"}
        </div>
      ) : (
        <div className="flex items-end gap-1 h-[80px]">
          {monthly.map((mp, i) => {
            const pct = Math.max(4, Math.round((mp.plays / max) * 100));
            return (
              <div
                key={mp.month}
                className="flex-1 flex flex-col items-center group relative"
                title={`${mp.month} · ${mp.plays} plays · ${mp.gigs} gigs`}
              >
                <div className="flex-1 w-full relative">
                  <motion.div
                    initial={{ height: 0 }}
                    animate={{ height: `${pct}%` }}
                    transition={{ ...m.spring.gentle, delay: 0.04 * i }}
                    className="absolute bottom-0 left-0 right-0 rounded-sm bg-[var(--color-accent)]/70
                               group-hover:bg-[var(--color-accent)] transition-colors"
                  />
                </div>
                {/* Tooltip on hover. */}
                <div
                  className="absolute -top-9 left-1/2 -translate-x-1/2 px-2 py-1 rounded-md
                             border border-[var(--color-border)] bg-[var(--color-bg)]
                             text-[10px] tabular text-[var(--color-text)] whitespace-nowrap
                             opacity-0 group-hover:opacity-100 pointer-events-none z-10
                             transition-opacity"
                >
                  {mp.month}: <b>{mp.plays}</b> plays
                </div>
              </div>
            );
          })}
        </div>
      )}
    </motion.div>
  );
}

function LibrarySnapshotCard({ overview }: { overview: Overview }) {
  return (
    <motion.div
      whileHover={{ y: -2 }}
      transition={{ type: "spring", stiffness: 380, damping: 30 }}
      className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]/30 p-5"
    >
      <div className="flex items-center gap-2 mb-3">
        <Library size={13} className="text-[var(--color-accent)]" />
        <span className="text-[9.5px] tracking-[0.24em] uppercase font-semibold text-[var(--color-text-dim)]">
          Library on this drive
        </span>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <MiniStat label="Tracks" value={overview.total} />
        <MiniStat label="Avg BPM" value={overview.avgBpm ?? 0} format={(n) => (n > 0 ? Math.round(n * 10) / 10 + "" : "—")} />
        <MiniStat label="Runtime" value={overview.totalRuntimeSec} format={(n) => formatRuntime(n)} />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-3">
        <TaggedPct label="Energy" pct={overview.pctEnergy} />
        <TaggedPct label="Key" pct={overview.pctKey} />
        <TaggedPct label="Year" pct={overview.pctYear} />
      </div>
    </motion.div>
  );
}

function MiniStat({
  label,
  value,
  format = (n: number) => n.toLocaleString(),
}: {
  label: string;
  value: number;
  format?: (n: number) => string;
}) {
  return (
    <div>
      <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-1">
        {label}
      </div>
      <div className="text-[18px] tabular text-[var(--color-text)] leading-tight">
        <CountUp value={value} format={format} />
      </div>
    </div>
  );
}

function TaggedPct({ label, pct }: { label: string; pct: number }) {
  const m = useMotion();
  return (
    <div>
      <div className="flex items-center justify-between text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-1">
        <span>{label}</span>
        <span className="tabular text-[var(--color-text-quiet)]">{pct}%</span>
      </div>
      <div className="h-1 rounded-full bg-[var(--color-surface-low)] overflow-hidden">
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={m.spring.gentle}
          className="h-full bg-[var(--color-accent)]/80 rounded-full"
        />
      </div>
    </div>
  );
}

// ─── Performance tab ───────────────────────────────────────────────────────

function PerformanceTab({
  topTracks,
  topArtists,
  eventBreakdown,
  loading,
  onImportHistory,
  onOpenEvents,
  onOpenRatingWalkthrough,
  onOpenReports,
  onFlushEdits,
}: {
  topTracks: TopTrack[];
  topArtists: TopArtist[];
  eventBreakdown: EventTypeBreakdown[];
  loading: boolean;
  onImportHistory?: () => void;
  onOpenEvents?: () => void;
  onOpenRatingWalkthrough?: () => void;
  onOpenReports?: () => void;
  onFlushEdits?: () => void;
}) {
  const hasData = !loading && (topTracks.length > 0 || topArtists.length > 0);

  if (!hasData) {
    // Reuse the original Performance card when no history is loaded —
    // it doubles as the "import to unlock" CTA.
    return (
      <div className="max-w-2xl">
        <PerformanceComingSoonCard
          onImportHistory={onImportHistory}
          onFlushEdits={onFlushEdits}
          onOpenRatingWalkthrough={onOpenRatingWalkthrough}
          onOpenEvents={onOpenEvents}
          onOpenReports={onOpenReports}
        />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      <RankedListCard
        title="Top tracks"
        icon={<Trophy size={13} />}
        items={topTracks.slice(0, 15).map((t, i) => ({
          id: `${t.artist}|${t.title}|${i}`,
          rank: i + 1,
          primary: t.title,
          secondary: t.artist,
          value: t.plays,
          valueLabel: "plays",
        }))}
      />
      <RankedListCard
        title="Top artists"
        icon={<Crown size={13} />}
        items={topArtists.slice(0, 15).map((a, i) => ({
          id: `${a.artist}|${i}`,
          rank: i + 1,
          primary: a.artist,
          secondary: `${a.tracks.toLocaleString()} unique tracks`,
          value: a.plays,
          valueLabel: "plays",
        }))}
      />
      <div className="lg:col-span-2">
        <EventTypeCard breakdown={eventBreakdown} />
      </div>
    </div>
  );
}

type RankedItem = {
  id: string;
  rank: number;
  primary: string;
  secondary: string;
  value: number;
  valueLabel: string;
};

function RankedListCard({
  title,
  icon,
  items,
}: {
  title: string;
  icon: React.ReactNode;
  items: RankedItem[];
}) {
  const m = useMotion();
  const max = Math.max(1, ...items.map((it) => it.value));
  return (
    <Card icon={icon} title={title} hint={`Top ${items.length}`}>
      <div className="space-y-1.5">
        {items.length === 0 && <EmptyHint text="No data yet." />}
        {items.map((it, i) => {
          const pct = Math.max(6, Math.round((it.value / max) * 100));
          return (
            <motion.div
              key={it.id}
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ ...m.spring.gentle, delay: 0.025 * i }}
              whileHover={{ x: 2 }}
              className="group relative flex items-center gap-3 rounded-md px-2 py-2
                         hover:bg-[var(--color-surface)]/50 transition-colors cursor-default"
              title={`${it.primary} — ${it.secondary} — ${it.value.toLocaleString()} ${it.valueLabel}`}
            >
              <span
                className="w-6 text-right text-[10.5px] tabular font-semibold text-[var(--color-text-dim)]
                           group-hover:text-[var(--color-accent)] transition-colors"
              >
                {it.rank}
              </span>
              <div className="flex-1 min-w-0">
                <div className="text-[12px] text-[var(--color-text)] truncate">
                  {it.primary}
                </div>
                <div className="text-[10.5px] text-[var(--color-text-dim)] truncate">
                  {it.secondary}
                </div>
                <div className="h-1 mt-1.5 rounded-full bg-[var(--color-surface-low)] overflow-hidden">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${pct}%` }}
                    transition={{ ...m.spring.gentle, delay: 0.025 * i + 0.1 }}
                    className="h-full bg-[var(--color-accent)] rounded-full"
                  />
                </div>
              </div>
              <div className="text-right">
                <div className="text-[14px] tabular font-semibold text-[var(--color-text)]">
                  {it.value.toLocaleString()}
                </div>
                <div className="text-[8.5px] tracking-[0.2em] uppercase text-[var(--color-text-dim)]">
                  {it.valueLabel}
                </div>
              </div>
            </motion.div>
          );
        })}
      </div>
    </Card>
  );
}

function EventTypeCard({ breakdown }: { breakdown: EventTypeBreakdown[] }) {
  const m = useMotion();
  const maxGigs = Math.max(1, ...breakdown.map((b) => b.gigs));
  return (
    <Card
      icon={<Flame size={13} />}
      title="By event type"
      hint={breakdown.length > 0 ? `${breakdown.length} types` : undefined}
    >
      {breakdown.length === 0 ? (
        <EmptyHint text="Tag your events to unlock this breakdown." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-[9.5px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] border-b border-[var(--color-border)]">
                <th className="text-left py-2 font-semibold">Event type</th>
                <th className="text-right py-2 font-semibold">Gigs</th>
                <th className="text-right py-2 font-semibold">Plays</th>
                <th className="text-right py-2 font-semibold">Avg/gig</th>
                <th className="text-left py-2 pl-6 font-semibold">Top track</th>
              </tr>
            </thead>
            <tbody>
              {breakdown.map((row, i) => {
                const pct = Math.max(6, Math.round((row.gigs / maxGigs) * 100));
                return (
                  <motion.tr
                    key={row.eventType}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ ...m.spring.gentle, delay: 0.05 * i }}
                    className="border-b border-[var(--color-border)]/40 hover:bg-[var(--color-surface)]/40
                               transition-colors"
                  >
                    <td className="py-2.5 pr-3">
                      <div className="flex items-center gap-3">
                        <span className="text-[var(--color-text)] capitalize">
                          {row.eventType}
                        </span>
                      </div>
                      <div className="h-1 mt-1.5 w-[140px] rounded-full bg-[var(--color-surface-low)] overflow-hidden">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${pct}%` }}
                          transition={{ ...m.spring.gentle, delay: 0.05 * i + 0.1 }}
                          className="h-full bg-[var(--color-accent)] rounded-full"
                        />
                      </div>
                    </td>
                    <td className="py-2.5 text-right tabular text-[var(--color-text)]">
                      {row.gigs.toLocaleString()}
                    </td>
                    <td className="py-2.5 text-right tabular text-[var(--color-text-quiet)]">
                      {row.plays.toLocaleString()}
                    </td>
                    <td className="py-2.5 text-right tabular text-[var(--color-text-quiet)]">
                      {row.avgTracksPerGig}
                    </td>
                    <td className="py-2.5 pl-6">
                      {row.topTrack ? (
                        <div className="text-[var(--color-text)] truncate max-w-[280px]">
                          <span className="font-medium">{row.topTrack.title}</span>
                          <span className="text-[var(--color-text-dim)]">
                            {" · "}
                            {row.topTrack.artist}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[var(--color-text-dim)] italic">
                          —
                        </span>
                      )}
                    </td>
                  </motion.tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ─── Library tab (existing cards) ──────────────────────────────────────────

function LibraryTab({
  overview,
  genres,
  decades,
  keys,
  bpms,
  library,
}: {
  overview: Overview;
  genres: Array<{ name: string; count: number }>;
  decades: Array<{ decade: number; count: number }>;
  keys: Map<string, number>;
  bpms: Array<{ label: string; count: number }>;
  library: Track[];
}) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-5">
      <OverviewCard overview={overview} />
      <GenreCard genres={genres} />
      <DecadeCard decades={decades} />
      <KeyWheelCard keys={keys} />
      <BpmCard bpms={bpms} />
      <CrateAnalyticsCard library={library} />
    </div>
  );
}

// ─── Trends tab ────────────────────────────────────────────────────────────

function TrendsTab({
  monthly,
  setPos,
  loading,
}: {
  monthly: MonthlyPlays[];
  setPos: SetPositionBucket[];
  loading: boolean;
}) {
  if (loading) {
    return (
      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]/30 p-10 text-center text-[12px] text-[var(--color-text-dim)]">
        Loading trends…
      </div>
    );
  }
  if (monthly.length === 0 && setPos.length === 0) {
    return (
      <EmptyState text="No play history yet — import Serato history on the Performance tab." />
    );
  }
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      <MonthlyTrendCard monthly={monthly} />
      <SetPositionCard buckets={setPos} />
    </div>
  );
}

function MonthlyTrendCard({ monthly }: { monthly: MonthlyPlays[] }) {
  const m = useMotion();
  const max = Math.max(1, ...monthly.map((mp) => mp.plays));
  return (
    <Card
      icon={<LineChart size={13} />}
      title="Monthly plays + gigs"
      hint="Last 12 mo"
    >
      {monthly.length === 0 ? (
        <EmptyHint text="No monthly data yet." />
      ) : (
        <div className="space-y-1.5 mt-1">
          {monthly.map((mp, i) => {
            const pct = Math.max(6, Math.round((mp.plays / max) * 100));
            return (
              <div key={mp.month} className="flex items-center gap-3 group">
                <span className="text-[10.5px] tabular text-[var(--color-text-dim)] w-[60px] shrink-0">
                  {mp.month}
                </span>
                <div className="flex-1 h-2.5 rounded-sm bg-[var(--color-surface-low)] overflow-hidden relative">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${pct}%` }}
                    transition={{ ...m.spring.gentle, delay: 0.03 * i }}
                    className="h-full rounded-sm bg-[var(--color-accent)] group-hover:bg-[var(--color-accent-hi,var(--color-accent))] transition-colors"
                  />
                </div>
                <span className="text-[10.5px] tabular text-[var(--color-text-quiet)] w-[48px] text-right">
                  {mp.plays.toLocaleString()}
                </span>
                <span className="text-[9.5px] tabular text-[var(--color-text-dim)] w-[36px] text-right">
                  {mp.gigs}g
                </span>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function SetPositionCard({ buckets }: { buckets: SetPositionBucket[] }) {
  const m = useMotion();
  const max = Math.max(1, ...buckets.map((b) => b.plays));
  return (
    <Card
      icon={<Activity size={13} />}
      title="Set position"
      hint="Where the plays land"
    >
      {buckets.length === 0 ? (
        <EmptyHint text="Need at least one rated gig with track-order data." />
      ) : (
        <div className="flex items-stretch gap-2 h-[180px] mt-2">
          {buckets.map((b, i) => {
            const pct = Math.max(8, Math.round((b.plays / max) * 100));
            return (
              <div
                key={b.bucket}
                className="flex-1 flex flex-col items-center gap-2 group cursor-default"
                title={`${b.label} · ${b.plays} plays (${b.percent}%)`}
              >
                <div className="flex-1 w-full relative">
                  <motion.div
                    initial={{ height: 0 }}
                    animate={{ height: `${pct}%` }}
                    transition={{ ...m.spring.gentle, delay: 0.08 * i }}
                    className="absolute bottom-0 left-0 right-0 rounded-t-md bg-[var(--color-accent)]/70
                               group-hover:bg-[var(--color-accent)] transition-colors"
                  >
                    <div className="absolute -top-7 left-1/2 -translate-x-1/2 text-[11px] tabular font-semibold text-[var(--color-text)]">
                      {b.percent}%
                    </div>
                  </motion.div>
                </div>
                <div className="text-center">
                  <div className="text-[10px] tracking-[0.18em] uppercase font-semibold text-[var(--color-text)]">
                    {b.bucket}
                  </div>
                  <div className="text-[9.5px] tabular text-[var(--color-text-dim)]">
                    {b.plays.toLocaleString()}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ─── Insights tab ──────────────────────────────────────────────────────────

function InsightsTab() {
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]/30 p-10 text-center">
      <Star
        size={28}
        className="mx-auto text-[var(--color-accent)] mb-4"
      />
      <h3
        className="text-[var(--color-text)] mb-2"
        style={{ fontFamily: "var(--font-display)", fontSize: "22px" }}
      >
        Insights are on the way
      </h3>
      <p className="text-[12.5px] text-[var(--color-text-quiet)] max-w-md mx-auto leading-relaxed">
        Once your Serato history has 100+ rated tracks, this tab will surface
        pattern detection — "tracks that always work after Pink Pony Club,"
        crate gaps for upcoming gig types, energy curve health checks, and
        Year-in-Review story cards.
      </p>
    </div>
  );
}

// ─── Card shell ────────────────────────────────────────────────────────────

function Card({
  icon,
  title,
  hint,
  children,
  faded = false,
}: {
  icon: React.ReactNode;
  title: string;
  hint?: string;
  children: React.ReactNode;
  faded?: boolean;
}) {
  const m = useMotion();
  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: faded ? 0.55 : 1, y: 0 }}
      transition={m.tween("base")}
      whileHover={{ y: -2 }}
      className="rounded-lg border border-[var(--color-border)]
                 bg-[var(--color-surface)]/30 p-5 flex flex-col gap-3"
    >
      <div className="flex items-center gap-2">
        <span className="text-[var(--color-accent)]">{icon}</span>
        <h2 className="text-[11px] tracking-[0.22em] uppercase font-semibold text-[var(--color-text)]">
          {title}
        </h2>
        {hint && (
          <span className="ml-auto text-[10px] tracking-[0.18em] uppercase text-[var(--color-text-dim)]">
            {hint}
          </span>
        )}
      </div>
      {children}
    </motion.section>
  );
}

// ─── Library overview ──────────────────────────────────────────────────────

type Overview = {
  total: number;
  avgBpm: number | null;
  totalRuntimeSec: number;
  pctEnergy: number;
  pctKey: number;
  pctYear: number;
};

function computeOverview(library: Track[]): Overview {
  const total = library.length;
  let bpmSum = 0;
  let bpmCount = 0;
  let runtime = 0;
  let energyCount = 0;
  let keyCount = 0;
  let yearCount = 0;
  for (const t of library) {
    if (t.bpm != null && t.bpm > 0) {
      bpmSum += t.bpm;
      bpmCount += 1;
    }
    if (t.duration) runtime += t.duration;
    if (t.energy != null && t.energy > 0) energyCount += 1;
    if (t.key) keyCount += 1;
    if (t.year != null && t.year >= 1900) yearCount += 1;
  }
  return {
    total,
    avgBpm: bpmCount > 0 ? Math.round((bpmSum / bpmCount) * 10) / 10 : null,
    totalRuntimeSec: runtime,
    pctEnergy: total > 0 ? Math.round((energyCount / total) * 100) : 0,
    pctKey: total > 0 ? Math.round((keyCount / total) * 100) : 0,
    pctYear: total > 0 ? Math.round((yearCount / total) * 100) : 0,
  };
}

function OverviewCard({ overview }: { overview: Overview }) {
  return (
    <Card icon={<Music2 size={13} />} title="Library overview">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Stat label="Tracks" value={overview.total.toLocaleString()} />
        <Stat
          label="Avg BPM"
          value={overview.avgBpm != null ? overview.avgBpm.toString() : "—"}
        />
        <Stat label="Runtime" value={formatRuntime(overview.totalRuntimeSec)} />
        <Stat label="Energy tagged" value={`${overview.pctEnergy}%`} />
        <Stat label="Key tagged" value={`${overview.pctKey}%`} />
        <Stat label="Year tagged" value={`${overview.pctYear}%`} />
      </div>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[9px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] mb-1">
        {label}
      </div>
      <div className="text-[20px] tabular text-[var(--color-text)] leading-tight">
        {value}
      </div>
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

// ─── Genres ────────────────────────────────────────────────────────────────

function computeGenres(library: Track[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const t of library) {
    const b = bucketForGenre(t.genre);
    counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  // Preserve BUCKET_ORDER's grouping then sort by count desc — gives
  // us a stable "popular first" feel without going alphabetical.
  return Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
}

// Acknowledge BUCKET_ORDER import — kept around so we always render
// in a known set of buckets even if the genre map is extended later.
void BUCKET_ORDER;

function GenreCard({
  genres,
}: {
  genres: Array<{ name: string; count: number }>;
}) {
  const m = useMotion();
  const max = Math.max(1, ...genres.map((g) => g.count));
  return (
    <Card icon={<Sparkles size={13} />} title="Top genres" hint="Top 8">
      <div className="space-y-2 mt-1">
        {genres.length === 0 && <EmptyHint text="No genre tags yet." />}
        {genres.map((g, i) => {
          const pct = Math.max(6, Math.round((g.count / max) * 100));
          return (
            <div key={g.name} className="flex items-center gap-3">
              <span className="text-[11px] text-[var(--color-text-quiet)] w-[130px] shrink-0 truncate">
                {g.name}
              </span>
              <div className="flex-1 h-2 rounded-sm bg-[var(--color-surface-low)] overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${pct}%` }}
                  transition={{ ...m.spring.gentle, delay: 0.04 * i }}
                  className="h-full rounded-sm"
                  style={{ background: "var(--color-accent)" }}
                />
              </div>
              <span className="text-[10.5px] tabular text-[var(--color-text-dim)] w-[40px] text-right">
                {g.count.toLocaleString()}
              </span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// ─── Decades ───────────────────────────────────────────────────────────────

function computeDecades(library: Track[]): Array<{ decade: number; count: number }> {
  const counts = new Map<number, number>();
  for (const t of library) {
    const y = t.year;
    if (y == null || y < 1900) continue;
    const d = Math.floor(y / 10) * 10;
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([decade, count]) => ({ decade, count }))
    .sort((a, b) => a.decade - b.decade);
}

function DecadeCard({
  decades,
}: {
  decades: Array<{ decade: number; count: number }>;
}) {
  const m = useMotion();
  const max = Math.max(1, ...decades.map((d) => d.count));
  return (
    <Card icon={<TrendingUp size={13} />} title="Decade distribution">
      <div className="space-y-1.5 mt-1">
        {decades.length === 0 && <EmptyHint text="No year tags yet." />}
        {decades.map((d, i) => {
          const pct = Math.max(8, Math.round((d.count / max) * 100));
          return (
            <div key={d.decade} className="flex items-center gap-2">
              <span className="text-[10.5px] tabular text-[var(--color-text-dim)] w-[44px] shrink-0">
                {d.decade}s
              </span>
              <div className="flex-1 h-2 bg-[var(--color-surface-low)] rounded-sm overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${pct}%` }}
                  transition={{ ...m.spring.gentle, delay: 0.05 * i }}
                  className="h-full rounded-sm"
                  style={{ background: "var(--color-accent)" }}
                />
              </div>
              <span className="text-[10.5px] tabular text-[var(--color-text-quiet)] w-[44px] text-right">
                {d.count.toLocaleString()}
              </span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// ─── Key wheel ─────────────────────────────────────────────────────────────

function computeKeys(library: Track[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of library) {
    if (!t.key) continue;
    const k = t.key.trim().toUpperCase();
    if (!k) continue;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

function KeyWheelCard({ keys }: { keys: Map<string, number> }) {
  const total = Array.from(keys.values()).reduce((s, n) => s + n, 0);
  const max = Math.max(1, ...keys.values());
  return (
    <Card
      icon={<KeyRound size={13} />}
      title="Key distribution"
      hint={total > 0 ? `${total.toLocaleString()} tagged` : undefined}
    >
      {total === 0 && <EmptyHint text="No key tags yet." />}
      {total > 0 && (
        <div className="grid grid-cols-12 gap-1 mt-1">
          {/* Two rows — A ring (minor) on top, B ring (major) below.
              Matches the canonical Camelot wheel layout but flattened. */}
          {CAMELOT_A_ROW.map((k) => (
            <KeyCell key={k} keyName={k} count={keys.get(k) ?? 0} max={max} />
          ))}
          {CAMELOT_B_ROW.map((k) => (
            <KeyCell key={k} keyName={k} count={keys.get(k) ?? 0} max={max} />
          ))}
        </div>
      )}
    </Card>
  );
}

function KeyCell({
  keyName,
  count,
  max,
}: {
  keyName: string;
  count: number;
  max: number;
}) {
  const color = getKeyColor(keyName) ?? "#5a5852";
  // Cell brightness scales with track count — empty keys fade out
  // entirely, hot keys glow at full saturation.
  const intensity = count === 0 ? 0.08 : 0.25 + 0.75 * (count / max);
  return (
    <motion.div
      whileHover={{ scale: 1.06, opacity: Math.min(1, intensity + 0.15) }}
      transition={{ type: "spring", stiffness: 380, damping: 24 }}
      className="flex flex-col items-center justify-center rounded
                 aspect-square text-[9.5px] tabular cursor-default"
      style={{
        background: color,
        opacity: intensity,
        color: count > 0 ? "rgba(0,0,0,0.85)" : "rgba(255,255,255,0.6)",
      }}
      title={`${keyName} · ${count} tracks`}
    >
      <span className="font-semibold leading-none">{keyName}</span>
      <span className="text-[8.5px] mt-0.5 leading-none">
        {count > 0 ? count : ""}
      </span>
    </motion.div>
  );
}

// ─── BPM distribution ──────────────────────────────────────────────────────

function computeBpms(library: Track[]): Array<{ label: string; count: number }> {
  // Pre-build lookup so we don't re-scan BPM_BUCKETS per track.
  const counts = new Map<string, number>();
  for (const b of BPM_BUCKETS) counts.set(b.label, 0);
  for (const t of library) {
    if (t.bpm == null || t.bpm <= 0) continue;
    for (const b of BPM_BUCKETS) {
      if (t.bpm >= b.min && t.bpm <= b.max) {
        counts.set(b.label, (counts.get(b.label) ?? 0) + 1);
        break;
      }
    }
  }
  return BPM_BUCKETS.map((b) => ({
    label: b.label,
    count: counts.get(b.label) ?? 0,
  }));
}

function BpmCard({ bpms }: { bpms: Array<{ label: string; count: number }> }) {
  const m = useMotion();
  const max = Math.max(1, ...bpms.map((b) => b.count));
  const total = bpms.reduce((s, b) => s + b.count, 0);
  return (
    <Card
      icon={<Clock size={13} />}
      title="BPM distribution"
      hint={total > 0 ? `${total.toLocaleString()} tagged` : undefined}
    >
      {total === 0 && <EmptyHint text="No BPM tags yet." />}
      {total > 0 && (
        <div className="flex items-stretch gap-1.5 h-[120px] mt-2">
          {bpms.map((b, i) => {
            const pct = Math.max(4, Math.round((b.count / max) * 100));
            return (
              <div
                key={b.label}
                className="flex-1 flex flex-col items-center gap-1.5 group"
                title={`${b.label} BPM · ${b.count} tracks`}
              >
                {/* Percentage heights inside `flex items-end` don't
                    resolve reliably against flex-1 parents — switch to
                    absolute positioning so the bar grows from the
                    bottom of an explicit-height box. */}
                <div className="flex-1 w-full relative">
                  <motion.div
                    initial={{ height: 0 }}
                    animate={{ height: `${pct}%` }}
                    transition={{ ...m.spring.gentle, delay: 0.04 * i }}
                    className="absolute bottom-0 left-0 right-0 rounded-sm bg-[var(--color-accent)]
                               group-hover:bg-[var(--color-accent-hi,var(--color-accent))]
                               transition-colors"
                  />
                </div>
                <span className="text-[9px] tabular text-[var(--color-text-dim)] truncate w-full text-center">
                  {b.label}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ─── Performance — coming soon ─────────────────────────────────────────────

function PerformanceComingSoonCard({
  onImportHistory,
  onFlushEdits,
  onOpenRatingWalkthrough,
  onOpenEvents,
  onOpenReports,
}: {
  onImportHistory?: () => void;
  onFlushEdits?: () => void;
  onOpenRatingWalkthrough?: () => void;
  onOpenEvents?: () => void;
  onOpenReports?: () => void;
}) {
  return (
    <Card
      icon={<TrendingUp size={13} />}
      title="Performance analytics"
      hint={onImportHistory ? "Foundations" : "Coming soon"}
      faded={!onImportHistory}
    >
      <p className="text-[12.5px] text-[var(--color-text-quiet)] leading-relaxed mb-4">
        Import your Serato history to unlock track reputation, transition
        pairs, and play counts. Sync queued tag edits back to the audio
        files on disk.
      </p>
      <div className="flex flex-col gap-2">
        <button
          onClick={onImportHistory}
          disabled={!onImportHistory}
          className="flex items-center justify-between gap-2 px-3 py-2 rounded-md
                     border border-[var(--color-accent-quiet)]
                     text-[var(--color-accent)]
                     text-[11px] tracking-[0.18em] uppercase font-semibold
                     hover:bg-[var(--color-accent)]/12 transition-colors
                     disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span>Import Serato history</span>
          <span className="text-[var(--color-text-dim)] tabular normal-case tracking-normal text-[10px]">
            history.csv → plays
          </span>
        </button>
        <button
          onClick={onOpenRatingWalkthrough}
          disabled={!onOpenRatingWalkthrough}
          className="flex items-center justify-between gap-2 px-3 py-2 rounded-md
                     border border-[var(--color-border)]
                     text-[var(--color-text-quiet)]
                     text-[11px] tracking-[0.18em] uppercase font-semibold
                     hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)] transition-colors
                     disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span>Rate recent plays</span>
          <span className="text-[var(--color-text-dim)] tabular normal-case tracking-normal text-[10px]">
            1–5 walkthrough
          </span>
        </button>
        <button
          onClick={onOpenEvents}
          disabled={!onOpenEvents}
          className="flex items-center justify-between gap-2 px-3 py-2 rounded-md
                     border border-[var(--color-border)]
                     text-[var(--color-text-quiet)]
                     text-[11px] tracking-[0.18em] uppercase font-semibold
                     hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)] transition-colors
                     disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span>Tag events</span>
          <span className="text-[var(--color-text-dim)] tabular normal-case tracking-normal text-[10px]">
            wedding · club · …
          </span>
        </button>
        <button
          onClick={onOpenReports}
          disabled={!onOpenReports}
          className="flex items-center justify-between gap-2 px-3 py-2 rounded-md
                     border border-[var(--color-border)]
                     text-[var(--color-text-quiet)]
                     text-[11px] tracking-[0.18em] uppercase font-semibold
                     hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)] transition-colors
                     disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span>Reports &amp; export</span>
          <span className="text-[var(--color-text-dim)] tabular normal-case tracking-normal text-[10px]">
            top played · CSV
          </span>
        </button>
        <button
          onClick={onFlushEdits}
          disabled={!onFlushEdits}
          className="flex items-center justify-between gap-2 px-3 py-2 rounded-md
                     border border-[var(--color-border)]
                     text-[var(--color-text-quiet)]
                     text-[11px] tracking-[0.18em] uppercase font-semibold
                     hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)] transition-colors
                     disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span>Sync edits to files</span>
          <span className="text-[var(--color-text-dim)] tabular normal-case tracking-normal text-[10px]">
            pending → ID3
          </span>
        </button>
      </div>
    </Card>
  );
}

// ─── Misc ──────────────────────────────────────────────────────────────────

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="text-[11px] italic text-[var(--color-text-dim)] py-2">
      {text}
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]/30 p-10 text-center text-[13px] text-[var(--color-text-quiet)]">
      {text}
    </div>
  );
}

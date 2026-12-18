/**
 * Inspiration — top-level destination for curated playlist starting points.
 *
 * Three surfaces stack on this page:
 *   1. Live Spotify search bar (replaces the curated grid with results
 *      while the user is querying).
 *   2. "For you" row — top-3 curated picks re-ranked against Danny's
 *      recent play history via Last.fm similar-track lookups.
 *   3. Curated grid — the bundled 14-card baseline.
 *
 * Card-click pipeline: card → peek modal (shows tracklist + library
 * overlap) → user clicks "Scrape this" → host's `onPickPlaylist` fires.
 * For curated cards the tracklist is bundled JSON; for search results
 * it's lazy-fetched from Spotify when the modal opens.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Lightbulb,
  RotateCw,
  Sparkles,
  Star,
  LineChart,
  Flame,
  Disc3,
} from "lucide-react";
import { motion } from "motion/react";
import { InspirationBoard } from "../scrape/InspirationBoard";
import { InspirationPeekModal } from "./InspirationPeekModal";
import { ForYouRow } from "./ForYouRow";
import { YourFloorRow } from "./YourFloorRow";
import { TrendingRow } from "./TrendingRow";
import { ChartsRow } from "./ChartsRow";
import { MixesRow } from "./MixesRow";
import { InspirationSearch } from "./InspirationSearch";
import { InspirationCard } from "./InspirationCard";
import type { Track } from "../../lib/db";
import type { InspirationPlaylist } from "../../lib/inspiration-board";
import type { PlayingMix } from "../../components/MixcloudPlayerBar";
import {
  buildLibraryIndex,
  computeOverlap,
} from "../../lib/inspiration-overlap";
import { loadSettings } from "../../lib/settings";
import { fetchPlaylistTracksLite } from "../../lib/spotify";
import { fetchMixcloudTracklist } from "../../lib/mixcloud";
import type { MultiSearchResults } from "../../lib/inspiration-multi-search";
import {
  bumpInspirationRotation,
  refreshAllInspirationRuntime,
} from "../../lib/inspiration-refresh";

// ─── Tab system ────────────────────────────────────────────────────────────
// Each source becomes its own tab. Only the active tab's row is rendered
// at a time — Network/Last.fm calls + heavier queries (Your Floor SQL,
// Billboard scrape, etc.) don't fire for tabs you haven't visited yet,
// so first paint is way faster than the old "render every row" pile.

const TAB_IDS = [
  "for-you",
  "your-floor",
  "charts",
  "trending",
  "mixes",
  "curated",
] as const;
type TabId = (typeof TAB_IDS)[number];

const TAB_META: Record<
  TabId,
  { label: string; Icon: typeof Sparkles; tagline: string }
> = {
  "for-you": {
    label: "For you",
    Icon: Sparkles,
    tagline: "Based on your recent plays · Last.fm similar",
  },
  "your-floor": {
    label: "Your floor",
    Icon: Star,
    tagline: "What's actually filled your floor at past gigs",
  },
  charts: {
    label: "Charts",
    Icon: LineChart,
    tagline: "The real Billboard Hot 100 — scraped live",
  },
  trending: {
    label: "Trending",
    Icon: Flame,
    tagline: "Top 50 USA, TikTok viral, hot rap · weekly-ish",
  },
  mixes: {
    label: "DJ mixes",
    Icon: Disc3,
    tagline: "What working DJs played, via Mixcloud",
  },
  curated: {
    label: "Curated",
    Icon: Lightbulb,
    tagline: "Hand-picked event-DJ canon",
  },
};

const TAB_STORAGE_KEY = "groovix-tagdeck:inspiration-tab";

function readTab(): TabId {
  try {
    const v = localStorage.getItem(TAB_STORAGE_KEY);
    if ((TAB_IDS as readonly string[]).includes(v ?? "")) return v as TabId;
  } catch {
    /* ignore */
  }
  return "for-you";
}

type Props = {
  /** Final commit — invoked from the peek modal's "Scrape this" button.
   *  Host sets the scrape input + navigates to Scrape; the existing
   *  auto-scrape effect there handles the network. */
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
  /** Active tag filter on the curated grid, lifted to the App so chip
   *  selection survives navigating away and back. */
  filterTag: string | null;
  onFilterChange: (tag: string | null) => void;
  /** Local library — drives the "X/Y yours" overlap badge on every card
   *  AND the per-track dots in the peek modal. */
  library: Track[];
  /** Currently-playing Mixcloud mix, lifted to App so playback survives
   *  modal close + view switches. The peek modal's Play button writes
   *  to this via {@link onPlayMixcloud}. */
  playingMixcloud: PlayingMix | null;
  onPlayMixcloud: (mix: PlayingMix | null) => void;
};

const EMPTY_MULTI_RESULTS: MultiSearchResults = {
  query: "",
  spotify: [],
  mixcloud: [],
  curated: [],
  trending: [],
};

export function InspirationView({
  onPickPlaylist,
  filterTag,
  onFilterChange,
  library,
  playingMixcloud,
  onPlayMixcloud,
}: Props) {
  // Peek-modal state. Holding the playlist itself doubles as "is open" —
  // null = closed. We mutate `tracks` on this object after the lazy
  // fetch lands so the modal re-renders with overlap.
  const [peek, setPeek] = useState<InspirationPlaylist | null>(null);
  const [loadingTracks, setLoadingTracks] = useState(false);

  // Search state. Empty `query` means "no active search" — restore the
  // curated grid + For You row. Non-empty + non-empty results = show
  // search results; non-empty + empty results = show "no matches".
  const [searchResults, setSearchResults] =
    useState<MultiSearchResults>(EMPTY_MULTI_RESULTS);
  const [searchLoading, setSearchLoading] = useState(false);

  // Active source tab. Persisted across mounts so the user lands on
  // their last-viewed tab when navigating away and back.
  const [activeTab, setActiveTab] = useState<TabId>(() => readTab());
  useEffect(() => {
    try {
      localStorage.setItem(TAB_STORAGE_KEY, activeTab);
    } catch {
      /* ignore */
    }
  }, [activeTab]);

  // Refresh, two modes:
  //   - Default click (instant): rotates the pool — picks a different
  //     candidate per seed from the already-cached top-5. No network,
  //     no spinner. Also re-queries dynamic rows (For You, Your Floor).
  //   - Shift+click (deep, slow): rebuilds the curated + trending
  //     pools by re-searching Spotify, then rotates. ~10-15s with a
  //     spinner. Use when the cached pool itself feels stale (Spotify
  //     follower rankings shifted, new viral mirrors etc.).
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = useCallback(
    async (e?: { shiftKey?: boolean }) => {
      if (refreshing) return;
      const deep = !!e?.shiftKey;
      if (deep) {
        setRefreshing(true);
        try {
          await refreshAllInspirationRuntime();
        } catch {
          /* fall through — instant rotation below still runs */
        } finally {
          setRefreshing(false);
        }
      } else {
        // Instant rotation — bumps the per-seed offset so each row
        // shows a different candidate from its pool.
        bumpInspirationRotation();
      }
      setRefreshKey((k) => k + 1);
    },
    [refreshing],
  );

  const handleSearchResults = useCallback((results: MultiSearchResults) => {
    setSearchResults(results);
  }, []);

  // Library index built once at this level for the peek modal + ForYouRow.
  // The board + ForYouRow build their own internally for per-card overlap —
  // small duplicate cost, kept simple.
  const libIndex = useMemo(() => buildLibraryIndex(library), [library]);

  const peekOverlap = useMemo(() => {
    if (!peek || !peek.tracks || peek.tracks.length === 0) return null;
    return computeOverlap(peek.tracks, libIndex);
  }, [peek, libIndex]);

  // Click handler used by every card surface. Curated/Trending cards
  // already have tracks; search-result cards trigger a lazy fetch
  // (Spotify or Mixcloud, depending on the source) and patch the open
  // playlist.
  const openPeek = useCallback(async (playlist: InspirationPlaylist) => {
    setPeek(playlist);
    if (playlist.tracks && playlist.tracks.length > 0) return;
    setLoadingTracks(true);
    try {
      let tracks: InspirationPlaylist["tracks"] | undefined;
      if (playlist.id.startsWith("mixcloud:")) {
        // The Mixcloud id is `mixcloud:/{user}/{slug}/` — strip the
        // prefix to get the raw key the GraphQL fetcher wants.
        const mixKey = playlist.id.slice("mixcloud:".length);
        const fetched = await fetchMixcloudTracklist(mixKey);
        tracks = fetched.map((t) => ({
          artist: t.artist,
          title: t.title,
          duration_ms: null,
        }));
      } else {
        const settings = await loadSettings();
        if (
          settings.spotify?.clientId &&
          settings.spotify?.clientSecret
        ) {
          tracks = await fetchPlaylistTracksLite(
            playlist.id,
            settings.spotify,
          );
        }
      }
      // Patch the open playlist with the fetched tracks. Closing the
      // modal mid-fetch is fine — the state setter is no-op if peek
      // changed.
      setPeek((prev) =>
        prev && prev.id === playlist.id ? { ...prev, tracks } : prev,
      );
    } catch {
      /* leave tracks empty — modal shows "no tracklist" */
    } finally {
      setLoadingTracks(false);
    }
  }, []);

  const totalSearchHits =
    searchResults.spotify.length +
    searchResults.mixcloud.length +
    searchResults.curated.length +
    searchResults.trending.length;
  const showingSearch = searchResults.query.length > 0;

  return (
    <div className="h-full overflow-y-auto bg-[var(--color-bg)]">
      <div className="max-w-[1100px] mx-auto px-8 py-8">
        <div className="mb-8">
          <div className="flex items-center gap-2 mb-2">
            <Lightbulb size={14} className="text-[var(--color-accent)]" />
            <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
              Inspiration · curated
            </span>
          </div>
          <h1
            className="text-[var(--color-text)] tracking-tight"
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "32px",
              lineHeight: 1,
            }}
          >
            Inspiration
          </h1>
          <p className="mt-3 text-[13px] text-[var(--color-text-quiet)] max-w-2xl">
            Hand-picked playlist starting points — or search Spotify for any
            vibe. Click a card to peek at the tracklist; green checks show
            what you already have.
          </p>
        </div>

        {/* Search header + manual refresh, always visible. */}
        <div className="mb-6 flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <InspirationSearch
              onResults={handleSearchResults}
              onLoadingChange={setSearchLoading}
            />
          </div>
          <button
            onClick={(e) => void handleRefresh({ shiftKey: e.shiftKey })}
            disabled={refreshing}
            title={
              refreshing
                ? "Deep refresh — re-searching Spotify, takes 10-15 seconds…"
                : "Click: instant shuffle (rotates the cached pool, free).\nShift+click: deep refresh (re-searches Spotify + rebuilds the pool, 10-15s)."
            }
            aria-label="Refresh inspiration board"
            className="shrink-0 w-10 h-10 rounded-md flex items-center justify-center
                       border border-[var(--color-border)] bg-[var(--color-surface)]
                       text-[var(--color-text-quiet)]
                       hover:text-[var(--color-text)]
                       hover:border-[var(--color-accent-quiet,var(--color-border))]
                       disabled:opacity-60 disabled:cursor-not-allowed
                       transition-colors"
          >
            <RotateCw
              size={14}
              className={refreshing ? "animate-spin" : ""}
            />
          </button>
        </div>

        {showingSearch ? (
          <SearchResultsSurface
            results={searchResults}
            totalHits={totalSearchHits}
            loading={searchLoading}
            libIndex={libIndex}
            onPickPlaylist={openPeek}
          />
        ) : (
          <>
            <TabBar activeTab={activeTab} onTabChange={setActiveTab} />
            {/* Active-tab body. Re-key on tab id so swapping tabs doesn't
                animate the OLD tab's last position into the new tab's
                first position (motion's default would cross-fade and
                look weird). */}
            <div key={activeTab} className="pt-2">
              {activeTab === "for-you" && (
                <ForYouRow
                  onPickPlaylist={openPeek}
                  library={library}
                  refreshKey={refreshKey}
                />
              )}
              {activeTab === "your-floor" && (
                <YourFloorRow
                  onPickPlaylist={openPeek}
                  library={library}
                  refreshKey={refreshKey}
                />
              )}
              {activeTab === "charts" && (
                <ChartsRow
                  onPickPlaylist={openPeek}
                  library={library}
                  refreshKey={refreshKey}
                />
              )}
              {activeTab === "trending" && (
                <TrendingRow
                  onPickPlaylist={openPeek}
                  library={library}
                  refreshKey={refreshKey}
                />
              )}
              {activeTab === "mixes" && (
                <MixesRow
                  onPickPlaylist={openPeek}
                  library={library}
                  refreshKey={refreshKey}
                />
              )}
              {activeTab === "curated" && (
                <InspirationBoard
                  onPickPlaylist={openPeek}
                  filterTag={filterTag}
                  onFilterChange={onFilterChange}
                  library={library}
                  refreshKey={refreshKey}
                />
              )}
            </div>
          </>
        )}
      </div>

      <InspirationPeekModal
        open={peek !== null}
        onClose={() => setPeek(null)}
        playlist={peek}
        overlap={peekOverlap}
        loadingTracks={loadingTracks}
        playingMixcloud={playingMixcloud}
        onPlayMixcloud={onPlayMixcloud}
        onScrape={(playlist) => {
          setPeek(null);
          onPickPlaylist(playlist);
        }}
      />
    </div>
  );
}

// ─── Search results surface ────────────────────────────────────────────────

function SearchResultsSurface({
  results,
  totalHits,
  loading,
  libIndex,
  onPickPlaylist,
}: {
  results: MultiSearchResults;
  totalHits: number;
  loading: boolean;
  libIndex: ReturnType<typeof buildLibraryIndex>;
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
}) {
  const query = results.query;
  if (loading && totalHits === 0) {
    return (
      <div className="rounded-md border border-dashed border-[var(--color-border)] px-4 py-8 text-center text-[12px] text-[var(--color-text-dim)]">
        Searching Spotify · Mixcloud · curated · trending for{" "}
        <span className="text-[var(--color-text-quiet)]">{query}</span>…
      </div>
    );
  }
  if (totalHits === 0) {
    return (
      <div className="rounded-md border border-dashed border-[var(--color-border)] px-4 py-8 text-center text-[12px] text-[var(--color-text-dim)]">
        No matches in any source for{" "}
        <span className="text-[var(--color-text-quiet)]">{query}</span>.
      </div>
    );
  }
  // Sections render in order of how "rich" the source's results are:
  // Curated + Trending first since they're full-data; then Spotify;
  // then Mixcloud (where the tracklist won't be there until peek).
  return (
    <motion.div
      className="space-y-8"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
    >
      <div className="text-[11px] text-[var(--color-text-dim)]">
        {totalHits} result{totalHits === 1 ? "" : "s"} across {" "}
        <span className="text-[var(--color-text-quiet)]">
          Spotify · Mixcloud · curated · trending
        </span>{" "}
        for <span className="text-[var(--color-text-quiet)]">“{query}”</span>
      </div>
      <SearchSection
        eyebrow="Curated · hand-picked"
        results={results.curated}
        libIndex={libIndex}
        onPickPlaylist={onPickPlaylist}
      />
      <SearchSection
        eyebrow="Trending · charts &amp; viral"
        results={results.trending}
        libIndex={libIndex}
        onPickPlaylist={onPickPlaylist}
      />
      <SearchSection
        eyebrow="Spotify · live search"
        results={results.spotify}
        libIndex={libIndex}
        onPickPlaylist={onPickPlaylist}
      />
      <SearchSection
        eyebrow="Mixcloud · DJ mixes"
        results={results.mixcloud}
        libIndex={libIndex}
        onPickPlaylist={onPickPlaylist}
      />
    </motion.div>
  );
}

function SearchSection({
  eyebrow,
  results,
  libIndex,
  onPickPlaylist,
}: {
  eyebrow: string;
  results: InspirationPlaylist[];
  libIndex: ReturnType<typeof buildLibraryIndex>;
  onPickPlaylist: (playlist: InspirationPlaylist) => void;
}) {
  if (results.length === 0) return null;
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <span
          className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]"
          dangerouslySetInnerHTML={{ __html: eyebrow }}
        />
        <span className="text-[10px] text-[var(--color-text-dim)] normal-case tracking-normal">
          · {results.length} result{results.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
        {results.map((p, i) => (
          <InspirationCard
            key={p.id}
            playlist={p}
            index={i}
            libIndex={libIndex}
            onClick={() => onPickPlaylist(p)}
          />
        ))}
      </div>
    </section>
  );
}

// ─── Top tab bar ───────────────────────────────────────────────────────────

function TabBar({
  activeTab,
  onTabChange,
}: {
  activeTab: TabId;
  onTabChange: (id: TabId) => void;
}) {
  return (
    <div>
      <div
        className="flex items-center gap-1 overflow-x-auto border-b border-[var(--color-border)] mb-2"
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
                  layoutId="inspiration-tab-underline"
                  transition={{ type: "spring", stiffness: 380, damping: 32 }}
                  className="absolute left-2 right-2 -bottom-px h-0.5 rounded-t bg-[var(--color-accent)]"
                  aria-hidden
                />
              )}
            </button>
          );
        })}
      </div>
      <div className="text-[11px] text-[var(--color-text-dim)] mb-4 normal-case tracking-normal">
        {TAB_META[activeTab].tagline}
      </div>
    </div>
  );
}

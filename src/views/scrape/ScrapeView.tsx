import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  Search,
  Settings2,
  X,
  ArrowRight,
  Loader2,
  Lightbulb,
} from "lucide-react";
import {
  formatFollowers,
  formatMs,
  formatTrackDuration,
  type ScrapedPlaylist,
} from "./mock-playlist";
import { extractPlaylistId, fetchPlaylist } from "../../lib/spotify";
import { loadSettings } from "../../lib/settings";
import { extractTitleAndTracks, parseTrackList } from "../../lib/parse-list";
import { useMotion } from "../../hooks/useMotion";

type Props = {
  /** Current scraped playlist, persisted in App so it survives nav. */
  playlist: ScrapedPlaylist | null;
  /** Last URL/text we scraped — kept so a return-trip doesn't re-fire
   *  the network on remount. */
  lastInput: string;
  onPlaylistChange: (
    pl: ScrapedPlaylist | null,
    sourceInput: string,
  ) => void;
  /** Navigate to the Match step. Called when the user clicks `+ Match`
   *  on an already-scraped playlist. */
  onContinueToMatch: () => void;
  /** Switch the host to the Inspiration top-level destination. Empty-state
   *  CTA link uses this since the board itself no longer lives here. */
  onGoToInspiration: () => void;
};

export function ScrapeView({
  playlist,
  lastInput,
  onPlaylistChange,
  onContinueToMatch,
  onGoToInspiration,
}: Props) {
  // The input field re-hydrates from `lastInput` on mount so navigating
  // back to Scrape shows the URL the user had typed.
  const [url, setUrl] = useState(lastInput);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputMode = useMemo<"spotify" | "list" | "empty">(() => {
    if (!url.trim()) return "empty";
    return extractPlaylistId(url) ? "spotify" : "list";
  }, [url]);

  // Auto-scrape — same idea as before, but
  //   1. Doesn't auto-navigate to Match anymore (stays on Scrape so the
  //      user can review the results).
  //   2. Skips re-firing for inputs we already have a playlist for
  //      (handles back-nav from Match without hitting Spotify again).
  const lastAutoFiredInput = useRef<string>(
    playlist && lastInput === url ? url : "",
  );
  useEffect(() => {
    if (loading) return;
    if (inputMode !== "spotify") return;
    const id = extractPlaylistId(url);
    if (!id) return;
    if (lastAutoFiredInput.current === url) return;
    // Already have results for this exact URL — skip the fetch.
    if (playlist && lastInput === url) {
      lastAutoFiredInput.current = url;
      return;
    }
    const t = setTimeout(() => {
      lastAutoFiredInput.current = url;
      handleScrape();
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, inputMode]);

  /** Scrape only — populates the view's playlist, does NOT navigate. */
  const handleScrape = async () => {
    if (!url.trim()) return;
    setError(null);

    if (inputMode === "spotify") {
      setLoading(true);
      try {
        const settings = await loadSettings();
        if (!settings.spotify)
          throw new Error("Spotify credentials not configured.");
        const pl = await fetchPlaylist(url, settings.spotify);
        onPlaylistChange(pl, url);
      } catch (e) {
        setError((e as Error).message);
        // Don't clear the existing playlist — leave the user's prior
        // scrape visible while they fix the URL.
      } finally {
        setLoading(false);
      }
      return;
    }

    // List mode — same parsing as before.
    const settings = await loadSettings();
    const [maybeTitle, remainder] = extractTitleAndTracks(url);
    const parsed = parseTrackList(remainder, settings.formatTemplate);
    if (parsed.length === 0) {
      setError(
        "No tracks parsed. Try one track per line in 'Artist — Title' format.",
      );
      return;
    }
    const pl = buildListPlaylist(maybeTitle, parsed);
    onPlaylistChange(pl, url);
  };

  /** Scrape + immediately navigate to Match. Used by the `+ Match` button. */
  const handleScrapeAndMatch = async () => {
    // If we already have a fresh playlist for this URL, jump straight.
    if (playlist && lastInput === url) {
      onContinueToMatch();
      return;
    }
    await handleScrape();
    // We can't reliably read the post-await state here, so let the
    // useEffect below catch the case where playlist becomes populated.
    pendingMatchNav.current = true;
  };

  // When scrape finishes successfully and the user had clicked Match
  // (not Scrape-only), navigate forward.
  const pendingMatchNav = useRef(false);
  useEffect(() => {
    if (pendingMatchNav.current && playlist && lastInput === url && !loading) {
      pendingMatchNav.current = false;
      onContinueToMatch();
    }
  }, [playlist, lastInput, url, loading, onContinueToMatch]);

  return (
    <div className="flex flex-col h-full bg-[var(--color-bg)]">
      <ScrapeToolbar
        url={url}
        onUrlChange={setUrl}
        onScrape={handleScrape}
        onMatch={handleScrapeAndMatch}
        canAct={!!url.trim() && !loading}
        loading={loading}
        inputMode={inputMode}
        hasPlaylist={!!playlist}
      />
      {error && (
        <div className="px-6 py-2 border-b border-[var(--color-border)] bg-[rgba(var(--color-error-rgb),0.08)] text-[12px] text-[var(--color-error)]">
          {error}
        </div>
      )}
      <div className="flex-1 overflow-hidden">
        {playlist ? (
          <ScrapeBody playlist={playlist} />
        ) : loading ? (
          <LoadingState />
        ) : (
          <EmptyState onGoToInspiration={onGoToInspiration} />
        )}
      </div>
      {playlist && (
        <ScrapeFooter
          trackCount={playlist.track_count}
          onMatch={() => onContinueToMatch()}
        />
      )}
    </div>
  );
}

/** Build a synthetic ScrapedPlaylist from parsed list lines so the Match
 *  step gets the same shape it would from Spotify. Year stats stay empty
 *  since pasted lists don't carry release dates. */
function buildListPlaylist(
  name: string | null,
  parsed: ReturnType<typeof parseTrackList>,
): ScrapedPlaylist {
  const artistCount = new Map<string, number>();
  for (const t of parsed) {
    const a = t.artist?.trim();
    if (!a) continue;
    artistCount.set(a, (artistCount.get(a) ?? 0) + 1);
  }
  const topArtists = Array.from(artistCount.entries())
    .map(([n, count]) => ({ name: n, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  return {
    source: "list",
    name: name?.trim() || "Pasted list",
    description: "",
    duration_ms: 0,
    track_count: parsed.length,
    top_artists: topArtists,
    top_genres: [],
    decades: [],
    tracks: parsed.map((p) => ({
      artist: p.artist ?? "",
      title: p.title ?? "",
      duration_ms: 0,
    })),
  };
}

function LoadingState() {
  return (
    <div className="h-full flex items-center justify-center">
      <div className="flex flex-col items-center gap-3 text-[var(--color-text-dim)]">
        <Loader2 size={28} className="animate-spin text-[var(--color-accent)]" />
        <p className="text-[12px] tracking-[0.18em] uppercase">
          Fetching playlist from Spotify…
        </p>
      </div>
    </div>
  );
}

// ─── toolbar ────────────────────────────────────────────────────────────────

function ScrapeToolbar({
  url,
  onUrlChange,
  onScrape,
  onMatch,
  canAct,
  loading,
  inputMode,
  hasPlaylist,
}: {
  url: string;
  onUrlChange: (v: string) => void;
  onScrape: () => void;
  onMatch: () => void;
  canAct: boolean;
  loading?: boolean;
  inputMode: "spotify" | "list" | "empty";
  hasPlaylist: boolean;
}) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);

  // Auto-grow the textarea up to 6 rows; scroll after that.
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    const max = 6 * 24 + 22; // ~6 lines plus padding
    ta.style.height = Math.min(ta.scrollHeight, max) + "px";
  }, [url]);

  return (
    <div className="px-6 pt-4 pb-6 border-b border-[var(--color-border)]">
      <div className="flex items-start gap-2">
        <div className="relative flex-1">
          <Search
            size={14}
            className="absolute left-3 top-[14px] text-[var(--color-accent)] pointer-events-none"
          />
          <textarea
            ref={taRef}
            value={url}
            onChange={(e) => onUrlChange(e.target.value)}
            onKeyDown={(e) => {
              // Cmd/Ctrl+Enter scrapes without inserting a newline. To
              // advance to Match, click the Match button.
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                onScrape();
              }
            }}
            placeholder="Paste a Spotify playlist URL — or a flat track list, one per line"
            rows={1}
            className="w-full pl-9 pr-9 py-2.5 rounded-md resize-none
                       bg-[var(--color-surface)]
                       border border-[var(--color-accent)]
                       text-[14px] text-[var(--color-text)]
                       placeholder:text-[var(--color-text-dim)]
                       focus:outline-none
                       focus:bg-[var(--color-surface-hi)]
                       transition-colors leading-[24px]"
          />
          {url && (
            <button
              onClick={() => onUrlChange("")}
              className="absolute right-2 top-[10px]
                         w-6 h-6 rounded-full flex items-center justify-center
                         text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                         hover:bg-[var(--color-surface-hi)] transition-colors"
            >
              <X size={12} />
            </button>
          )}
          {/* Input-mode chip — shows what we think the input is. */}
          {inputMode !== "empty" && (
            <div className="absolute left-9 -bottom-5 flex items-center gap-1.5">
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded
                           text-[9px] tracking-[0.18em] uppercase font-semibold"
                style={{
                  background:
                    inputMode === "spotify"
                      ? "rgba(95, 196, 220, 0.14)"
                      : "rgba(232, 160, 92, 0.14)",
                  color: inputMode === "spotify" ? "#5fc4dc" : "#e8a05c",
                }}
              >
                <span>●</span>{" "}
                {inputMode === "spotify" ? "Spotify URL" : "Pasted list"}
              </span>
              <span className="text-[9px] tracking-[0.18em] uppercase
                                text-[var(--color-text-dim)]">
                ⌘↵ to scrape
              </span>
            </div>
          )}
        </div>
        <button
          className="w-10 h-10 rounded-md border border-[var(--color-border)]
                     bg-[var(--color-surface)]
                     text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                     hover:bg-[var(--color-surface-hi)] transition-colors
                     flex items-center justify-center"
          title="Parsing options"
        >
          <Settings2 size={14} />
        </button>

        {/* Scrape button — fetch + show, stay on this view. Becomes a
            secondary "Re-scrape" once we already have a playlist for
            the current URL. */}
        <motion.button
          whileHover={{ scale: canAct ? 1.02 : 1 }}
          whileTap={{ scale: canAct ? 0.97 : 1 }}
          onClick={onScrape}
          disabled={!canAct}
          title={hasPlaylist ? "Re-scrape current URL" : "Scrape playlist"}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-md
                      text-[12px] tracking-[0.18em] uppercase font-semibold
                      transition-colors
                      ${
                        canAct
                          ? "border border-[var(--color-accent-quiet)] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/12"
                          : "border border-[var(--color-border)] text-[var(--color-text-dim)] cursor-not-allowed"
                      }`}
        >
          {loading ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Search size={13} />
          )}
          <span>{hasPlaylist ? "Re-scrape" : "Scrape"}</span>
        </motion.button>

        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.97 }}
          onClick={onMatch}
          disabled={!canAct}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-md
                      text-[12px] tracking-[0.18em] uppercase font-semibold
                      transition-colors
                      ${
                        canAct
                          ? "bg-[var(--color-accent)] text-[var(--color-bg)] hover:brightness-110"
                          : "bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-dim)] cursor-not-allowed"
                      }`}
        >
          {loading ? (
            <>
              <Loader2 size={14} className="animate-spin" />
              <span>Fetching…</span>
            </>
          ) : (
            <>
              <span>+ Match</span>
              <ArrowRight size={14} />
            </>
          )}
        </motion.button>
      </div>
    </div>
  );
}

// ─── empty state ────────────────────────────────────────────────────────────

function EmptyState({
  onGoToInspiration,
}: {
  onGoToInspiration: () => void;
}) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto px-12 py-10 space-y-10">
        {/* Top row: tips left, Recent crates right */}
        <div className="grid grid-cols-[1fr_320px] gap-12">
          <div className="space-y-6">
            <TipRow numeral="i" title="Spotify playlists">
              Paste any Spotify playlist URL — we fetch the cover art,
              tracklist, and top artists via the official API.{" "}
              <span className="opacity-60">
                Apple Music + Deezer support coming after the beta.
              </span>
            </TipRow>
            <TipRow numeral="ii" title="Flat lists">
              One track per line, in <Code>Artist — Title</Code> format.
              We'll parse it and run it against your local library.
            </TipRow>
            <TipRow numeral="iii" title="Custom formats">
              The <Code>⚙ Parsing options</Code> popup lets you describe your
              list's format (e.g. <Code>Title - Artist (Year)</Code>) and we'll
              read it the way you wrote it.
            </TipRow>
          </div>
          <div>
            <div className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)] mb-3">
              Recent crates
            </div>
            <div className="space-y-2">
              <RecentCrateRow name="bar mitzvah bangers 😅" tracks={209} when="2d ago" />
              <RecentCrateRow name="Cole's 30th Hiphop" tracks={257} when="3d ago" />
              <RecentCrateRow name="Yacht Rock Classics" tracks={68} when="5d ago" />
            </div>
          </div>
        </div>

        {/* Inspiration CTA — the board itself lives in its own top-level
            destination now. Keep a discoverable hand-off here so the empty
            state still answers "what playlist should I start with?". */}
        <div className="pt-2 border-t border-[var(--color-border)]">
          <button
            onClick={onGoToInspiration}
            className="group w-full mt-6 flex items-center gap-4 px-5 py-4 rounded-md
                       border border-[var(--color-border)] bg-[var(--color-surface)]
                       hover:bg-[var(--color-surface-hi)] hover:border-[var(--color-accent-quiet)]
                       transition-colors text-left"
          >
            <div className="w-10 h-10 rounded-md flex items-center justify-center
                            bg-[var(--color-surface-hi)] text-[var(--color-accent)]
                            shrink-0">
              <Lightbulb size={18} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)] mb-1">
                Need ideas?
              </div>
              <div className="text-[14px] text-[var(--color-text)]">
                Browse the Inspiration board
              </div>
              <div className="text-[12px] text-[var(--color-text-quiet)] mt-0.5">
                Curated playlist starting points by mood, era, and event type.
              </div>
            </div>
            <ArrowRight
              size={16}
              className="text-[var(--color-text-dim)] group-hover:text-[var(--color-accent)]
                         transition-colors shrink-0"
            />
          </button>
        </div>
      </div>
    </div>
  );
}

function TipRow({
  numeral,
  title,
  children,
}: {
  numeral: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-4">
      <div
        className="text-[var(--color-text-dim)] italic min-w-[24px]"
        style={{ fontFamily: "var(--font-serif)", fontSize: 18 }}
      >
        {numeral}
      </div>
      <div className="flex-1">
        <div
          className="text-[var(--color-text)] mb-1"
          style={{ fontFamily: "var(--font-serif)", fontSize: 17 }}
        >
          {title}
        </div>
        <p className="text-[13px] text-[var(--color-text-quiet)] leading-relaxed">
          {children}
        </p>
      </div>
    </div>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="px-1.5 py-0.5 rounded text-[var(--color-accent)] bg-[var(--color-surface)]"
      style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}
    >
      {children}
    </span>
  );
}

function RecentCrateRow({
  name,
  tracks,
  when,
}: {
  name: string;
  tracks: number;
  when: string;
}) {
  return (
    <button className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-md
                       border border-[var(--color-border-quiet)] bg-[var(--color-surface)]
                       hover:bg-[var(--color-surface-hi)] transition-colors text-left">
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-[9px] tracking-[0.2em] uppercase font-semibold
                         px-1.5 py-0.5 rounded text-[var(--color-accent)]
                         border border-[var(--color-accent-quiet)]/40">
          Spotify
        </span>
        <span className="text-[13px] text-[var(--color-text)] truncate">{name}</span>
      </div>
      <div className="text-[10px] text-[var(--color-text-dim)] tabular shrink-0">
        {tracks.toLocaleString()} · {when}
      </div>
    </button>
  );
}

// ─── body (two-pane: info left, tracklist right) ────────────────────────────

function ScrapeBody({ playlist }: { playlist: ScrapedPlaylist }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="grid grid-cols-[400px_1fr] gap-0 min-h-full">
        <ScrapeInfo playlist={playlist} />
        <ScrapeTracklist playlist={playlist} />
      </div>
    </div>
  );
}

// ─── left aside — the "editorial left" ──────────────────────────────────────

function ScrapeInfo({ playlist }: { playlist: ScrapedPlaylist }) {
  const initials = useMemo(
    () =>
      playlist.name
        .trim()
        .split(/\s+/)
        .map((w) => w[0])
        .join("")
        .slice(0, 3)
        .toUpperCase(),
    [playlist.name],
  );

  return (
    <aside className="border-r border-[var(--color-border)] p-6 space-y-5
                      bg-[var(--color-surface)]/30">
      {/* Cover + title block */}
      <div className="flex gap-4">
        <div
          className="w-[88px] h-[88px] rounded-md flex items-center justify-center
                     bg-[var(--color-surface-low)] border border-[var(--color-border)]
                     shrink-0"
        >
          {playlist.image_url ? (
            <img
              src={playlist.image_url}
              alt={playlist.name}
              className="w-full h-full rounded-md object-cover"
            />
          ) : (
            <span
              className="text-[var(--color-accent)]"
              style={{ fontFamily: "var(--font-display)", fontSize: 26 }}
            >
              {initials}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[9px] tracking-[0.28em] uppercase text-[var(--color-text-dim)] mb-1">
            Step 1 · Scrape
          </div>
          <h2
            className="text-[var(--color-text)] leading-tight truncate"
            style={{ fontFamily: "var(--font-serif)", fontSize: 22 }}
          >
            {playlist.name}
          </h2>
          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
            <SourcePill source={playlist.source} />
            {playlist.owner && (
              <span
                className="text-[var(--color-text-dim)]"
                style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}
              >
                by {playlist.owner}
              </span>
            )}
            {playlist.year_min && playlist.year_max && (
              <span
                className="text-[var(--color-text-dim)]"
                style={{ fontFamily: "var(--font-mono)", fontSize: 10.5 }}
              >
                {playlist.year_min}–{playlist.year_max}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Description */}
      {playlist.description && (
        <p className="text-[12.5px] text-[var(--color-text-quiet)] leading-relaxed">
          {playlist.description}
        </p>
      )}

      {/* Stats grid — tracks · runtime · artists · followers */}
      <div className="grid grid-cols-2 gap-3">
        <StatTile value={playlist.track_count.toLocaleString()} label="tracks" />
        <StatTile value={formatMs(playlist.duration_ms)} label="total runtime" />
        <StatTile value={playlist.top_artists.length.toString()} label="artists" />
        {playlist.followers && (
          <StatTile
            value={formatFollowers(playlist.followers)}
            label="followers"
          />
        )}
      </div>

      {/* Top artists — pills */}
      {playlist.top_artists.length > 0 && (
        <Section
          label={`Top artists${
            playlist.top_artists.length > 5
              ? ` (${playlist.top_artists.length})`
              : ""
          }`}
        >
          <div className="flex flex-wrap gap-1.5">
            {playlist.top_artists.slice(0, 6).map((a) => (
              <Pill key={a.name}>
                {a.name}
                {a.count > 1 && (
                  <span className="ml-1 text-[var(--color-text-dim)]">
                    ×{a.count}
                  </span>
                )}
              </Pill>
            ))}
            {playlist.top_artists.length > 6 && (
              <Pill faded>+ {playlist.top_artists.length - 6} more</Pill>
            )}
          </div>
        </Section>
      )}

      {/* Decades — horizontal bar chart */}
      {playlist.decades.length > 0 && <DecadeChart decades={playlist.decades} />}

      {/* Top genres — pills */}
      {playlist.top_genres.length > 0 && (
        <Section
          label={`Top genres${
            playlist.top_genres.length > 6
              ? ` (${playlist.top_genres.length})`
              : ""
          }`}
        >
          <div className="flex flex-wrap gap-1.5">
            {playlist.top_genres.slice(0, 6).map((g) => (
              <Pill key={g.name} variant="genre">
                {g.name}
                {g.count > 1 && (
                  <span className="ml-1 text-[var(--color-text-dim)]">
                    ×{g.count}
                  </span>
                )}
              </Pill>
            ))}
            {playlist.top_genres.length > 6 && (
              <Pill faded>+ {playlist.top_genres.length - 6} more</Pill>
            )}
          </div>
        </Section>
      )}

      {/* Status footer */}
      <div className="space-y-1.5 pt-3 border-t border-[var(--color-border)]">
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md
                         text-[10px] tracking-[0.15em] uppercase font-semibold"
              style={{
                background: "rgba(95, 209, 144, 0.12)",
                color: "var(--color-success)",
              }}>
          <span>●</span> Parsed · ready to match
        </span>
        <p className="text-[10.5px] text-[var(--color-text-dim)]">
          Click <span className="text-[var(--color-accent)]">+ Match ↗</span>{" "}
          above to begin matching against your library.
        </p>
      </div>

      {/* Meta footer */}
      <div className="flex items-center gap-3 text-[10px] tracking-[0.12em] uppercase
                      text-[var(--color-text-dim)]">
        <span>Pulled · just now</span>
        <span>Source · spotify.com</span>
      </div>
    </aside>
  );
}

function SourcePill({ source }: { source: ScrapedPlaylist["source"] }) {
  const isSpot = source === "spotify";
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md
                 text-[10px] tracking-[0.15em] uppercase font-semibold"
      style={{
        background: isSpot
          ? "rgba(95, 196, 220, 0.14)"
          : "rgba(232, 160, 92, 0.14)",
        color: isSpot ? "#5fc4dc" : "#e8a05c",
      }}
    >
      <span>●</span>{" "}
      {isSpot ? "Spotify" : source === "list" ? "Pasted list" : source}
    </span>
  );
}

function StatTile({ value, label }: { value: string; label: string }) {
  return (
    <div className="rounded-md px-3 py-2.5 bg-[var(--color-surface-low)]
                    border border-[var(--color-border-quiet)]">
      <div
        className="text-[var(--color-text)] tabular leading-none"
        style={{ fontFamily: "var(--font-display)", fontSize: 22 }}
      >
        {value}
      </div>
      <div className="text-[10px] tracking-[0.18em] uppercase text-[var(--color-text-dim)] mt-1">
        {label}
      </div>
    </div>
  );
}

function Section({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)] font-semibold">
        {label}
      </div>
      {children}
    </div>
  );
}

function Pill({
  children,
  variant = "default",
  faded = false,
}: {
  children: React.ReactNode;
  variant?: "default" | "genre";
  faded?: boolean;
}) {
  const isGenre = variant === "genre";
  return (
    <span
      className="inline-flex items-center px-2 py-1 rounded-md text-[11px] tracking-wide"
      style={{
        background: isGenre
          ? "rgba(153, 136, 227, 0.14)"
          : "rgba(232, 160, 92, 0.10)",
        color: isGenre ? "#a99ce6" : "#f0c060",
        border: `1px solid ${
          isGenre ? "rgba(153, 136, 227, 0.18)" : "rgba(232, 160, 92, 0.16)"
        }`,
        opacity: faded ? 0.6 : 1,
      }}
    >
      {children}
    </span>
  );
}

function DecadeChart({
  decades,
}: {
  decades: ScrapedPlaylist["decades"];
}) {
  const maxCount = Math.max(...decades.map((d) => d.count));
  const m = useMotion();
  return (
    <Section label="By decade">
      <div className="space-y-1.5">
        {decades.map((d) => {
          const pct = Math.max(8, Math.round((d.count / maxCount) * 100));
          return (
            <div key={d.decade} className="flex items-center gap-2">
              <span className="text-[10.5px] tabular text-[var(--color-text-dim)] w-[36px] shrink-0">
                {d.decade}s
              </span>
              <div className="flex-1 h-2 bg-[var(--color-surface-low)] rounded-sm overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${pct}%` }}
                  transition={{
                    ...m.spring.gentle,
                    delay: 0.06 * decades.indexOf(d),
                  }}
                  className="h-full rounded-sm"
                  style={{ background: "var(--color-accent)" }}
                />
              </div>
              <span className="text-[10.5px] tabular text-[var(--color-text-quiet)] w-[24px] text-right">
                {d.count}
              </span>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

// ─── right pane — tracklist ─────────────────────────────────────────────────

function ScrapeTracklist({ playlist }: { playlist: ScrapedPlaylist }) {
  const m = useMotion();
  return (
    <div className="px-4 py-4">
      <div className="grid grid-cols-[36px_1fr_70px] gap-3 px-3 py-2
                      text-[10px] tracking-[0.22em] uppercase text-[var(--color-text-dim)]
                      font-semibold border-b border-[var(--color-border)]">
        <div>#</div>
        <div>Track</div>
        <div className="text-right">Length</div>
      </div>
      <div>
        {playlist.tracks.map((t, i) => (
          <motion.div
            key={`${t.artist}-${t.title}-${i}`}
            initial={{ opacity: 0, x: -4 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ ...m.tween("base"), delay: 0.02 * Math.min(i, 12) }}
            className="grid grid-cols-[36px_1fr_70px] gap-3 px-3 py-2.5 items-center
                       border-b border-[var(--color-border-quiet)]
                       hover:bg-[var(--color-surface)] rounded-md transition-colors"
          >
            <div className="text-[11px] tabular text-[var(--color-text-dim)]">
              {String(i + 1).padStart(2, "0")}
            </div>
            <div className="min-w-0">
              <div className="text-[14px] text-[var(--color-text)] truncate">
                {t.title}
              </div>
              <div className="text-[12px] text-[var(--color-text-quiet)] truncate">
                {t.artist}
              </div>
            </div>
            <div className="text-right tabular text-[12px] text-[var(--color-text-dim)]">
              {formatTrackDuration(t.duration_ms)}
            </div>
          </motion.div>
        ))}
      </div>
    </div>
  );
}

// ─── sticky workflow footer ─────────────────────────────────────────────────

function ScrapeFooter({ trackCount, onMatch }: { trackCount: number; onMatch: () => void }) {
  return (
    <div className="flex items-center justify-between px-6 py-3
                    border-t border-[var(--color-border)] bg-[var(--color-surface)]">
      <button className="text-[10px] tracking-[0.22em] uppercase
                         text-[var(--color-text-dim)] hover:text-[var(--color-text-quiet)]
                         transition-colors px-3 py-1.5 rounded-md
                         border border-[var(--color-border)]">
        × Clear history
      </button>
      <div className="text-[11px] tracking-[0.18em] uppercase text-[var(--color-text-quiet)] tabular">
        {trackCount.toLocaleString()} tracks ready to match
      </div>
      <motion.button
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.97 }}
        onClick={onMatch}
        className="flex items-center gap-2 px-4 py-2 rounded-md
                   bg-[var(--color-accent)] text-[var(--color-bg)]
                   text-[11px] tracking-[0.22em] uppercase font-semibold
                   hover:brightness-110 transition-colors"
      >
        <span>+ Match</span>
        <ArrowRight size={13} />
      </motion.button>
    </div>
  );
}

/**
 * Live Spotify-search header for the Inspiration view.
 *
 * Debounces input by 350ms, calls `searchPlaylists` against the Spotify
 * client_credentials token, and emits results (or `[]` on empty query)
 * via `onResults`. Loading state surfaced via `onLoadingChange` so the
 * outer view can hide the curated grid while a query is in flight.
 *
 * Spotify creds come from app settings (same source as scrape +
 * autofill). If creds aren't configured, the input is disabled with a
 * tooltip pointing the user to Settings.
 */
import { useEffect, useRef, useState } from "react";
import { Search, X, Loader2 } from "lucide-react";
import { loadSettings } from "../../lib/settings";
import {
  searchAllSources,
  type MultiSearchResults,
} from "../../lib/inspiration-multi-search";

type Props = {
  onResults: (results: MultiSearchResults) => void;
  onLoadingChange?: (loading: boolean) => void;
};

const DEBOUNCE_MS = 350;
const MIN_QUERY_LENGTH = 2;

export function InspirationSearch({ onResults, onLoadingChange }: Props) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [credsReady, setCredsReady] = useState(true);
  const reqIdRef = useRef(0);

  useEffect(() => {
    loadSettings().then((s) => {
      setCredsReady(!!s.spotify?.clientId && !!s.spotify?.clientSecret);
    });
  }, []);

  // Push the loading flag up so the parent can swap surfaces.
  useEffect(() => {
    onLoadingChange?.(loading);
  }, [loading, onLoadingChange]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < MIN_QUERY_LENGTH) {
      // Empty query → tell the parent to restore the tabbed surface.
      onResults({
        query: "",
        spotify: [],
        mixcloud: [],
        curated: [],
        trending: [],
      });
      setLoading(false);
      return;
    }
    setLoading(true);
    const id = ++reqIdRef.current;
    const handle = setTimeout(async () => {
      try {
        const results = await searchAllSources(q);
        // Stale-result guard: drop responses for queries the user has
        // already moved past.
        if (id !== reqIdRef.current) return;
        onResults(results);
      } finally {
        if (id === reqIdRef.current) setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  return (
    <div className="relative">
      <Search
        size={14}
        className="absolute left-3 top-1/2 -translate-y-1/2
                   text-[var(--color-accent)] pointer-events-none"
        aria-hidden
      />
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        disabled={!credsReady}
        placeholder={
          credsReady
            ? "Search Spotify for any vibe — “summer wedding 80s”, “house anthems”…"
            : "Add Spotify keys in Settings to enable live search"
        }
        title={
          credsReady ? undefined : "Spotify credentials missing — open Settings"
        }
        className="w-full pl-9 pr-9 py-2.5 rounded-md
                   bg-[var(--color-surface)]
                   border border-[var(--color-border)]
                   text-[14px] text-[var(--color-text)]
                   placeholder:text-[var(--color-text-dim)]
                   focus:outline-none focus:border-[var(--color-accent)]
                   focus:bg-[var(--color-surface-hi)]
                   disabled:opacity-60 disabled:cursor-not-allowed
                   transition-colors"
      />
      {loading ? (
        <Loader2
          size={14}
          className="absolute right-3 top-1/2 -translate-y-1/2
                     animate-spin text-[var(--color-accent)]"
          aria-hidden
        />
      ) : query ? (
        <button
          onClick={() => setQuery("")}
          aria-label="Clear search"
          className="absolute right-2 top-1/2 -translate-y-1/2
                     w-6 h-6 rounded-full flex items-center justify-center
                     text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                     hover:bg-[var(--color-surface-hi)] transition-colors"
        >
          <X size={12} />
        </button>
      ) : null}
    </div>
  );
}

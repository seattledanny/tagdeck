/**
 * A3 · Post-set rating walkthrough.
 *
 * Card-deck modal: pick a gig → flip through every play one at a time
 * → tap 1–5 (or hit the corresponding number key) to record a gut
 * reaction. Keyboard-first because the DJ is usually one-handing this
 * with a coffee at 3 AM.
 *
 * Replaces the spec's "real-time rating prompt" — Serato can't push
 * us a `now_playing` signal, so we ask after the set instead.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, SkipForward, Star, X } from "lucide-react";
import { Modal } from "../../components/Modal";
import { useMotion } from "../../hooks/useMotion";
import {
  listGigDates,
  listPlaysForGig,
  playStorageKey,
  rateTrack,
  type PlaySummary,
} from "../../lib/ratings";

type Props = {
  open: boolean;
  onClose: () => void;
  /** When set, jump straight into walkthrough mode for this gig.
   *  When omitted, the modal opens on the gig picker first. */
  initialGigDate?: string;
};

type Phase = "picking" | "walking" | "done";

export function RatingWalkthroughModal({ open, onClose, initialGigDate }: Props) {
  const [phase, setPhase] = useState<Phase>(
    initialGigDate ? "walking" : "picking",
  );
  const [activeGig, setActiveGig] = useState<string | null>(
    initialGigDate ?? null,
  );
  const [gigs, setGigs] = useState<GigSummary[] | null>(null);
  const [plays, setPlays] = useState<PlaySummary[] | null>(null);
  const [cursor, setCursor] = useState(0);
  const [ratedCount, setRatedCount] = useState(0);
  /** Stops a stale keydown from double-firing through the network
   *  round-trip. We re-allow input the moment the next play renders. */
  const [busy, setBusy] = useState(false);
  /** Last rating-save error, surfaced inline (cleared on next attempt). */
  const [error, setError] = useState<string | null>(null);

  // ── Reset on (re)open ────────────────────────────────────────────────
  useEffect(() => {
    if (!open) return;
    setPhase(initialGigDate ? "walking" : "picking");
    setActiveGig(initialGigDate ?? null);
    setPlays(null);
    setGigs(null);
    setCursor(0);
    setRatedCount(0);
    setBusy(false);
    setError(null);
  }, [open, initialGigDate]);

  // ── Load gigs for the picker ────────────────────────────────────────
  useEffect(() => {
    if (!open || phase !== "picking" || gigs !== null) return;
    let cancelled = false;
    (async () => {
      const dates = await listGigDates();
      // Bulk-load plays per date in parallel so we can show play counts
      // in the picker without hitting "loading…" placeholders. 9k plays
      // / ~340 gigs is small enough to fan out — most gigs are <50 rows.
      const counts = await Promise.all(
        dates.map(async (d) => {
          const ps = await listPlaysForGig(d);
          const remaining = ps.filter((p) => p.existing_rating === null).length;
          return { date: d, total: ps.length, remaining };
        }),
      );
      if (!cancelled) setGigs(counts);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, phase, gigs]);

  // ── Load plays once a gig is chosen ─────────────────────────────────
  useEffect(() => {
    if (!open || phase !== "walking" || !activeGig) return;
    let cancelled = false;
    (async () => {
      const ps = await listPlaysForGig(activeGig);
      if (cancelled) return;
      setPlays(ps);
      setCursor(0);
      setRatedCount(ps.filter((p) => p.existing_rating !== null).length);
      // Empty gig (shouldn't normally happen, but guard anyway).
      if (ps.length === 0) setPhase("done");
    })();
    return () => {
      cancelled = true;
    };
  }, [open, phase, activeGig]);

  const currentPlay = plays && cursor < plays.length ? plays[cursor] : null;

  // ── Rate the current play, then advance ─────────────────────────────
  const recordRating = useCallback(
    async (rating: 1 | 2 | 3 | 4 | 5) => {
      if (!currentPlay || !plays || busy) return;
      setBusy(true);
      setError(null);
      const wasUnrated = currentPlay.existing_rating === null;
      const path = playStorageKey(currentPlay);
      const context = activeGig ? `gig:${activeGig}` : undefined;
      try {
        await rateTrack(path, rating, { context, source: "walkthrough" });
      } catch (err) {
        // Surface inline and keep the cursor put — don't block the rest of
        // the walkthrough. (Realistically only a SQLite write error fires.)
        setError(`Couldn't save rating: ${(err as Error).message}`);
        setBusy(false);
        return;
      }
      // Optimistic in-memory update — refetching the full gig would
      // wipe the cursor.
      const next = plays.slice();
      next[cursor] = { ...currentPlay, existing_rating: rating };
      setPlays(next);
      if (wasUnrated) setRatedCount((c) => c + 1);
      advance();
    },
    // `advance` is stable below — including it would cycle deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentPlay, plays, cursor, busy, activeGig],
  );

  const advance = useCallback(() => {
    setBusy(false);
    if (!plays) return;
    if (cursor + 1 >= plays.length) {
      setPhase("done");
      return;
    }
    setCursor((c) => c + 1);
  }, [plays, cursor]);

  const goBack = useCallback(() => {
    if (cursor === 0) return;
    setBusy(false);
    setCursor((c) => c - 1);
  }, [cursor]);

  // ── Keyboard handling ───────────────────────────────────────────────
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      // Escape is handled by the <Modal> shell (focus-trap + close).
      if (phase !== "walking" || !currentPlay) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case "1":
        case "2":
        case "3":
        case "4":
        case "5":
          e.preventDefault();
          void recordRating(Number(e.key) as 1 | 2 | 3 | 4 | 5);
          break;
        case "ArrowRight":
          e.preventDefault();
          advance();
          break;
        case "ArrowLeft":
          e.preventDefault();
          goBack();
          break;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, phase, currentPlay, recordRating, advance, goBack]);

  const progressPct = useMemo(() => {
    if (!plays || plays.length === 0) return 0;
    return Math.min(100, Math.round((ratedCount / plays.length) * 100));
  }, [plays, ratedCount]);

  const m = useMotion();

  return (
    <Modal
      open={open}
      onClose={onClose}
      label="Rate recent plays"
      overlayClassName="items-start pt-20"
      className="w-[720px] max-w-[92vw]"
    >
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-3">
                <Star
                  size={14}
                  className="text-[var(--color-accent)]"
                  fill="currentColor"
                />
                <h2
                  className="text-[20px] text-[var(--color-text)]"
                  style={{ fontFamily: "var(--font-serif)" }}
                >
                  Rate your set
                </h2>
                {phase === "walking" && plays && (
                  <span className="text-[11px] text-[var(--color-text-dim)]">
                    · {ratedCount}/{plays.length} rated
                  </span>
                )}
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

            {/* Progress bar (only meaningful mid-walkthrough) */}
            {phase === "walking" && plays && plays.length > 0 && (
              <div className="h-[3px] w-full bg-[var(--color-surface-low)]">
                <motion.div
                  className="h-full bg-[var(--color-accent)]"
                  initial={false}
                  animate={{ width: `${progressPct}%` }}
                  transition={m.spring.gentle}
                />
              </div>
            )}

            {/* Body */}
            <div className="px-6 py-6 min-h-[360px]">
              {phase === "picking" && (
                <GigPicker
                  gigs={gigs}
                  onPick={(d) => {
                    setActiveGig(d);
                    setPhase("walking");
                  }}
                />
              )}
              {phase === "walking" && currentPlay && plays && (
                <WalkCard
                  play={currentPlay}
                  index={cursor}
                  total={plays.length}
                  gigDate={activeGig ?? ""}
                  busy={busy}
                  error={error}
                  onRate={recordRating}
                  onSkip={advance}
                  onBack={goBack}
                  canGoBack={cursor > 0}
                />
              )}
              {phase === "walking" && !currentPlay && (
                <LoadingState />
              )}
              {phase === "done" && (
                <DoneState
                  ratedCount={ratedCount}
                  total={plays?.length ?? 0}
                  gigDate={activeGig ?? ""}
                  onClose={onClose}
                />
              )}
            </div>

            {/* Footer — keyboard hints */}
            {phase === "walking" && (
              <div
                className="px-6 py-2.5 border-t border-[var(--color-border-quiet)]
                           flex items-center justify-between
                           bg-[var(--color-surface-low)]
                           text-[10.5px] text-[var(--color-text-dim)]"
              >
                <span>
                  <Key>1</Key>–<Key>5</Key> rate · <Key>→</Key> skip ·{" "}
                  <Key>←</Key> back · <Key>Esc</Key> close
                </span>
                {activeGig && (
                  <span className="text-[var(--color-text-quiet)]">
                    {activeGig}
                  </span>
                )}
              </div>
            )}
    </Modal>
  );
}

// ─── Gig picker ────────────────────────────────────────────────────────────

type GigSummary = { date: string; total: number; remaining: number };

function GigPicker({
  gigs,
  onPick,
}: {
  gigs: GigSummary[] | null;
  onPick: (gigDate: string) => void;
}) {
  if (gigs === null) return <LoadingState message="Loading gigs…" />;
  if (gigs.length === 0) {
    return (
      <div className="text-center py-10">
        <p className="text-[14px] text-[var(--color-text-quiet)]">
          No imported gigs yet.
        </p>
        <p className="text-[11px] text-[var(--color-text-dim)] mt-2">
          Import a Serato history CSV from Analytics first, then come back.
        </p>
      </div>
    );
  }
  return (
    <div>
      <h3
        className="text-[14px] text-[var(--color-text)] mb-1"
        style={{ fontFamily: "var(--font-serif)" }}
      >
        Pick a gig to walk through
      </h3>
      <p className="text-[11px] text-[var(--color-text-dim)] mb-4">
        Recently played gigs, newest first. The number on the right is plays
        still waiting on a rating.
      </p>
      <div className="max-h-[420px] overflow-y-auto -mx-2 px-2 space-y-1.5">
        {gigs.map((g) => {
          const done = g.remaining === 0;
          return (
            <button
              key={g.date}
              onClick={() => onPick(g.date)}
              className="w-full flex items-center justify-between
                         px-4 py-3 rounded-lg
                         bg-[var(--color-bg)]
                         border border-[var(--color-border)]
                         hover:border-[var(--color-accent)]
                         hover:bg-[var(--color-surface-hi)]
                         transition-colors text-left group"
            >
              <div>
                <div className="text-[14px] text-[var(--color-text)] font-medium">
                  {g.date}
                </div>
                <div className="text-[10.5px] text-[var(--color-text-dim)] mt-0.5">
                  {g.total} {g.total === 1 ? "track" : "tracks"} played
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span
                  className={
                    done
                      ? "text-[10.5px] tracking-[0.18em] uppercase text-[var(--color-text-dim)]"
                      : "text-[10.5px] tracking-[0.18em] uppercase text-[var(--color-accent)] font-semibold"
                  }
                >
                  {done ? "fully rated" : `${g.remaining} left`}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─── Walk card ─────────────────────────────────────────────────────────────

function WalkCard({
  play,
  index,
  total,
  gigDate,
  busy,
  error,
  onRate,
  onSkip,
  onBack,
  canGoBack,
}: {
  play: PlaySummary;
  index: number;
  total: number;
  gigDate: string;
  busy: boolean;
  error: string | null;
  onRate: (r: 1 | 2 | 3 | 4 | 5) => void;
  onSkip: () => void;
  onBack: () => void;
  canGoBack: boolean;
}) {
  const m = useMotion();
  return (
    <div className="flex flex-col items-center">
      {/* Position eyebrow */}
      <div className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)] mb-3">
        Track {index + 1} of {total} ·{" "}
        <span className="text-[var(--color-accent)]">{gigDate}</span>
      </div>

      {/* Animated card swap — the entire title/artist block fades in
          when we advance. */}
      <AnimatePresence mode="wait">
        <motion.div
          key={play.play_id}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={m.tween("quick")}
          className="text-center w-full"
        >
          <h3
            className="text-[28px] text-[var(--color-text)] leading-tight"
            style={{ fontFamily: "var(--font-serif)" }}
          >
            {play.title || <span className="opacity-50">Untitled</span>}
          </h3>
          <p className="text-[15px] text-[var(--color-text-quiet)] mt-2">
            {play.artist || <span className="opacity-50">Unknown artist</span>}
          </p>
          <div className="mt-3 flex items-center justify-center gap-3 text-[10.5px]">
            {play.bpm !== null && (
              <span className="text-[var(--color-text-dim)]">
                {play.bpm.toFixed(0)} BPM
              </span>
            )}
            {play.matched_path === null && (
              <span className="tracking-[0.18em] uppercase text-[var(--color-text-dim)]">
                · unmatched in library
              </span>
            )}
            {play.existing_rating !== null && (
              <span className="tracking-[0.18em] uppercase text-[var(--color-accent)] font-semibold">
                · previously rated {play.existing_rating}
              </span>
            )}
          </div>
        </motion.div>
      </AnimatePresence>

      {/* Rating buttons */}
      <div className="mt-8 flex items-center gap-2">
        {[1, 2, 3, 4, 5].map((n) => {
          const selected = play.existing_rating === n;
          return (
            <motion.button
              key={n}
              whileTap={{ scale: 0.94 }}
              whileHover={{ scale: 1.04 }}
              disabled={busy}
              onClick={() => onRate(n as 1 | 2 | 3 | 4 | 5)}
              className={
                "w-14 h-14 rounded-xl border text-[20px] font-semibold transition-colors " +
                (selected
                  ? "bg-[var(--color-accent)] text-[var(--color-bg)] border-[var(--color-accent)]"
                  : "bg-[var(--color-bg)] text-[var(--color-text)] border-[var(--color-border)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]")
              }
            >
              {n}
            </motion.button>
          );
        })}
      </div>

      {error && (
        <div className="mt-4 px-3 py-2 rounded-md text-[11px]
                        bg-[rgba(var(--color-error-rgb),0.1)]
                        border border-[rgba(var(--color-error-rgb),0.4)]
                        text-[var(--color-error)]">
          {error}
        </div>
      )}

      {/* Secondary actions */}
      <div className="mt-5 flex items-center gap-2">
        <button
          onClick={onBack}
          disabled={!canGoBack}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md
                     text-[11px] tracking-[0.16em] uppercase
                     text-[var(--color-text-dim)]
                     hover:text-[var(--color-text)]
                     hover:bg-[var(--color-surface-hi)]
                     disabled:opacity-30 disabled:hover:bg-transparent
                     transition-colors"
        >
          <ArrowLeft size={11} /> Back
        </button>
        <button
          onClick={onSkip}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md
                     text-[11px] tracking-[0.16em] uppercase
                     text-[var(--color-text-dim)]
                     hover:text-[var(--color-text)]
                     hover:bg-[var(--color-surface-hi)]
                     transition-colors"
        >
          Skip <SkipForward size={11} />
        </button>
      </div>
    </div>
  );
}

// ─── Done / loading / key chip ─────────────────────────────────────────────

function DoneState({
  ratedCount,
  total,
  gigDate,
  onClose,
}: {
  ratedCount: number;
  total: number;
  gigDate: string;
  onClose: () => void;
}) {
  const m = useMotion();
  return (
    <div className="flex flex-col items-center text-center py-10">
      <motion.div
        initial={{ scale: 0.7, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={m.spring.gentle}
        className="mb-5"
      >
        <Star
          size={42}
          className="text-[var(--color-accent)]"
          fill="currentColor"
        />
      </motion.div>
      <h3
        className="text-[22px] text-[var(--color-text)] mb-2"
        style={{ fontFamily: "var(--font-serif)" }}
      >
        You rated {ratedCount} of {total} tracks
      </h3>
      <p className="text-[12px] text-[var(--color-text-quiet)]">
        from {gigDate || "this gig"}. Saved to your library.
      </p>
      <button
        onClick={onClose}
        className="mt-7 px-5 py-2 rounded-md
                   bg-[var(--color-accent)] text-[var(--color-bg)]
                   text-[11px] tracking-[0.22em] uppercase font-semibold
                   hover:brightness-110 transition-colors"
      >
        Close
      </button>
    </div>
  );
}

function LoadingState({ message }: { message?: string }) {
  return (
    <div className="flex items-center justify-center py-16">
      <span className="text-[12px] text-[var(--color-text-dim)]">
        {message ?? "Loading…"}
      </span>
    </div>
  );
}

function Key({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      className="px-1.5 py-0.5 mx-0.5 rounded
                 bg-[var(--color-surface)] border border-[var(--color-border)]
                 text-[var(--color-text-quiet)]"
      style={{ fontFamily: "var(--font-mono)", fontSize: 10 }}
    >
      {children}
    </kbd>
  );
}

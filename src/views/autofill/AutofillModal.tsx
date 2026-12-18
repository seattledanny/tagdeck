/**
 * Autofill modal — looks the selected tracks up on Spotify and proposes
 * year / genre / album fills, gated by the user's field-mapping rules.
 * The DJ reviews + unchecks anything they don't want, then applies.
 */
import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Loader2, Sparkles, X, Check } from "lucide-react";
import { Modal } from "../../components/Modal";
import type { Track } from "../../lib/db";
import { loadSettings } from "../../lib/settings";
import {
  normalizeFieldMapping,
  fieldLabel,
  sourceLabel,
} from "../../lib/field-mapping";
import {
  applyProposals,
  lookupTracks,
  sourcesToQuery,
  type AutofillCreds,
  type LookupProgress,
  type Proposal,
} from "../../lib/autofill";

type Phase = "idle" | "looking" | "review" | "applying" | "done";

type Props = {
  open: boolean;
  onClose: () => void;
  tracks: Track[];
  onApplied?: (summary: string) => void;
};

export function AutofillModal({ open, onClose, tracks, onApplied }: Props) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [progress, setProgress] = useState<LookupProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setPhase("idle");
      setProposals([]);
      setProgress(null);
      setError(null);
      abortRef.current = null;
    }
  }, [open]);


  const runLookup = async () => {
    setError(null);
    setPhase("looking");
    try {
      const settings = await loadSettings();
      const mapping = normalizeFieldMapping(settings.fieldMapping);
      const creds: AutofillCreds = {
        spotify: settings.spotify,
        discogs: settings.discogs
          ? {
              key: settings.discogs.consumerKey,
              secret: settings.discogs.consumerSecret,
            }
          : undefined,
      };
      const available = sourcesToQuery(mapping, creds);
      if (available.length === 0) {
        throw new Error(
          "No usable sources. Enable a source in Settings → Field mapping " +
            "(Discogs needs a token; Spotify needs keys).",
        );
      }
      const controller = new AbortController();
      abortRef.current = controller;
      const props = await lookupTracks(
        tracks,
        creds,
        mapping,
        setProgress,
        controller.signal,
      );
      setProposals(props);
      setPhase("review");
    } catch (e) {
      setError((e as Error).message);
      setPhase("idle");
    } finally {
      abortRef.current = null;
    }
  };

  const cancelLookup = () => abortRef.current?.abort();

  const toggleField = (pIdx: number, fIdx: number) => {
    setProposals((prev) =>
      prev.map((p, i) =>
        i === pIdx
          ? {
              ...p,
              fields: p.fields.map((f, j) =>
                j === fIdx ? { ...f, accepted: !f.accepted } : f,
              ),
            }
          : p,
      ),
    );
  };

  const acceptedCount = proposals.reduce(
    (n, p) => n + p.fields.filter((f) => f.accepted).length,
    0,
  );
  const withChanges = proposals.filter((p) => p.fields.length > 0);

  const apply = async () => {
    setPhase("applying");
    try {
      const res = await applyProposals(proposals);
      const summary =
        res.errors.length === 0
          ? `Autofilled ${res.fieldsWritten} field${res.fieldsWritten === 1 ? "" : "s"} across ${res.tracksChanged} track${res.tracksChanged === 1 ? "" : "s"}.`
          : `Autofilled ${res.fieldsWritten}, ${res.errors.length} error(s).`;
      onApplied?.(summary);
      setPhase("done");
      setTimeout(onClose, 600);
    } catch (e) {
      setError((e as Error).message);
      setPhase("review");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={phase === "looking" || phase === "applying"}
      label="Autofill metadata"
      className="w-[760px] max-w-[94vw] max-h-[82vh] flex flex-col"
    >
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-2">
                <Sparkles size={16} className="text-[var(--color-accent)]" />
                <div>
                  <h2 className="text-[20px] text-[var(--color-text)]"
                      style={{ fontFamily: "var(--font-serif)" }}>
                    Autofill metadata
                  </h2>
                  <p className="text-[11px] text-[var(--color-text-quiet)] mt-0.5">
                    {tracks.length.toLocaleString()} track
                    {tracks.length === 1 ? "" : "s"} · source: Spotify
                  </p>
                </div>
              </div>
              <button
                onClick={onClose}
                disabled={phase === "looking" || phase === "applying"}
                aria-label="Close"
                className="w-7 h-7 rounded-full flex items-center justify-center
                           text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                           hover:bg-[var(--color-surface-hi)] transition-colors
                           disabled:opacity-50"
              >
                <X size={14} />
              </button>
            </div>

            <div className="px-6 py-5 overflow-y-auto flex-1">
              {error && (
                <div className="mb-3 px-3 py-2 rounded-md bg-[rgba(var(--color-error-rgb),0.1)]
                                border border-[rgba(var(--color-error-rgb),0.4)] text-[11px] text-[var(--color-error)]">
                  {error}
                </div>
              )}

              {phase === "idle" && (
                <div className="text-center py-10">
                  <p className="text-[13px] text-[var(--color-text-quiet)] max-w-[460px] mx-auto">
                    Looks each track up on your enabled sources (Spotify,
                    Discogs, MusicBrainz) and proposes year + genre (and
                    album) for the blanks. You review every change before
                    anything is written. Sources, priority, and rules live in{" "}
                    <strong>Settings → Field mapping</strong>.
                  </p>
                  {tracks.length > 100 && (
                    <p className="mt-4 mx-auto max-w-[440px] text-[11.5px]
                                  px-3 py-2 rounded-md
                                  bg-[rgba(var(--color-warning-rgb),0.1)]
                                  border border-[rgba(var(--color-warning-rgb),0.4)]
                                  text-[var(--color-warning)]">
                      Heads up — {tracks.length.toLocaleString()} tracks. Sources
                      throttle to ~1/sec, so this can take several minutes. You
                      can Cancel anytime and keep whatever matched.
                    </p>
                  )}
                </div>
              )}

              {phase === "looking" && (
                <div className="text-center py-10">
                  <Loader2 size={22} className="animate-spin text-[var(--color-accent)] mx-auto mb-3" />
                  <p className="text-[12px] text-[var(--color-text-quiet)]">
                    {progress
                      ? `${progress.done} of ${progress.total} — ${progress.current ?? ""}`
                      : "Looking up…"}
                  </p>
                </div>
              )}

              {(phase === "review" || phase === "applying" || phase === "done") && (
                <ProposalList
                  proposals={proposals}
                  withChanges={withChanges}
                  onToggle={toggleField}
                />
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-3 border-t border-[var(--color-border-quiet)]
                            flex items-center justify-between
                            bg-[var(--color-surface-low)]">
              <span className="text-[10.5px] text-[var(--color-text-dim)]">
                {phase === "review"
                  ? `${acceptedCount} change${acceptedCount === 1 ? "" : "s"} selected · revertable from History`
                  : "Writes queue to pending edits — Sync flushes to ID3."}
              </span>
              {phase === "looking" ? (
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  onClick={cancelLookup}
                  className="flex items-center gap-2 px-4 py-2 rounded-md
                             border border-[var(--color-border)]
                             text-[var(--color-text-quiet)]
                             text-[11px] tracking-[0.22em] uppercase font-semibold
                             hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                             transition-colors"
                >
                  Cancel — keep matches so far
                </motion.button>
              ) : phase === "review" ? (
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  onClick={apply}
                  disabled={acceptedCount === 0}
                  className="flex items-center gap-2 px-4 py-2 rounded-md
                             bg-[var(--color-accent)] text-[var(--color-bg)]
                             text-[11px] tracking-[0.22em] uppercase font-semibold
                             hover:brightness-110 transition-colors disabled:opacity-50"
                >
                  Apply {acceptedCount > 0 ? acceptedCount : ""}
                </motion.button>
              ) : (
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  onClick={runLookup}
                  disabled={phase === "applying" || tracks.length === 0}
                  className="flex items-center gap-2 px-4 py-2 rounded-md
                             bg-[var(--color-accent)] text-[var(--color-bg)]
                             text-[11px] tracking-[0.22em] uppercase font-semibold
                             hover:brightness-110 transition-colors disabled:opacity-50"
                >
                  {phase === "applying" ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Sparkles size={12} />
                  )}
                  Look up
                </motion.button>
              )}
            </div>
    </Modal>
  );
}

function ProposalList({
  proposals,
  withChanges,
  onToggle,
}: {
  proposals: Proposal[];
  withChanges: Proposal[];
  onToggle: (pIdx: number, fIdx: number) => void;
}) {
  if (withChanges.length === 0) {
    return (
      <p className="text-center py-10 text-[12px] text-[var(--color-text-dim)] italic">
        Nothing to fill — every selected track already has the fields your
        rules allow, or no Spotify match was found.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {proposals.map((p, pIdx) => {
        if (p.fields.length === 0) return null;
        return (
          <div
            key={p.path}
            className="rounded-md border border-[var(--color-border-quiet)]
                       bg-[var(--color-surface-low)] px-3 py-2.5"
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[12.5px] text-[var(--color-text)] truncate">
                {p.artist} — {p.title}
              </span>
              {p.matchedAs && (
                <span className="text-[10px] text-[var(--color-text-dim)] truncate max-w-[45%]">
                  ↳ {p.matchedAs}
                </span>
              )}
            </div>
            {p.note && (
              <div className="mt-1 text-[10px] text-[var(--color-error)]">
                partial — {p.note}
              </div>
            )}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {p.fields.map((f, fIdx) => (
                <button
                  key={f.field}
                  onClick={() => onToggle(pIdx, fIdx)}
                  className="flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px]
                             transition-colors"
                  style={{
                    borderColor: f.accepted
                      ? "var(--color-accent)"
                      : "var(--color-border)",
                    color: f.accepted
                      ? "var(--color-accent)"
                      : "var(--color-text-dim)",
                    background: f.accepted
                      ? "color-mix(in srgb, var(--color-accent) 10%, transparent)"
                      : "transparent",
                  }}
                >
                  <span className="w-3 h-3 flex items-center justify-center">
                    {f.accepted && <Check size={11} />}
                  </span>
                  <span className="uppercase tracking-wide text-[9.5px] font-semibold">
                    {fieldLabel(f.field)}
                  </span>
                  <span className="text-[var(--color-text-dim)]">
                    {f.current ? `${f.current} →` : ""}
                  </span>
                  <span className="font-medium">{f.proposed}</span>
                  <span className="text-[8.5px] text-[var(--color-text-dim)] lowercase">
                    · {sourceLabel(f.source)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

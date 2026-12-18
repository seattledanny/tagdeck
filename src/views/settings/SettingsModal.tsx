/**
 * Settings modal — Spotify credentials, theme summary, parsing prefs.
 * Reachable via the gear icon or the Cmd+K palette ("Settings · …"
 * entries). Modeled as an overlay rather than a route since most users
 * dip in/out rather than living here.
 */
import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { Modal } from "../../components/Modal";
import { ChevronDown, ChevronUp, Eye, EyeOff, Save, X } from "lucide-react";
import { loadSettings, saveSettings, type Settings } from "../../lib/settings";
import {
  ALL_SOURCES,
  FILLABLE_FIELDS,
  fieldLabel,
  modeHint,
  modeLabel,
  normalizeFieldMapping,
  sourceLabel,
  type AutofillSource,
  type FillableField,
  type FillMode,
} from "../../lib/field-mapping";

type Props = {
  open: boolean;
  onClose: () => void;
};

type SettingsTab = "connections" | "autofill" | "parsing" | "appearance";
const TABS: { id: SettingsTab; label: string }[] = [
  { id: "connections", label: "Connections" },
  { id: "autofill", label: "Autofill" },
  { id: "parsing", label: "Parsing" },
  { id: "appearance", label: "Appearance" },
];

export function SettingsModal({ open, onClose }: Props) {
  const [draft, setDraft] = useState<Settings | null>(null);
  const [revealSecret, setRevealSecret] = useState(false);
  const [revealDiscogs, setRevealDiscogs] = useState(false);
  const [tab, setTab] = useState<SettingsTab>("connections");
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    loadSettings().then((s) => {
      setDraft(s);
      setRevealSecret(false);
      setRevealDiscogs(false);
      setTab("connections");
      setSavedAt(null);
    });
  }, [open]);

  const save = async () => {
    if (!draft) return;
    await saveSettings(draft);
    setSavedAt(Date.now());
    setTimeout(() => setSavedAt(null), 1800);
  };

  return (
    <Modal
      open={open && !!draft}
      onClose={onClose}
      label="Settings"
      overlayClassName="items-start pt-24"
      className="w-[640px] max-w-[92vw]"
    >
      {draft && (
        <>
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <h2 className="text-[20px] text-[var(--color-text)]"
                  style={{ fontFamily: "var(--font-serif)" }}>
                Settings
              </h2>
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

            {/* Tab strip */}
            <div className="flex border-b border-[var(--color-border-quiet)] px-3">
              {TABS.map((t) => {
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setTab(t.id)}
                    className={`px-4 py-2.5 text-[10.5px] tracking-[0.18em] uppercase font-semibold
                                transition-colors border-b-2 ${
                                  active
                                    ? "text-[var(--color-accent)] border-[var(--color-accent)]"
                                    : "text-[var(--color-text-dim)] border-transparent hover:text-[var(--color-text-quiet)]"
                                }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            {/* Body */}
            <div className="px-6 py-5 space-y-6 max-h-[58vh] overflow-y-auto">
              {tab === "connections" && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    save();
                  }}
                >
                  <Section
                    label="Spotify"
                    hint="Bring your own keys from developer.spotify.com (Client Credentials). The keys never leave your machine."
                  >
                    <Field
                      label="Client ID"
                      value={draft.spotify?.clientId ?? ""}
                      onChange={(v) =>
                        setDraft({
                          ...draft,
                          spotify: {
                            clientId: v,
                            clientSecret: draft.spotify?.clientSecret ?? "",
                          },
                        })
                      }
                      placeholder="32-char hex from your Spotify app"
                    />
                    <Field
                      label="Client secret"
                      value={draft.spotify?.clientSecret ?? ""}
                      onChange={(v) =>
                        setDraft({
                          ...draft,
                          spotify: {
                            clientId: draft.spotify?.clientId ?? "",
                            clientSecret: v,
                          },
                        })
                      }
                      type={revealSecret ? "text" : "password"}
                      placeholder="32-char hex"
                      rightSlot={
                        <RevealBtn on={revealSecret} onClick={() => setRevealSecret((v) => !v)} />
                      }
                    />
                    <p className="text-[10.5px] text-[var(--color-text-dim)] mt-1">
                      Tip — leaving these blank uses the bundled dev credentials.
                      For production / shared installs, point them at your own app.
                    </p>
                  </Section>

                  <Section
                    label="Discogs"
                    hint="An OAuth app's consumer key + secret (from discogs.com/settings/developers). Used by Autofill for genre/year. Bundled creds ship by default."
                  >
                    <Field
                      label="Consumer key"
                      value={draft.discogs?.consumerKey ?? ""}
                      onChange={(v) =>
                        setDraft({
                          ...draft,
                          discogs: {
                            consumerKey: v,
                            consumerSecret: draft.discogs?.consumerSecret ?? "",
                          },
                        })
                      }
                      type={revealDiscogs ? "text" : "password"}
                      placeholder="consumer key"
                      rightSlot={
                        <RevealBtn on={revealDiscogs} onClick={() => setRevealDiscogs((v) => !v)} />
                      }
                    />
                    <Field
                      label="Consumer secret"
                      value={draft.discogs?.consumerSecret ?? ""}
                      onChange={(v) =>
                        setDraft({
                          ...draft,
                          discogs: {
                            consumerKey: draft.discogs?.consumerKey ?? "",
                            consumerSecret: v,
                          },
                        })
                      }
                      type={revealDiscogs ? "text" : "password"}
                      placeholder="consumer secret"
                    />
                  </Section>
                  {/* Hidden submit so Enter in a field saves; the visible
                      Save button lives in the footer. */}
                  <button type="submit" className="hidden" aria-hidden="true" />
                </form>
              )}

              {tab === "autofill" && (
                <Section
                  label="Field mapping"
                  hint="What Autofill is allowed to write, which sources it asks, and in what order. Source keys live in the Connections tab."
                >
                  {(() => {
                    const mapping = normalizeFieldMapping(draft.fieldMapping);
                    const order = mapping.year.sources;
                    const setSources = (next: AutofillSource[]) => {
                      const m = normalizeFieldMapping(draft.fieldMapping);
                      for (const f of FILLABLE_FIELDS) {
                        m[f] = { ...m[f], sources: next };
                      }
                      setDraft({ ...draft, fieldMapping: m });
                    };
                    const setMode = (field: FillableField, mode: FillMode) => {
                      const m = normalizeFieldMapping(draft.fieldMapping);
                      m[field] = { ...m[field], mode };
                      setDraft({ ...draft, fieldMapping: m });
                    };
                    return (
                      <>
                        <SubLabel>Sources &amp; priority</SubLabel>
                        <SourcePriorityEditor order={order} onChange={setSources} />
                        <p className="text-[10px] text-[var(--color-text-dim)]">
                          MusicBrainz needs no key. Discogs + Spotify keys are in
                          the Connections tab.
                        </p>

                        <SubLabel>Per-field rules</SubLabel>
                        {FILLABLE_FIELDS.map((field) => {
                          const rule = mapping[field];
                          return (
                            <div key={field} className="flex items-center gap-3 py-1">
                              <span className="text-[12px] text-[var(--color-text)] w-[56px]">
                                {fieldLabel(field)}
                              </span>
                              <select
                                value={rule.mode}
                                onChange={(e) =>
                                  setMode(field, e.target.value as FillMode)
                                }
                                className="bg-[var(--color-bg)] border border-[var(--color-border)]
                                           rounded-md px-2 py-1.5 text-[12px]
                                           text-[var(--color-text)]
                                           focus:outline-none focus:border-[var(--color-accent)]"
                              >
                                {(
                                  ["empty-only", "overwrite", "skip"] as FillMode[]
                                ).map((m) => (
                                  <option key={m} value={m}>
                                    {modeLabel(m)}
                                  </option>
                                ))}
                              </select>
                              <span className="text-[10.5px] text-[var(--color-text-dim)] flex-1">
                                {modeHint(rule.mode)}
                              </span>
                            </div>
                          );
                        })}
                      </>
                    );
                  })()}
                </Section>
              )}

              {tab === "parsing" && (
                <>
                  <Section
                    label="Format template"
                    hint="Tell the parser how your pasted lists are shaped."
                  >
                    <Field
                      label="Template (optional)"
                      value={draft.formatTemplate ?? ""}
                      onChange={(v) => setDraft({ ...draft, formatTemplate: v })}
                      placeholder="{title} - {artist} ({year})"
                    />
                    <p className="text-[10.5px] text-[var(--color-text-dim)] mt-1">
                      Tokens: <Code>{"{artist}"}</Code> <Code>{"{title}"}</Code>{" "}
                      <Code>{"{year}"}</Code> <Code>{"{album}"}</Code>{" "}
                      <Code>{"{bpm}"}</Code> <Code>{"{key}"}</Code>. Empty = use the
                      built-in heuristics (Artist — Title / numbered / by-format).
                    </p>
                  </Section>

                  <Section
                    label="Serato History Export path"
                    hint="Absolute path TagDeck pulls Serato history from on every launch."
                  >
                    <Field
                      label="History Export folder (optional)"
                      value={draft.seratoHistoryExportPath ?? ""}
                      onChange={(v) =>
                        setDraft({ ...draft, seratoHistoryExportPath: v })
                      }
                      placeholder="/Users/you/Music/_Serato_/History Export"
                    />
                    <p className="text-[10.5px] text-[var(--color-text-dim)] mt-1">
                      Empty = probe <Code>&lt;drive&gt;/_Serato_/History Export</Code> then{" "}
                      <Code>~/Music/_Serato_/History Export</Code>. Override when your
                      Serato install is at a migrated / non-default path.
                    </p>
                  </Section>
                </>
              )}

              {tab === "appearance" && (
                <Section
                  label="Theme"
                  hint="Switch theme any time via ⌘K and type ‘theme’."
                >
                  <p className="text-[12.5px] text-[var(--color-text-quiet)]">
                    Current theme:{" "}
                    <span className="text-[var(--color-accent)] font-semibold">
                      {draft.theme ?? "default"}
                    </span>
                  </p>
                </Section>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-3 border-t border-[var(--color-border-quiet)]
                            flex items-center justify-between bg-[var(--color-surface-low)]">
              <span className="text-[11px] text-[var(--color-text-dim)]">
                {savedAt
                  ? "Saved · changes apply immediately"
                  : "Changes save locally only."}
              </span>
              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={save}
                className="flex items-center gap-2 px-4 py-2 rounded-md
                           bg-[var(--color-accent)] text-[var(--color-bg)]
                           text-[11px] tracking-[0.22em] uppercase font-semibold
                           hover:brightness-110 transition-colors"
              >
                <Save size={12} />
                Save
              </motion.button>
            </div>
        </>
      )}
    </Modal>
  );
}

function Section({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div>
        <div className="text-[10px] tracking-[0.24em] uppercase font-semibold
                        text-[var(--color-accent)]">
          {label}
        </div>
        {hint && (
          <p className="text-[11px] text-[var(--color-text-dim)] mt-1 leading-snug">
            {hint}
          </p>
        )}
      </div>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  rightSlot,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: "text" | "password";
  placeholder?: string;
  rightSlot?: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-[10.5px] tracking-[0.16em] uppercase font-semibold
                       text-[var(--color-text-quiet)]">
        {label}
      </span>
      <div className="flex items-center gap-2 mt-1
                      bg-[var(--color-bg)] border border-[var(--color-border)]
                      rounded-md px-3 focus-within:border-[var(--color-accent)]
                      transition-colors">
        <input
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flex-1 bg-transparent outline-none py-2 text-[13px]
                     text-[var(--color-text)]
                     placeholder:text-[var(--color-text-dim)]"
        />
        {rightSlot}
      </div>
    </label>
  );
}

function RevealBtn({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="px-2 py-1 rounded text-[var(--color-text-dim)]
                 hover:text-[var(--color-text)]
                 hover:bg-[var(--color-surface-hi)] transition-colors"
      title={on ? "Hide" : "Show"}
      aria-label={on ? "Hide secret" : "Show secret"}
    >
      {on ? <EyeOff size={12} /> : <Eye size={12} />}
    </button>
  );
}

function SubLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] tracking-[0.18em] uppercase font-semibold
                    text-[var(--color-text-quiet)] mt-1 mb-0.5">
      {children}
    </div>
  );
}

/** Enable + reorder the autofill sources. Enabled sources show first (in
 *  priority order) with up/down arrows; disabled ones sit below, unchecked. */
function SourcePriorityEditor({
  order,
  onChange,
}: {
  order: AutofillSource[];
  onChange: (next: AutofillSource[]) => void;
}) {
  const disabled = ALL_SOURCES.filter((s) => !order.includes(s));
  const display = [...order, ...disabled];

  const toggle = (s: AutofillSource) => {
    if (order.includes(s)) onChange(order.filter((x) => x !== s));
    else onChange([...order, s]);
  };
  const move = (s: AutofillSource, dir: "up" | "down") => {
    const idx = order.indexOf(s);
    if (idx < 0) return;
    const j = dir === "up" ? idx - 1 : idx + 1;
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[idx], next[j]] = [next[j], next[idx]];
    onChange(next);
  };

  return (
    <div className="space-y-1">
      {display.map((s) => {
        const enabled = order.includes(s);
        const pos = order.indexOf(s);
        return (
          <div
            key={s}
            className="flex items-center gap-2 px-2 py-1.5 rounded-md
                       border border-[var(--color-border-quiet)]
                       bg-[var(--color-surface-low)]"
            style={{ opacity: enabled ? 1 : 0.55 }}
          >
            <input
              type="checkbox"
              checked={enabled}
              onChange={() => toggle(s)}
              className="accent-[var(--color-accent)]"
            />
            <span className="text-[12px] text-[var(--color-text)] flex-1">
              {enabled && (
                <span className="text-[var(--color-accent)] tabular mr-1.5">
                  {pos + 1}.
                </span>
              )}
              {sourceLabel(s)}
            </span>
            {enabled && (
              <div className="flex items-center gap-0.5">
                <button
                  onClick={() => move(s, "up")}
                  disabled={pos === 0}
                  className="w-5 h-5 flex items-center justify-center rounded
                             text-[var(--color-text-dim)]
                             hover:text-[var(--color-text)] disabled:opacity-30"
                >
                  <ChevronUp size={13} />
                </button>
                <button
                  onClick={() => move(s, "down")}
                  disabled={pos === order.length - 1}
                  className="w-5 h-5 flex items-center justify-center rounded
                             text-[var(--color-text-dim)]
                             hover:text-[var(--color-text)] disabled:opacity-30"
                >
                  <ChevronDown size={13} />
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="px-1.5 py-0.5 rounded text-[var(--color-accent)] bg-[var(--color-surface-low)]"
      style={{ fontFamily: "var(--font-mono)", fontSize: 10.5 }}
    >
      {children}
    </span>
  );
}

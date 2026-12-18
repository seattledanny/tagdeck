/**
 * C4 · Community discovery. Browse a curated catalog of crate
 * manifests + a personal "following" list of manifest URLs. Fetch any
 * one → hand the JSON to the import flow.
 *
 * No backend: featured list is hardcoded (placeholder URLs for now),
 * followed URLs live in localStorage. A real global feed would replace
 * getFeaturedManifests() with a Worker call — this UI stays the same.
 */
import { useEffect, useState } from "react";
import { Modal } from "../../components/Modal";
import {
  Globe,
  Loader2,
  Plus,
  Rss,
  Trash2,
  X,
} from "lucide-react";
import {
  fetchManifestText,
  follow,
  getFeaturedManifests,
  listFollowing,
  unfollow,
  type FeaturedManifest,
  type FollowedSource,
} from "../../lib/community";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Called with raw manifest JSON once a source is fetched — the host
   *  opens the ManifestModal in import mode pre-loaded with it. */
  onImportManifest: (json: string) => void;
};

export function CommunityModal({ open, onClose, onImportManifest }: Props) {
  const [following, setFollowing] = useState<FollowedSource[]>([]);
  const [newUrl, setNewUrl] = useState("");
  const [loadingUrl, setLoadingUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const featured: FeaturedManifest[] = getFeaturedManifests();

  useEffect(() => {
    if (open) {
      setFollowing(listFollowing());
      setNewUrl("");
      setError(null);
    }
  }, [open]);

  const openUrl = async (url: string) => {
    setLoadingUrl(url);
    setError(null);
    try {
      const text = await fetchManifestText(url);
      onImportManifest(text);
      onClose();
    } catch (e) {
      setError(`${(e as Error).message}`);
    } finally {
      setLoadingUrl(null);
    }
  };

  const addFollow = () => {
    const u = newUrl.trim();
    if (!u) return;
    setFollowing(follow(u));
    setNewUrl("");
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      label="Community crates"
      className="w-[720px] max-w-[94vw] max-h-[82vh] flex flex-col"
    >
            {/* Header */}
            <div className="flex items-center justify-between
                            px-6 py-4 border-b border-[var(--color-border-quiet)]">
              <div className="flex items-center gap-2">
                <Globe size={16} className="text-[var(--color-accent)]" />
                <h2 className="text-[20px] text-[var(--color-text)]"
                    style={{ fontFamily: "var(--font-serif)" }}>
                  Community crates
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

            <div className="px-6 py-5 space-y-5 overflow-y-auto">
              {error && (
                <div className="px-3 py-2 rounded-md bg-[rgba(var(--color-error-rgb),0.1)]
                                border border-[rgba(var(--color-error-rgb),0.4)]
                                text-[11px] text-[var(--color-error)]">
                  {error}
                </div>
              )}

              {/* Add a source */}
              <div>
                <SectionLabel>Follow a manifest URL</SectionLabel>
                <div className="flex items-center gap-2">
                  <input
                    value={newUrl}
                    onChange={(e) => setNewUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") addFollow();
                    }}
                    placeholder="https://gist.githubusercontent.com/…/raw/crate.groovix.json"
                    className="flex-1 bg-[var(--color-bg)]
                               border border-[var(--color-border)] rounded-md
                               px-3 py-2 text-[12px] text-[var(--color-text)]
                               placeholder:text-[var(--color-text-dim)]
                               focus:outline-none focus:border-[var(--color-accent)]"
                  />
                  <button
                    onClick={addFollow}
                    disabled={!newUrl.trim()}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-md
                               border border-[var(--color-accent-quiet)]
                               text-[var(--color-accent)]
                               text-[10px] tracking-[0.18em] uppercase font-semibold
                               hover:bg-[var(--color-accent)]/12 transition-colors
                               disabled:opacity-50"
                  >
                    <Plus size={11} />
                    Follow
                  </button>
                </div>
              </div>

              {/* Following */}
              {following.length > 0 && (
                <div>
                  <SectionLabel>Following</SectionLabel>
                  <div className="space-y-1">
                    {following.map((f) => (
                      <div
                        key={f.url}
                        className="group flex items-center justify-between gap-2
                                   px-3 py-2 rounded-md
                                   bg-[var(--color-surface-low)]
                                   border border-[var(--color-border-quiet)]"
                      >
                        <button
                          onClick={() => openUrl(f.url)}
                          className="flex items-center gap-2 flex-1 min-w-0 text-left"
                        >
                          <Rss size={12} className="text-[var(--color-text-dim)] shrink-0" />
                          <span className="min-w-0">
                            <span className="block text-[12px] text-[var(--color-text)] truncate">
                              {f.label}
                            </span>
                            <span className="block text-[10px] text-[var(--color-text-dim)] truncate">
                              {f.url}
                            </span>
                          </span>
                        </button>
                        {loadingUrl === f.url && (
                          <Loader2 size={12} className="animate-spin text-[var(--color-accent)]" />
                        )}
                        <button
                          onClick={() => setFollowing(unfollow(f.url))}
                          className="w-6 h-6 rounded flex items-center justify-center
                                     text-[var(--color-text-dim)]
                                     opacity-0 group-hover:opacity-100
                                     hover:text-[var(--color-error)] transition-colors"
                          title="Unfollow"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Featured */}
              <div>
                <SectionLabel>Featured</SectionLabel>
                {featured.length === 0 && (
                  <p className="text-[11px] text-[var(--color-text-dim)] italic
                                px-3 py-3 rounded-md bg-[var(--color-surface-low)]
                                border border-[var(--color-border-quiet)]">
                    No featured crates yet. Follow a manifest URL above to pull
                    one in — raw GitHub Gist links work great.
                  </p>
                )}
                <div className="grid grid-cols-1 gap-2">
                  {featured.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => openUrl(m.url)}
                      className="text-left p-3 rounded-md
                                 bg-[var(--color-surface-low)]
                                 border border-[var(--color-border-quiet)]
                                 hover:border-[var(--color-accent-quiet)]
                                 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] text-[var(--color-text)]"
                              style={{ fontFamily: "var(--font-serif)" }}>
                          {m.name}
                        </span>
                        {loadingUrl === m.url && (
                          <Loader2 size={12} className="animate-spin text-[var(--color-accent)]" />
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-quiet)] mt-0.5">
                        {m.description}
                      </div>
                      <div className="flex items-center gap-2 mt-1.5">
                        <span className="text-[10px] text-[var(--color-text-dim)]">
                          by {m.curator}
                        </span>
                        {m.tags.map((t) => (
                          <span
                            key={t}
                            className="text-[9px] tracking-[0.12em] uppercase
                                       px-1.5 py-0.5 rounded
                                       bg-[var(--color-accent)]/10 text-[var(--color-accent)]"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
    </Modal>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] tracking-[0.22em] uppercase font-semibold
                    text-[var(--color-text-dim)] mb-2">
      {children}
    </div>
  );
}

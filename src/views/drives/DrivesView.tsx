/**
 * Drives — top-level destination for everything drive + data related.
 * Previously these lived scattered across the command palette; this view
 * gathers them into one place (the "Super Duper replacement" home):
 *   - the active drive + a switcher
 *   - clone / mirror-sync (rsync) via the Drive Tools modal
 *   - library.db backup + recent snapshots
 *   - blank-drive Serato init
 *   - Serato history import
 *
 * Presentational: every action is a callback owned by App. Recent backups
 * are loaded here (read-only) so the card can show the latest snapshot.
 */
import { useEffect, useState } from "react";
import {
  HardDrive,
  Copy,
  DatabaseBackup,
  Sparkles,
  Import,
  ChevronRight,
} from "lucide-react";
import { listLibraryBackups, type BackupEntry } from "../../lib/library-backup";
import { relativeTime, formatBytes } from "../../lib/format";

type Props = {
  driveLabel: string;
  trackCount: number;
  onSwitchDrive: () => void;
  onCloneSync: () => void;
  onBackup: () => void;
  onInitDrive: () => void;
  onImportHistory: () => void;
  /** Manual trigger for the boot-time Serato sync pipeline (sessions +
   *  History Export). Same code path as wizard auto-import + boot
   *  auto-import; surfaced as a button for when the user wants to
   *  refresh after a gig without restarting the app. */
  onReimportSerato: () => void;
  /** Disabled when read-only (drive unplugged) — mutations would
   *  fail against the cache anyway. */
  reimportDisabled?: boolean;
  /** Bumped by App after a backup completes so the recent list refreshes. */
  refreshKey?: number;
};

export function DrivesView({
  driveLabel,
  trackCount,
  onSwitchDrive,
  onCloneSync,
  onBackup,
  onInitDrive,
  onImportHistory,
  onReimportSerato,
  reimportDisabled = false,
  refreshKey = 0,
}: Props) {
  const [backups, setBackups] = useState<BackupEntry[]>([]);

  useEffect(() => {
    listLibraryBackups()
      .then(setBackups)
      .catch(() => setBackups([]));
  }, [refreshKey]);

  const latest = backups[0];

  return (
    <div className="h-full overflow-y-auto bg-[var(--color-bg)]">
      <div className="max-w-[1100px] mx-auto px-8 py-8">
        {/* Header */}
        <div className="mb-8">
          <div className="flex items-center gap-2 mb-2">
            <HardDrive size={14} className="text-[var(--color-accent)]" />
            <span className="text-[10px] tracking-[0.28em] uppercase text-[var(--color-text-dim)]">
              Drives &amp; data
            </span>
          </div>
          <h1
            className="text-[var(--color-text)] tracking-tight"
            style={{ fontFamily: "var(--font-display)", fontSize: "32px", lineHeight: 1 }}
          >
            Drives
          </h1>
          <p className="mt-3 text-[13px] text-[var(--color-text-quiet)] max-w-2xl">
            Back up, clone, sync, and prep drives — and import your Serato play
            history. Clone/sync run a dry-run first; nothing destructive happens
            without a confirm.
          </p>
        </div>

        {/* Active drive */}
        <div className="mb-6 rounded-xl border border-[var(--color-border)]
                        bg-[var(--color-surface)] px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-[var(--color-surface-hi)]
                            flex items-center justify-center">
              <HardDrive size={18} className="text-[var(--color-accent)]" />
            </div>
            <div>
              <div className="text-[10px] tracking-[0.2em] uppercase text-[var(--color-text-dim)]">
                Active drive
              </div>
              <div className="text-[15px] text-[var(--color-text)]">
                {driveLabel}
                <span className="text-[var(--color-text-dim)] tabular ml-2 text-[12px]">
                  {trackCount.toLocaleString()} tracks
                </span>
              </div>
            </div>
          </div>
          <button
            onClick={onSwitchDrive}
            className="flex items-center gap-1.5 px-3 py-2 rounded-md
                       border border-[var(--color-border)] text-[var(--color-text-quiet)]
                       text-[10.5px] tracking-[0.18em] uppercase font-semibold
                       hover:text-[var(--color-text)] hover:border-[var(--color-accent-quiet)]
                       transition-colors"
          >
            Switch drive
            <ChevronRight size={12} />
          </button>
        </div>

        {/* Action grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ActionCard
            icon={<DatabaseBackup size={18} />}
            title="Back up library"
            desc={
              latest
                ? `Last snapshot ${relativeTime(latest.created_unix)} · ${backups.length} kept`
                : "Snapshot library.db (keeps the last 10)."
            }
            cta="Back up now"
            onClick={onBackup}
            accent
          />
          <ActionCard
            icon={<Copy size={18} />}
            title="Clone / sync drives"
            desc="rsync clone (additive) or mirror-sync between two drives. Dry-run first."
            cta="Open drive tools"
            onClick={onCloneSync}
          />
          <ActionCard
            icon={<Sparkles size={18} />}
            title="Prep a blank drive"
            desc="Generate the full _Serato_ folder structure so a fresh drive is plug-and-play."
            cta="Init for Serato"
            onClick={onInitDrive}
          />
          <ActionCard
            icon={<Import size={18} />}
            title="Re-sync Serato now"
            desc="Pull live Sessions + History Export files into the plays table. Same pipeline the wizard ran on first add."
            cta={reimportDisabled ? "Drive unplugged" : "Re-sync"}
            onClick={onReimportSerato}
            accent
          />
          <ActionCard
            icon={<Import size={18} />}
            title="Import Serato history (CSV)"
            desc="Manual fallback — point at a pre-generated history.csv. Most users want Re-sync above instead."
            cta="Import CSV"
            onClick={onImportHistory}
          />
        </div>

        {/* Recent backups */}
        {backups.length > 0 && (
          <div className="mt-8">
            <div className="text-[10px] tracking-[0.22em] uppercase font-semibold
                            text-[var(--color-text-dim)] mb-2">
              Recent backups
            </div>
            <div className="space-y-1">
              {backups.slice(0, 10).map((b) => (
                <div
                  key={b.path}
                  className="flex items-center justify-between px-3 py-2 rounded-md
                             bg-[var(--color-surface-low)] border border-[var(--color-border-quiet)]
                             text-[12px]"
                >
                  <span className="text-[var(--color-text-quiet)] truncate">
                    {b.filename}
                  </span>
                  <span className="text-[var(--color-text-dim)] tabular ml-3 shrink-0">
                    {relativeTime(b.created_unix)} · {formatBytes(b.bytes)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ActionCard({
  icon,
  title,
  desc,
  cta,
  onClick,
  accent = false,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
  cta: string;
  onClick: () => void;
  accent?: boolean;
}) {
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]
                    p-5 flex flex-col">
      <div className="flex items-center gap-2 text-[var(--color-accent)] mb-2">
        {icon}
        <h3 className="text-[14px] text-[var(--color-text)]"
            style={{ fontFamily: "var(--font-serif)" }}>
          {title}
        </h3>
      </div>
      <p className="text-[12px] text-[var(--color-text-quiet)] leading-relaxed flex-1 mb-4">
        {desc}
      </p>
      <button
        onClick={onClick}
        className={`self-start flex items-center gap-2 px-3.5 py-2 rounded-md
                    text-[10.5px] tracking-[0.2em] uppercase font-semibold transition-colors
                    ${
                      accent
                        ? "bg-[var(--color-accent)] text-[var(--color-bg)] hover:brightness-110"
                        : "border border-[var(--color-accent-quiet)] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/12"
                    }`}
      >
        {cta}
      </button>
    </div>
  );
}


/**
 * One-shot prompt to move a legacy `~/Library/.../drives/<uuid>/library.db`
 * catalog onto the drive it was scanned from (`<drive>/_Groovix/library.db`).
 *
 * Shown only when:
 *   1. The active drive is legacy (active-drive.json carries `uuid`,
 *      not `path`).
 *   2. The legacy library's tracks reference a `/Volumes/<X>` path
 *      whose drive is currently mounted (inferred by
 *      `inspectLegacyLibrary` from `tracks.source_folder`).
 *   3. The user hasn't dismissed this banner before.
 *
 * "Move now" runs the Rust migration: copy library.db (+ WAL/SHM)
 * onto `<drive>/_Groovix/`, then archive the legacy directory to
 * `<uuid>.migrated-<ts>` so it stops showing up in the drive picker.
 * After success, host (App.tsx) switches active to the new path-based
 * drive + reloads the library.
 *
 * "Not now" sets a localStorage flag so this drive isn't pestered
 * again — the user can still do this via the drive picker / wizard
 * whenever they want.
 */
import { useState } from "react";
import { motion } from "motion/react";
import { ArrowRight, X, HardDrive } from "lucide-react";
import { useMotion } from "../hooks/useMotion";

export type MigrationBannerProps = {
  /** Legacy uuid currently powering the active library. */
  legacyUuid: string;
  /** Mounted target drive — the one the legacy library was scanned
   *  from, currently plugged in. */
  targetDrivePath: string;
  /** Click handler for "Move now". Receives the same args back so
   *  the host can invoke `migrateLegacyLibrary` + switch active. */
  onMigrate: (legacyUuid: string, targetDrivePath: string) => Promise<void>;
  /** Click handler for "Not now". Host should persist the dismiss
   *  so we don't show again this session (or ever, per the spec). */
  onDismiss: () => void;
};

export function MigrationBanner({
  legacyUuid,
  targetDrivePath,
  onMigrate,
  onDismiss,
}: MigrationBannerProps) {
  const [working, setWorking] = useState(false);
  const m = useMotion();
  const driveName =
    targetDrivePath.split("/").filter(Boolean).pop() || targetDrivePath;

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={m.tween("quick")}
      className="overflow-hidden border-b border-[var(--color-border)]
                 bg-[var(--color-accent)]/8"
    >
      <div className="flex items-center gap-3 px-4 py-2.5">
        <div className="w-7 h-7 rounded-md bg-[var(--color-accent)]/15
                        flex items-center justify-center shrink-0">
          <HardDrive size={14} className="text-[var(--color-accent)]" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-[12px] text-[var(--color-text)]">
            Your library lives on this Mac, not the drive.{" "}
            <span className="text-[var(--color-text-quiet)]">
              Move it onto <strong className="text-[var(--color-text)]">{driveName}</strong>{" "}
              so it travels with your music.
            </span>
          </div>
          <div className="text-[10px] tracking-[0.18em] uppercase
                          text-[var(--color-text-dim)] mt-0.5">
            One-time migration · ~30 MB · legacy folder archived, not deleted
          </div>
        </div>
        <button
          disabled={working}
          onClick={async () => {
            setWorking(true);
            try {
              await onMigrate(legacyUuid, targetDrivePath);
            } finally {
              setWorking(false);
            }
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold
                     text-[10px] tracking-[0.22em] uppercase
                     bg-[var(--color-accent)] text-[var(--color-bg)]
                     hover:brightness-110 disabled:opacity-40
                     disabled:cursor-not-allowed transition shrink-0"
        >
          {working ? "Moving…" : "Move now"}
          {!working && <ArrowRight size={11} />}
        </button>
        <button
          disabled={working}
          onClick={onDismiss}
          aria-label="Dismiss migration banner"
          className="w-7 h-7 rounded-md flex items-center justify-center
                     text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                     hover:bg-[var(--color-surface-hi)] transition-colors
                     disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
        >
          <X size={12} />
        </button>
      </div>
    </motion.div>
  );
}

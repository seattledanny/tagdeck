import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown, Save, X } from "lucide-react";
import { useMotion } from "../../hooks/useMotion";
import { EMPTY_FILTERS, hasAnyFilter, type FilterState } from "./index";
import { EditsDrawer } from "./EditsDrawer";
import { BpmDrawer } from "./BpmDrawer";
import { KeyDrawer } from "./KeyDrawer";
import { EnergyDrawer } from "./EnergyDrawer";
import { GenreDrawer } from "./GenreDrawer";
import { DecadeDrawer } from "./DecadeDrawer";
import type { Track } from "../../lib/db";

export type FilterChipRailProps = {
  filters: FilterState;
  onFiltersChange: (next: FilterState) => void;
  /** Unfiltered track list — used by GenreDrawer to compute per-bucket
   * counts. Threaded through so the drawer can show "Pop 2292". */
  tracks: Track[];
  /** When provided, renders a "Save as crate" button on the right edge
   *  of the chip row. Clicking opens the parent's save modal. */
  onSaveAsCrate?: () => void;
};

type DrawerKey =
  | "edits"
  | "bpm"
  | "key"
  | "energy"
  | "genre"
  | "decade"
  | null;

type DrawerChipProps = {
  label: string;
  hasSelection: boolean;
  isOpen: boolean;
  onClick: () => void;
};

function DrawerChip({ label, hasSelection, isOpen, onClick }: DrawerChipProps) {
  const lit = isOpen || hasSelection;
  const m = useMotion();
  return (
    <motion.button
      whileTap={{ scale: 0.95 }}
      onClick={onClick}
      className={`relative px-3 py-1.5 rounded-md text-[11px]
                  tracking-[0.18em] uppercase font-semibold
                  flex items-center gap-1.5 transition-colors
                  ${
                    lit
                      ? "text-[var(--color-bg)]"
                      : "text-[var(--color-text-quiet)] hover:text-[var(--color-text)]"
                  }`}
    >
      {lit && (
        <motion.div
          layoutId={`pill-bg-${label}`}
          className="absolute inset-0 rounded-md bg-[var(--color-accent)]"
          transition={m.spring.snappy}
        />
      )}
      {!lit && (
        <div className="absolute inset-0 rounded-md border border-[var(--color-border)]" />
      )}
      <span className="relative">{label}</span>
      {hasSelection && !isOpen && (
        <span className="relative w-1.5 h-1.5 rounded-full bg-[var(--color-bg)] opacity-70" />
      )}
      <ChevronDown
        size={11}
        className={`relative transition-transform ${isOpen ? "rotate-180" : ""}`}
      />
    </motion.button>
  );
}

type ToggleChipProps = {
  label: string;
  active: boolean;
  onClick: () => void;
  title?: string;
};

function ToggleChip({ label, active, onClick, title }: ToggleChipProps) {
  const m = useMotion();
  return (
    <motion.button
      whileTap={{ scale: 0.95 }}
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={`relative px-3 py-1.5 rounded-md text-[11px]
                  tracking-[0.18em] uppercase font-semibold
                  flex items-center transition-colors
                  ${
                    active
                      ? "text-[var(--color-bg)]"
                      : "text-[var(--color-text-quiet)] hover:text-[var(--color-text)]"
                  }`}
    >
      {active && (
        <motion.div
          layoutId={`pill-bg-${label}`}
          className="absolute inset-0 rounded-md bg-[var(--color-accent)]"
          transition={m.spring.snappy}
        />
      )}
      {!active && (
        <div className="absolute inset-0 rounded-md border border-[var(--color-border)]" />
      )}
      <span className="relative">{label}</span>
    </motion.button>
  );
}

export function FilterChipRail({
  filters,
  onFiltersChange,
  tracks,
  onSaveAsCrate,
}: FilterChipRailProps) {
  const [openDrawer, setOpenDrawer] = useState<DrawerKey>(null);
  const toggleDrawer = (k: NonNullable<DrawerKey>) =>
    setOpenDrawer(openDrawer === k ? null : k);
  const m = useMotion();

  const editsHasSelection =
    filters.editTypes.size > 0 || filters.cleanness.size > 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <DrawerChip
          label="Edits"
          hasSelection={editsHasSelection}
          isOpen={openDrawer === "edits"}
          onClick={() => toggleDrawer("edits")}
        />
        <ToggleChip
          label="Crates"
          active={filters.inCrates}
          title="Only tracks in at least one crate"
          onClick={() =>
            onFiltersChange({ ...filters, inCrates: !filters.inCrates })
          }
        />
        <ToggleChip
          label="Unprocessed"
          active={filters.unprocessedOnly}
          title="Freshly-ripped inbox — tracks not yet Clean + Cued (Processed)"
          onClick={() =>
            onFiltersChange({
              ...filters,
              unprocessedOnly: !filters.unprocessedOnly,
            })
          }
        />
        <div className="w-px h-5 bg-[var(--color-border)] mx-1" />
        <DrawerChip
          label="BPM"
          hasSelection={filters.bpmBuckets.size > 0}
          isOpen={openDrawer === "bpm"}
          onClick={() => toggleDrawer("bpm")}
        />
        <DrawerChip
          label="Key"
          hasSelection={filters.camelotKeys.size > 0}
          isOpen={openDrawer === "key"}
          onClick={() => toggleDrawer("key")}
        />
        <DrawerChip
          label="Energy"
          hasSelection={filters.energy.size > 0}
          isOpen={openDrawer === "energy"}
          onClick={() => toggleDrawer("energy")}
        />
        <DrawerChip
          label="Genre"
          hasSelection={filters.genres.size > 0}
          isOpen={openDrawer === "genre"}
          onClick={() => toggleDrawer("genre")}
        />
        <DrawerChip
          label="Decade"
          hasSelection={filters.decades.size > 0}
          isOpen={openDrawer === "decade"}
          onClick={() => toggleDrawer("decade")}
        />

        <AnimatePresence>
          {hasAnyFilter(filters) && (
            <motion.button
              key="clear-all"
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.85 }}
              transition={m.tween("quick")}
              onClick={() => {
                onFiltersChange(EMPTY_FILTERS);
                setOpenDrawer(null);
              }}
              className="ml-auto w-7 h-7 rounded-full flex items-center justify-center
                         text-[var(--color-text-dim)] hover:text-[var(--color-text)]
                         hover:bg-[var(--color-surface-hi)] transition-colors"
              aria-label="Clear all filters"
              title="Clear all filters"
            >
              <X size={13} />
            </motion.button>
          )}
        </AnimatePresence>

        {onSaveAsCrate && (
          <motion.button
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={m.tween("quick")}
            whileHover={{ y: -1 }}
            onClick={onSaveAsCrate}
            className={`${
              hasAnyFilter(filters) ? "" : "ml-auto"
            } flex items-center gap-1.5 h-7 px-3 rounded-md
                       text-[10.5px] tracking-[0.22em] uppercase font-semibold
                       border border-[var(--color-accent-quiet)]
                       text-[var(--color-accent)]
                       hover:bg-[var(--color-accent)]/12
                       transition-colors`}
            title="Save the current view as a Serato crate"
          >
            <Save size={11.5} />
            <span>Save as crate</span>
          </motion.button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {openDrawer && (
          <motion.div
            key={openDrawer}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{
              height: m.spring.smooth,
              opacity: m.tween("quick"),
            }}
            className="overflow-hidden"
          >
            <div className="pt-3 pb-1 pl-1 pr-1 mt-1 border-t border-[var(--color-border)]">
              {openDrawer === "edits" && (
                <EditsDrawer
                  editTypes={filters.editTypes}
                  cleanness={filters.cleanness}
                  onChange={({ editTypes, cleanness }) =>
                    onFiltersChange({ ...filters, editTypes, cleanness })
                  }
                  onClose={() => setOpenDrawer(null)}
                />
              )}
              {openDrawer === "bpm" && (
                <BpmDrawer
                  selected={filters.bpmBuckets}
                  onChange={(s) =>
                    onFiltersChange({ ...filters, bpmBuckets: s })
                  }
                  onClose={() => setOpenDrawer(null)}
                />
              )}
              {openDrawer === "key" && (
                <KeyDrawer
                  selected={filters.camelotKeys}
                  onChange={(s) =>
                    onFiltersChange({ ...filters, camelotKeys: s })
                  }
                  onClose={() => setOpenDrawer(null)}
                />
              )}
              {openDrawer === "energy" && (
                <EnergyDrawer
                  selected={filters.energy}
                  onChange={(s) =>
                    onFiltersChange({ ...filters, energy: s })
                  }
                  onClose={() => setOpenDrawer(null)}
                />
              )}
              {openDrawer === "genre" && (
                <GenreDrawer
                  tracks={tracks}
                  selected={filters.genres}
                  onChange={(s) =>
                    onFiltersChange({ ...filters, genres: s })
                  }
                  onClose={() => setOpenDrawer(null)}
                />
              )}
              {openDrawer === "decade" && (
                <DecadeDrawer
                  selected={filters.decades}
                  onChange={(s) =>
                    onFiltersChange({ ...filters, decades: s })
                  }
                  onClose={() => setOpenDrawer(null)}
                />
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

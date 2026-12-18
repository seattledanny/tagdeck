/**
 * DJ-domain color tokens. Three independent semantic systems:
 *
 *   • Camelot key — full harmonic-mixing wheel. 12 outer (A, "minor")
 *     hues + 12 inner (B, "major") hues. These are the canonical colors
 *     every Serato / Rekordbox / Mixed-In-Key user already reads.
 *
 *   • BPM tier — colored by tempo band. Slow ballads to fast bangers.
 *
 *   • Energy — Mixed-In-Key 1-10 scale, cool→hot gradient.
 *
 * Values ported faithfully from CrateScrape v1 so a Serato user moving
 * between Groovix products sees the same color language.
 */

// ─── Camelot wheel ──────────────────────────────────────────────────────────
// Each cell is "<n><letter>" e.g. "8A", "12B".
// Standard Mixed-In-Key wheel:
//   A row = minor keys (outer ring, deeper saturation)
//   B row = major keys (inner ring, lighter)
// The hue progression wraps around the wheel.
export const CAMELOT_COLORS: Record<string, string> = {
  "1A": "#cc3a4c",
  "2A": "#dd6d3c",
  "3A": "#d9a23d",
  "4A": "#b5c14a",
  "5A": "#73b94a",
  "6A": "#3aa66d",
  "7A": "#3ba599",
  "8A": "#3aa1c0",
  "9A": "#4f86cf",
  "10A": "#6c5ec9",
  "11A": "#a04ec1",
  "12A": "#c941a3",
  "1B": "#ff7a7a",
  "2B": "#ff9959",
  "3B": "#ffce5b",
  "4B": "#e6e26a",
  "5B": "#a4dc6a",
  "6B": "#5fd190",
  "7B": "#5fcebd",
  "8B": "#5fc4dc",
  "9B": "#79a6e8",
  "10B": "#9988e3",
  "11B": "#c576e0",
  "12B": "#e570c1",
};

const ALL_KEYS_A: string[] = Array.from({ length: 12 }, (_, i) => `${i + 1}A`);
const ALL_KEYS_B: string[] = Array.from({ length: 12 }, (_, i) => `${i + 1}B`);
export const CAMELOT_A_ROW = ALL_KEYS_A;
export const CAMELOT_B_ROW = ALL_KEYS_B;

/** Returns the hex for a Camelot key string, or null if not recognized. */
export function getKeyColor(key: string | null | undefined): string | null {
  if (!key) return null;
  const k = key.trim().toUpperCase();
  return CAMELOT_COLORS[k] ?? null;
}

// ─── BPM tier coloring ──────────────────────────────────────────────────────
// Bands tuned for wedding/club DJ mental model:
//   <90    : ballads, slow jams        — deep amber
//   90-109 : downtempo, R&B, hip-hop   — amber
//   110-124: indie / pop / disco floor — light gold
//   125-134: house / disco peak        — lime
//   135-149: high-energy / techno      — teal
//   150+   : drum & bass / hardstyle   — cool blue
export function getBpmColor(bpm: number | null | undefined): string {
  if (!bpm || bpm <= 0) return "#5a5852"; // dim text
  if (bpm < 90) return "#c47b3a";
  if (bpm < 110) return "#e8a05c";
  if (bpm < 125) return "#f0c060";
  if (bpm < 135) return "#a4dc6a";
  if (bpm < 150) return "#5fcebd";
  return "#79a6e8";
}

// ─── Energy gradient (Mixed-In-Key 1-10) ────────────────────────────────────
// Bottom of the scale = sleepy/cool, top = peak-time/red-hot.
const ENERGY_COLORS = [
  "#4a6b8e", // 1 — slate blue
  "#5b7a96",
  "#6e8a9d",
  "#8a9892",
  "#a4a380",
  "#bda060", // 6
  "#c98a4a",
  "#d6713a",
  "#df5b2f",
  "#e54424", // 10 — hot red
];
export function getEnergyColor(energy: number | null | undefined): string {
  if (energy == null || energy <= 0) return "#5a5852";
  const i = Math.max(0, Math.min(9, Math.floor(energy) - 1));
  return ENERGY_COLORS[i];
}
export { ENERGY_COLORS };

// ─── BPM buckets (for the BPM drawer) ───────────────────────────────────────
export const BPM_BUCKETS: Array<{ label: string; min: number; max: number }> = [
  { label: "<60", min: 0, max: 59 },
  { label: "60-69", min: 60, max: 69 },
  { label: "70-79", min: 70, max: 79 },
  { label: "80-89", min: 80, max: 89 },
  { label: "90-99", min: 90, max: 99 },
  { label: "100-109", min: 100, max: 109 },
  { label: "110-119", min: 110, max: 119 },
  { label: "120-129", min: 120, max: 129 },
  { label: "130-139", min: 130, max: 139 },
  { label: "140-149", min: 140, max: 149 },
  { label: "150+", min: 150, max: 999 },
];

// ─── Decade buckets ─────────────────────────────────────────────────────────
export const DECADE_BUCKETS: Array<{ label: string; min: number; max: number }> =
  [
    { label: "1950s & earlier", min: 0, max: 1959 },
    { label: "1960s", min: 1960, max: 1969 },
    { label: "1970s", min: 1970, max: 1979 },
    { label: "1980s", min: 1980, max: 1989 },
    { label: "1990s", min: 1990, max: 1999 },
    { label: "2000s", min: 2000, max: 2009 },
    { label: "2010s", min: 2010, max: 2019 },
    { label: "2020s", min: 2020, max: 2029 },
  ];

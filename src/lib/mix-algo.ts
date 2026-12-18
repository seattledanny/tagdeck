/**
 * Harmonic mix ordering — direct TS port of dj_crates/mix_algo.py.
 *
 * Pure functions, no I/O. Takes a list of tracks with optional bpm/key/
 * energy and returns a reordered index list plus transition stats. Used
 * by the Mix view to suggest a play order after the user picks tracks.
 *
 * Key values are Camelot wheel codes ("8A", "12B"). Distance on the
 * wheel is integer steps around a 12-position ring, with the
 * relative-major/minor swap (A↔B at same number) costing 1 step.
 *
 * Same neutral fallbacks, same scoring weights, same beam-search width
 * as the Python original — DJs flowing between CrateScrape and the
 * Tauri TagDeck shouldn't see different mixes for the same input.
 */

const CAMELOT_RE = /^\s*(\d{1,2})\s*([ab])\s*$/i;

const NEUTRAL_KEY_DIST = 3.0;
const NEUTRAL_BPM_DELTA = 5.0;
const NEUTRAL_ENERGY_DELTA = 2.0;

const SMOOTH_KEY_MAX = 1;
const SMOOTH_BPM_MAX = 5;
const ROUGH_KEY_MIN = 3;
const ROUGH_BPM_MIN = 10;

export type MixTrack = {
  bpm?: number | null;
  key?: string | null;
  energy?: number | null;
  [k: string]: unknown;
};

export type SortMode = "harmonic" | "bpm_ramp" | "energy_curve" | "random";
export type TransitionStyle = "smooth" | "build_to_peak" | "cool_down" | "wedding_arc";

export type MixStats = {
  avg_key_distance: number;
  max_bpm_jump: number;
  smooth_transitions: number;
  rough_transitions: number;
};

export type MixResult = {
  order: number[];
  stats: MixStats;
};

// ─── Camelot distance ───────────────────────────────────────────────────────

function parseCamelot(key: string | null | undefined): [number, "A" | "B"] | null {
  if (!key || typeof key !== "string") return null;
  const m = CAMELOT_RE.exec(key);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (n < 1 || n > 12) return null;
  return [n, m[2].toUpperCase() as "A" | "B"];
}

export function camelotDistance(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const pa = parseCamelot(a);
  const pb = parseCamelot(b);
  if (!pa || !pb) return NEUTRAL_KEY_DIST;
  const [na, la] = pa;
  const [nb, lb] = pb;
  let ring = Math.abs(na - nb);
  ring = Math.min(ring, 12 - ring);
  const letterSwap = la === lb ? 0 : 1;
  return Math.min(ring + letterSwap, 6);
}

// ─── Scoring helpers ────────────────────────────────────────────────────────

function bpmDelta(a: MixTrack, b: MixTrack, fallback: number): number {
  const pa = a.bpm;
  const pb = b.bpm;
  if (pa == null || pb == null) return fallback;
  return Math.abs(Number(pa) - Number(pb));
}

function energyDelta(a: MixTrack, b: MixTrack, fallback: number): number {
  const ea = a.energy;
  const eb = b.energy;
  if (ea == null || eb == null) return fallback;
  return Math.abs(Number(ea) - Number(eb));
}

function signedDelta(
  aVal: number | null | undefined,
  bVal: number | null | undefined,
  fallback: number,
): [number, number] {
  if (aVal == null || bVal == null) return [fallback, 0.0];
  const fa = Number(aVal);
  const fb = Number(bVal);
  return [Math.abs(fa - fb), fb - fa];
}

function directionPenalty(
  progress: number,
  style: TransitionStyle | "smooth",
  bpmSigned: number,
  energySigned: number,
): number {
  if (style === "smooth" || !style) return 0;
  let wantUp: boolean | null;
  if (style === "build_to_peak") wantUp = true;
  else if (style === "cool_down") wantUp = false;
  else if (style === "wedding_arc") wantUp = progress < 0.62;
  else wantUp = null;
  if (wantUp === null) return 0;

  let pen = 0;
  if (wantUp) {
    if (bpmSigned < 0) pen += Math.abs(bpmSigned) / 8;
    if (energySigned < 0) pen += Math.abs(energySigned) * 0.4;
  } else {
    if (bpmSigned > 0) pen += bpmSigned / 8;
    if (energySigned > 0) pen += energySigned * 0.4;
  }
  return pen;
}

function transitionScore(
  a: MixTrack,
  b: MixTrack,
  bpmFb: number,
  eFb: number,
  style: TransitionStyle = "smooth",
  progress = 0.0,
): number {
  let base =
    camelotDistance(a.key, b.key) * 1.0 +
    bpmDelta(a, b, bpmFb) / 10.0 +
    energyDelta(a, b, eFb) * 0.5;
  if (style && style !== "smooth") {
    const [, bpmSigned] = signedDelta(a.bpm, b.bpm, bpmFb);
    const [, energySigned] = signedDelta(a.energy, b.energy, eFb);
    base += directionPenalty(progress, style, bpmSigned, energySigned);
  }
  return base;
}

// ─── Anchor + lock helpers ──────────────────────────────────────────────────

function autoAnchor(tracks: MixTrack[], avail: number[]): number {
  if (avail.length === 1) return avail[0];

  function openerKey(i: number): [number, number] {
    const t = tracks[i];
    const e = t.energy;
    const b = t.bpm;
    const eScore = e == null ? Infinity : Number(e);
    const bScore = b == null ? Infinity : Number(b);
    return [eScore, bScore];
  }

  const ranked = [...avail].sort((x, y) => {
    const [ex, bx] = openerKey(x);
    const [ey, by] = openerKey(y);
    if (ex !== ey) return ex - ey;
    return bx - by;
  });
  const best = ranked[0];
  const [eb, bb] = openerKey(best);
  if (eb === Infinity && bb === Infinity) {
    // Centroid fallback for entirely-untagged sets.
    let bestIdx = avail[0];
    let bestScore = Infinity;
    for (const i of avail) {
      const scores: number[] = [];
      for (const j of avail) {
        if (j === i) continue;
        scores.push(
          transitionScore(tracks[i], tracks[j], NEUTRAL_BPM_DELTA, NEUTRAL_ENERGY_DELTA),
        );
      }
      const med = scores.length > 0 ? median(scores) : 0;
      if (med < bestScore) {
        bestScore = med;
        bestIdx = i;
      }
    }
    return bestIdx;
  }
  return best;
}

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2;
  return sorted[mid];
}

function slotLayout(
  n: number,
  locked: number[] | null | undefined,
): { slots: Array<number | null>; freeSlots: number[] } {
  const slots: Array<number | null> = new Array(n).fill(null);
  const lockedList = locked ?? [];
  for (const idx of lockedList) {
    if (idx >= 0 && idx < n) slots[idx] = idx;
  }
  const freeSlots: number[] = [];
  slots.forEach((v, i) => {
    if (v === null) freeSlots.push(i);
  });
  return { slots, freeSlots };
}

function availableTracks(n: number, locked: number[] | null | undefined): number[] {
  const lockedSet = new Set(locked ?? []);
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (!lockedSet.has(i)) out.push(i);
  return out;
}

// ─── Strategies ─────────────────────────────────────────────────────────────

function sortHarmonic(
  tracks: MixTrack[],
  locked: number[] | null | undefined,
  anchorIdx: number | null,
  style: TransitionStyle,
  beamWidth = 4,
): number[] {
  const n = tracks.length;
  const { slots, freeSlots } = slotLayout(n, locked);
  const avail = availableTracks(n, locked);
  if (avail.length === 0) {
    return slots.filter((s): s is number => s !== null);
  }
  const bpmFb = NEUTRAL_BPM_DELTA;
  const eFb = NEUTRAL_ENERGY_DELTA;

  const start =
    anchorIdx != null && avail.includes(anchorIdx)
      ? anchorIdx
      : autoAnchor(tracks, avail);

  if (avail.length === 1) {
    freeSlots.forEach((sp, i) => {
      const startList = [start];
      if (i < startList.length) slots[sp] = startList[i];
    });
    return slots.filter((s): s is number => s !== null);
  }

  const remainingInitial = avail.filter((i) => i !== start);
  const total = avail.length;
  type BeamEntry = { score: number; placed: number[]; remaining: number[] };
  let beam: BeamEntry[] = [{ score: 0, placed: [start], remaining: remainingInitial }];

  const k = Math.max(1, Math.min(beamWidth, 8));

  while (beam[0].remaining.length > 0) {
    const next: BeamEntry[] = [];
    for (const entry of beam) {
      const last = tracks[entry.placed[entry.placed.length - 1]];
      const progress = (entry.placed.length) / Math.max(1, total - 1);
      for (let ci = 0; ci < entry.remaining.length; ci++) {
        const cand = entry.remaining[ci];
        const step = transitionScore(
          last,
          tracks[cand],
          bpmFb,
          eFb,
          style,
          progress,
        );
        const newPlaced = entry.placed.concat(cand);
        const newRemaining = entry.remaining
          .slice(0, ci)
          .concat(entry.remaining.slice(ci + 1));
        next.push({
          score: entry.score + step,
          placed: newPlaced,
          remaining: newRemaining,
        });
      }
    }
    next.sort((a, b) => a.score - b.score);
    beam = next.slice(0, k);
  }

  const best = beam.reduce((a, b) => (a.score < b.score ? a : b));
  best.placed.forEach((trackIdx, i) => {
    if (i < freeSlots.length) slots[freeSlots[i]] = trackIdx;
  });
  return slots.filter((s): s is number => s !== null);
}

function sortByValue(
  tracks: MixTrack[],
  field: "bpm" | "energy",
  locked: number[] | null | undefined,
  style: TransitionStyle,
): number[] {
  const n = tracks.length;
  const { slots, freeSlots } = slotLayout(n, locked);
  const avail = availableTracks(n, locked);
  if (avail.length === 0) {
    return slots.filter((s): s is number => s !== null);
  }

  const val = (i: number) => {
    const v = tracks[i][field];
    return v == null ? Infinity : Number(v);
  };
  const hasVal = avail.filter((i) => tracks[i][field] != null);
  const noVal = avail.filter((i) => tracks[i][field] == null);
  let ordered: number[];
  if (style === "cool_down") {
    ordered = [...hasVal].sort((a, b) => val(b) - val(a));
  } else if (style === "wedding_arc") {
    const asc = [...hasVal].sort((a, b) => val(a) - val(b));
    const mid = Math.floor(asc.length / 2);
    const low = asc.slice(0, mid);
    const high = asc.slice(mid).reverse();
    ordered = low.concat(high);
  } else {
    ordered = [...hasVal].sort((a, b) => val(a) - val(b));
  }
  ordered = ordered.concat(noVal);

  ordered.forEach((trackIdx, i) => {
    if (i < freeSlots.length) slots[freeSlots[i]] = trackIdx;
  });
  return slots.filter((s): s is number => s !== null);
}

function sortRandom(
  tracks: MixTrack[],
  locked: number[] | null | undefined,
): number[] {
  const n = tracks.length;
  const { slots, freeSlots } = slotLayout(n, locked);
  const avail = availableTracks(n, locked);
  const shuffled = [...avail];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  shuffled.forEach((trackIdx, i) => {
    if (i < freeSlots.length) slots[freeSlots[i]] = trackIdx;
  });
  return slots.filter((s): s is number => s !== null);
}

// ─── Stats ──────────────────────────────────────────────────────────────────

function computeStats(tracks: MixTrack[], order: number[]): MixStats {
  if (order.length < 2) {
    return {
      avg_key_distance: 0,
      max_bpm_jump: 0,
      smooth_transitions: 0,
      rough_transitions: 0,
    };
  }
  const keyDists: number[] = [];
  const bpmJumps: number[] = [];
  let smooth = 0;
  let rough = 0;
  for (let i = 0; i < order.length - 1; i++) {
    const a = tracks[order[i]];
    const b = tracks[order[i + 1]];
    const kd = camelotDistance(a.key, b.key);
    if (parseCamelot(a.key) && parseCamelot(b.key)) keyDists.push(kd);
    let bd: number | null = null;
    if (a.bpm != null && b.bpm != null) {
      bd = Math.abs(Number(a.bpm) - Number(b.bpm));
      bpmJumps.push(bd);
    }
    const effBd = bd ?? NEUTRAL_BPM_DELTA;
    if (kd <= SMOOTH_KEY_MAX && effBd <= SMOOTH_BPM_MAX) smooth++;
    if (kd >= ROUGH_KEY_MIN || effBd >= ROUGH_BPM_MIN) rough++;
  }
  return {
    avg_key_distance:
      keyDists.length === 0
        ? 0
        : Math.round((keyDists.reduce((a, b) => a + b, 0) / keyDists.length) * 100) /
          100,
    max_bpm_jump:
      bpmJumps.length === 0 ? 0 : Math.round(Math.max(...bpmJumps) * 100) / 100,
    smooth_transitions: smooth,
    rough_transitions: rough,
  };
}

// ─── Public entry ───────────────────────────────────────────────────────────

export function sortTracks(
  tracks: MixTrack[],
  sortMode: SortMode,
  transitionStyle: TransitionStyle = "smooth",
  lockedPositions: number[] | null = null,
  anchorIdx: number | null = null,
): MixResult {
  const n = tracks.length;
  if (n === 0)
    return {
      order: [],
      stats: {
        avg_key_distance: 0,
        max_bpm_jump: 0,
        smooth_transitions: 0,
        rough_transitions: 0,
      },
    };
  if (n === 1)
    return {
      order: [0],
      stats: {
        avg_key_distance: 0,
        max_bpm_jump: 0,
        smooth_transitions: 0,
        rough_transitions: 0,
      },
    };
  let order: number[];
  if (sortMode === "harmonic") {
    order = sortHarmonic(tracks, lockedPositions, anchorIdx, transitionStyle);
  } else if (sortMode === "bpm_ramp") {
    order = sortByValue(tracks, "bpm", lockedPositions, transitionStyle);
  } else if (sortMode === "energy_curve") {
    order = sortByValue(tracks, "energy", lockedPositions, transitionStyle);
  } else if (sortMode === "random") {
    order = sortRandom(tracks, lockedPositions);
  } else {
    order = tracks.map((_, i) => i);
  }
  return { order, stats: computeStats(tracks, order) };
}

/**
 * Motion tokens — the single source of truth for all TagDeck animation.
 *
 * Mirrors the Groovix design system (vault MASTER-SPEC §6). Durations here are
 * in SECONDS because motion/React `transition` props take numbers; the CSS-side
 * equivalents (milliseconds) live in `index.css` as `--motion-*` for plain CSS
 * transitions. Spring presets replace the ad-hoc stiffness/damping values that
 * had drifted across 35 components.
 *
 * Usage — always via the `useMotion()` hook so reduced-motion is honored:
 *     const m = useMotion();
 *     <motion.div transition={m.spring.smooth} />
 *     <motion.div transition={m.tween("quick")} />
 *
 * When the spec changes, update this file AND vault groovix-tokens.{css,py}.
 */
import type { Transition, Variants } from "motion/react";

/** Duration tiers, in seconds. Intent-based — pick the tier, not a feel. */
export const duration = {
  instant: 0.08, //  80ms — button press acknowledgement
  quick: 0.16, //   160ms — hover, focus, toggle state changes
  base: 0.24, //    240ms — default color / opacity transitions
  deliberate: 0.4, // 400ms — view transitions, modal pop, hero reveals
  cinematic: 0.7, //  700ms — wordmark rise, showcase moments
} as const;

export type DurationTier = keyof typeof duration;

/** Easing curves as cubic-bezier control points (motion-native form). */
export const ease = {
  outQuart: [0.25, 1, 0.5, 1], //   snappy arrival — default for most
  inOutQuart: [0.76, 0, 0.24, 1], // two-way transitions
  bounce: [0.34, 1.56, 0.64, 1], //  subtle overshoot — "lands with weight"
} as const;

export type EaseName = keyof typeof ease;

/**
 * Named spring presets — intent-based, consolidating the old scattered
 * stiffness/damping pairs (220–460 / 14–34) into four meaningful steps.
 */
export const spring = {
  /** small, fast UI: toggles, chips, icon affordances */
  snappy: { type: "spring", stiffness: 400, damping: 30 },
  /** DEFAULT — panels, drawers, height/opacity reveals */
  smooth: { type: "spring", stiffness: 320, damping: 32 },
  /** large, calmer reveals */
  gentle: { type: "spring", stiffness: 220, damping: 30 },
  /** celebratory overshoot — use sparingly */
  bouncy: { type: "spring", stiffness: 460, damping: 17 },
} as const satisfies Record<string, Transition>;

export type SpringName = keyof typeof spring;

/** Build a tween transition from a duration tier + easing curve. */
export function tween(
  tier: DurationTier = "base",
  easing: EaseName = "outQuart",
): Transition {
  return { duration: duration[tier], ease: [...ease[easing]] };
}

/** Collapsed transition used when the user prefers reduced motion. */
export const INSTANT: Transition = { duration: 0 };

/**
 * Stagger variants for cascading a list of children in. Put `container` on the
 * wrapping element (with initial="hidden" animate="visible") and `item` on each
 * child. Read via useMotion().stagger so it flattens to an instant appear under
 * reduced motion.
 */
export const stagger: { container: Variants; item: Variants } = {
  container: {
    hidden: {},
    visible: { transition: { staggerChildren: 0.025, delayChildren: 0.02 } },
  },
  item: {
    hidden: { opacity: 0, y: 4 },
    visible: {
      opacity: 1,
      y: 0,
      transition: { duration: duration.quick, ease: [...ease.outQuart] },
    },
  },
};

/** Reduced-motion form of `stagger` — children appear at once, no offset. */
export const staggerInstant: { container: Variants; item: Variants } = {
  container: { hidden: {}, visible: {} },
  item: { hidden: { opacity: 1 }, visible: { opacity: 1 } },
};

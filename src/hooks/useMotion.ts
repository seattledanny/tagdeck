/**
 * useMotion — reduced-motion-aware accessor for the motion tokens.
 *
 * Wraps motion/React's `useReducedMotion()` so every consumer gets the right
 * transitions automatically: the canonical springs/tweens normally, or an
 * INSTANT (duration 0) collapse when the OS "reduce motion" setting is on.
 * This is the only sanctioned way to read motion tokens in components — never
 * hardcode stiffness/damping/duration inline. (Vault MASTER-SPEC §6.)
 *
 *     const m = useMotion();
 *     <motion.div transition={m.spring.smooth} />     // panel / drawer
 *     <motion.div transition={m.tween("quick")} />    // fade / color
 */
import { useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import {
  duration,
  ease,
  spring,
  tween,
  stagger,
  staggerInstant,
  INSTANT,
  type DurationTier,
  type EaseName,
  type SpringName,
} from "../lib/motion";

const INSTANT_SPRINGS: Record<SpringName, Transition> = {
  snappy: INSTANT,
  smooth: INSTANT,
  gentle: INSTANT,
  bouncy: INSTANT,
};

export function useMotion() {
  const reduce = !!useReducedMotion();
  return {
    /** True when the OS requests reduced motion. */
    reduce,
    /** Named spring presets (collapsed to INSTANT under reduced motion). */
    spring: reduce ? INSTANT_SPRINGS : spring,
    /** Tween builder (returns INSTANT under reduced motion). */
    tween: reduce
      ? (_tier?: DurationTier, _easing?: EaseName): Transition => INSTANT
      : tween,
    /** Raw duration tiers (seconds) for bespoke per-property transitions. */
    duration: reduce ? null : duration,
    ease,
    /** Stagger variants ({container,item}); flattened under reduced motion. */
    stagger: reduce ? staggerInstant : stagger,
  } as const;
}

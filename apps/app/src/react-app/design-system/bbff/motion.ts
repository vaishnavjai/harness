import { createElement, type ReactNode } from "react";
import { LayoutGroup, MotionConfig, useReducedMotion, type TargetAndTransition, type Transition } from "motion/react";

type Bezier = [number, number, number, number];

export const bbffMotion = {
  ease: {
    standard: [0.2, 0, 0, 1] as Bezier,
    decelerate: [0, 0, 0, 1] as Bezier,
    accelerate: [0.3, 0, 1, 1] as Bezier,
  },
  duration: { instant: 0.09, fast: 0.16, base: 0.24, slow: 0.4, hero: 0.7 },
  exitRatio: 0.7,
  reducedDuration: 0.12,
  spring: {
    ui: { type: "spring", stiffness: 420, damping: 36, mass: 0.9 },
    gentle: { type: "spring", stiffness: 260, damping: 30 },
  },
  stagger: { step: 0.04, maxRows: 8, labelSettle: 0.2 },
  tooltip: { delay: 400, groupTimeout: 400 },
  scrim: "rgba(0, 0, 0, 0.35)",
} as const;

export type BbffEase = keyof typeof bbffMotion.ease;
export type BbffDuration = keyof typeof bbffMotion.duration;

export function cubicBezier(ease: BbffEase): string {
  return `cubic-bezier(${bbffMotion.ease[ease].join(", ")})`;
}

export function milliseconds(duration: BbffDuration): string {
  return `${Math.round(bbffMotion.duration[duration] * 1000)}ms`;
}

type EnterSpec = { y?: number; scale?: number; blur?: number; delay?: number; duration?: BbffDuration; ease?: BbffEase; spring?: keyof typeof bbffMotion.spring };
type EnterProps = { initial: TargetAndTransition; animate: TargetAndTransition; transition: Transition };

export function enterProps({ y = 0, scale = 1, blur = 0, delay = 0, duration = "base", ease = "decelerate", spring }: EnterSpec, reduced: boolean): EnterProps {
  if (reduced) return { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: bbffMotion.reducedDuration, ease: bbffMotion.ease.standard } };
  const initial: TargetAndTransition = { opacity: 0 };
  const animate: TargetAndTransition = { opacity: 1 };
  if (y !== 0) { initial.y = y; animate.y = 0; }
  if (scale !== 1) { initial.scale = scale; animate.scale = 1; }
  if (blur !== 0) { initial.filter = `blur(${blur}px)`; animate.filter = "blur(0px)"; }
  const transition: Transition = spring
    ? { ...bbffMotion.spring[spring], delay, opacity: { duration: bbffMotion.duration.fast, delay } }
    : { duration: bbffMotion.duration[duration], ease: bbffMotion.ease[ease], delay };
  return { initial, animate, transition };
}

export function exitProps(duration: BbffDuration, reduced: boolean): { opacity: number; transition: Transition } {
  return { opacity: 0, transition: { duration: reduced ? bbffMotion.reducedDuration : bbffMotion.duration[duration] * bbffMotion.exitRatio, ease: bbffMotion.ease.accelerate } };
}

export function rowStagger(index: number, reduced: boolean): number {
  return reduced || index >= bbffMotion.stagger.maxRows ? 0 : index * bbffMotion.stagger.step;
}

export function useBbffReducedMotion(): boolean {
  return useReducedMotion() === true;
}

export function BbffMotionProvider({ children }: { children?: ReactNode }) {
  return createElement(MotionConfig, { reducedMotion: "user" }, createElement(LayoutGroup, { id: "bbff-shell" }, children));
}

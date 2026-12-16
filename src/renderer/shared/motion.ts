import type { TargetAndTransition, Transition, Variants } from 'motion/react';
import {motionMilliseconds} from './motion-input.ts';

/** CSS uses milliseconds; this explicit seconds mapping is checked by the contract test. */
export const motionDurationSeconds = {
  micro: 0.09,
  exit: 0.13,
  fast: 0.15,
  disclosure: 0.28,
  base: 0.22,
  overlay: 0.20,
  anchored: 0.28,
  modal: 0.36,
  drawer: 0.3,
  selection: 0.28,
  content: 0.3,
  icon: 0.14,
  removal: 0.13,
  error: 0.24,
  number: 0.18,
  reduced: 0.15
} as const;

export const motionEasing = {
  standard: [0.2, 0, 0, 1],
  'apple-out': [0.32, 0.72, 0, 1],
  rearrange: [0.42, 0, 0.58, 1],
  exit: [0.4, 0, 1, 1]
} as const;

const coordinate = (t: number, first: number, second: number): number =>
  3 * (1 - t) ** 2 * t * first + 3 * (1 - t) * t ** 2 * second + t ** 3;

/** Use the same curve as CSS even when edges or corner radii need independent samples. */
export function motionProgress(time: number): number {
  if (time <= 0 || time >= 1) return time;
  const [x1, y1, x2, y2] = motionEasing['apple-out'];
  let low = 0, high = 1;
  for (let step = 0; step < 14; step += 1) {
    const middle = (low + high) / 2;
    if (coordinate(middle, x1, x2) < time) low = middle;
    else high = middle;
  }
  return coordinate((low + high) / 2, y1, y2);
}

/** Short groups stagger individually. Long groups finish within the parent's clock. */
export function staggerDelay(index: number, budgetMs: number): number {
  return Math.min(index * 25, budgetMs);
}

export type MotionEvent =
  | 'feedback'
  | 'selection'
  | 'popover'
  | 'anchored'
  | 'modal'
  | 'drawer'
  | 'content-handoff'
  | 'list-small'
  | 'icon'
  | 'removal'
  | 'error'
  | 'number';

export type MotionPhase = 'enter' | 'exit';
export type MotionDirection = -1 | 0 | 1;
// Motion 14.14 reads this at runtime but omits it from React's Transition type.
export type EffectiveMotionTransition = Transition & { reduceMotion: boolean };

/** Presentation only: input, request identity, focus and presence stay with the owner. */
export const motionTransitions = {
  feedback: { duration: motionDurationSeconds.fast, ease: motionEasing.standard },
  selection: { type: 'spring', bounce: 0, duration: motionDurationSeconds.selection },
  popover: { type: 'spring', bounce: 0, duration: motionDurationSeconds.overlay },
  anchored: { type: 'tween', duration: motionDurationSeconds.anchored, ease: motionEasing['apple-out'] },
  modal: { type: 'tween', duration: motionDurationSeconds.modal, ease: motionEasing['apple-out'] },
  drawer: { type: 'tween', duration: motionDurationSeconds.drawer, ease: motionEasing['apple-out'] },
  'content-handoff': { duration: motionDurationSeconds.content, ease: motionEasing['apple-out'] },
  'list-small': { duration: motionDurationSeconds.base, ease: motionEasing['apple-out'] },
  icon: { type: 'spring', bounce: 0, duration: motionDurationSeconds.icon },
  removal: { duration: motionDurationSeconds.removal, ease: motionEasing.exit },
  error: { duration: motionDurationSeconds.error, ease: motionEasing.standard },
  number: { duration: motionDurationSeconds.number, ease: motionEasing.standard }
} satisfies Record<MotionEvent, Transition>;

/** Explicit reduceMotion also updates already-mounted Motion visual elements. */
export function getMotionTransition(
  event: MotionEvent,
  reduced: boolean,
  phase: MotionPhase = 'enter'
): EffectiveMotionTransition {
  if (reduced) {
    return { type: 'tween', duration: motionDurationSeconds.reduced, ease: motionEasing.standard, reduceMotion: true };
  }
  if (phase === 'exit' && !['anchored', 'modal', 'drawer'].includes(event)) {
    return {
      type: 'tween',
      duration: motionMilliseconds(motionDurationSeconds.exit) / 1000,
      ease: motionEasing.exit,
      reduceMotion: false
    };
  }
  const transition = motionTransitions[event];
  return { ...transition, duration: motionMilliseconds(transition.duration) / 1000, reduceMotion: false };
}

/** Neutral transform values reset an in-flight animation when the preference changes. */
export function getMotionVariants(
  event: MotionEvent,
  reduced: boolean,
  direction: MotionDirection = 0
): Variants {
  let initial: TargetAndTransition = { opacity: 0 };
  let animate: TargetAndTransition = { opacity: 1 };
  let exit: TargetAndTransition = { opacity: 0 };
  if (reduced) {
    const neutral = { x: 0, y: 0, scale: 1, rotate: 0 };
    initial = { ...initial, ...neutral };
    animate = { ...animate, ...neutral };
    exit = { ...exit, ...neutral };
  } else {
    switch (event) {
      case 'popover':
        initial = { opacity: 0, y: 4, scale: 0.97 };
        animate = { opacity: 1, y: 0, scale: 1 };
        exit = { ...initial };
        break;
      case 'content-handoff':
      case 'number':
        initial = { opacity: 0, y: direction * 4 };
        animate = { opacity: 1, y: 0 };
        exit = { opacity: 0, y: direction * -4 };
        break;
      case 'list-small':
        initial = { opacity: 0, y: 4 };
        animate = { opacity: 1, y: 0 };
        exit = { opacity: 0, y: -4 };
        break;
      case 'icon':
        initial = { opacity: 0, scale: 0.72 };
        animate = { opacity: 1, scale: 1 };
        exit = { ...initial };
        break;
      case 'removal':
        initial = { opacity: 1, scale: 1 };
        animate = { ...initial };
        exit = { opacity: 0, scale: 0.97 };
        break;
      case 'error':
        initial = { opacity: 1, x: 0 };
        animate = { opacity: 1, x: [0, -3, 3, -2, 2, 0] };
        exit = { opacity: 0, x: 0 };
        break;
      case 'feedback':
      case 'selection':
      case 'anchored':
      case 'modal':
      case 'drawer':
        break;
    }
  }
  return {
    initial,
    animate: { ...animate, transition: getMotionTransition(event, reduced) },
    exit: { ...exit, transition: getMotionTransition(event, reduced, 'exit') }
  };
}

/** Backdrops follow their surface's lifetime without adding positional motion. */
export function getScrimVariants(event: 'anchored' | 'modal' | 'drawer', reduced: boolean): Variants {
  return {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: getMotionTransition(event, reduced) },
    exit: { opacity: 0, transition: getMotionTransition(event, reduced, 'exit') }
  };
}

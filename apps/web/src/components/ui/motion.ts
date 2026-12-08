'use client';

import { animate, useReducedMotion } from 'framer-motion';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

/** Motion tokens in seconds; the CSS twins live in globals.css (`--motion-*`, `--ease-*`). */
export const MOTION = { fast: 0.12, base: 0.2, slow: 0.32, countUp: 0.32 } as const;
export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
export const EASE_IN = [0.7, 0, 0.84, 0] as const;

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const subscribeToHydration = () => () => {};

/**
 * Counts a KPI figure up from its previous value (0 on first mount) in MOTION.countUp. Server rendering and
 * hydration preserve the final figure, as does reduced motion.
 */
export function useCountUp(value: number): number {
  const reduce = useReducedMotion();
  const client = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false
  );
  const canAnimate = client && reduce === false;
  const [shown, setShown] = useState(canAnimate ? 0 : value);
  const painted = useRef(shown);

  useIsoLayoutEffect(() => {
    const paint = (next: number) => {
      painted.current = next;
      setShown(next);
    };
    if (!canAnimate || painted.current === value) {
      paint(value);
      return;
    }
    const controls = animate(painted.current, value, {
      duration: MOTION.countUp,
      ease: EASE_OUT,
      onUpdate: (latest) => paint(Math.round(latest)),
      onComplete: () => paint(value),
    });
    return () => controls.stop();
  }, [value, canAnimate]);

  return canAnimate ? shown : value;
}

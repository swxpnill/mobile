import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * The last setting read on this phone. A component that mounts later (the next step of a flow)
 * starts from it instead of "off", so it does not animate once before the setting arrives.
 */
let lastKnown = false;

/** The phone's "Remove animations" setting, kept current (F5 Ruling 14). */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(lastKnown);
  useEffect(() => {
    let alive = true;
    const update = (on: boolean) => {
      lastKnown = on;
      if (alive) setReduce(on);
    };
    AccessibilityInfo.isReduceMotionEnabled()
      .then(update)
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', update);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

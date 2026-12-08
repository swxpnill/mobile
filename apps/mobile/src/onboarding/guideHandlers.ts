import { useSyncExternalStore } from 'react';

/**
 * What the guide layer calls on the form it is guiding (TON-62 PR 3b). The layer sits above every
 * screen, so the guided form registers its handlers here (through `useGuidedForm`) instead of
 * passing them down. The layer subscribes, so a form that registers after the layer rendered
 * (forms register in an effect) still gets its Skip button.
 */
export interface GuideHandlers {
  /** The form's own submit: Save & continue on the last card. */
  save(): void | Promise<void>;
  /** Skip this step (skippable steps only). */
  skip?(): void | Promise<void>;
}

let current: GuideHandlers | null = null;
const listeners = new Set<() => void>();

export function setGuideHandlers(h: GuideHandlers | null): void {
  if (h === current) return;
  current = h;
  listeners.forEach((l) => l());
}

export function getGuideHandlers(): GuideHandlers | null {
  return current;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** The current handlers, re-rendering when a form registers or leaves. */
export function useGuideHandlers(): GuideHandlers | null {
  return useSyncExternalStore(subscribe, getGuideHandlers, getGuideHandlers);
}

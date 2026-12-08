/**
 * What the guide layer calls on the form it is guiding (TON-62 PR 3b). The layer sits above every
 * screen, so the guided form registers its handlers here (through `useGuidedForm`) instead of
 * passing them down.
 */
export interface GuideHandlers {
  /** The form's own submit: Save & continue on the last card. */
  save(): void | Promise<void>;
  /** Skip this step (skippable steps only). */
  skip?(): void | Promise<void>;
}

let current: GuideHandlers | null = null;

export function setGuideHandlers(h: GuideHandlers | null): void {
  current = h;
}

export function getGuideHandlers(): GuideHandlers | null {
  return current;
}

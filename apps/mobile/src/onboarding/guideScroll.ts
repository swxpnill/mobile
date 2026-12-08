/**
 * The scroll view a guide may move (TON-62 PR 3b). Every scrolling `Screen` registers itself; the
 * most recently mounted one still mounted is the screen on top (the guided form).
 */
export interface GuideScroller {
  /** Scrolls the content by `dy` (positive: content moves up). */
  scrollBy(dy: number): void;
  /** The scroll view's visible part in window coordinates; null before it has been measured. */
  viewport(): { top: number; bottom: number } | null;
}

let stack: GuideScroller[] = [];

/** Registers a scroll view; returns the function that removes it. */
export function registerGuideScroll(s: GuideScroller): () => void {
  stack.push(s);
  return () => {
    stack = stack.filter((x) => x !== s);
  };
}

export function currentGuideScroll(): GuideScroller | null {
  return stack.at(-1) ?? null;
}

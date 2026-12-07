import { useSession } from '../session';

let held: { url: string; open: (url: string) => void } | null = null;

/**
 * Opens a deep link (a tapped notification) now, or, while Tonnage is locked, right after the
 * unlock. Only the newest link waits.
 */
export function openWhenUnlocked(url: string, open: (url: string) => void): void {
  if (useSession.getState().status !== 'locked') {
    open(url);
    return;
  }
  held = { url, open };
}

useSession.subscribe((s, prev) => {
  if (prev.status === 'locked' && s.status !== 'locked' && held) {
    const h = held;
    held = null;
    if (s.status === 'signedIn' || s.status === 'person') h.open(h.url);
  }
});

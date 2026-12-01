/**
 * The seam to the outbox worker (B4 Ruling 4). `deliver` registers `kickOutbox` after commit; the
 * worker (Task 8) installs the real kicker, so until then, and whenever `WORKER=off`, it does nothing.
 */
let kicker: (() => void) | null = null;

export function setOutboxKicker(fn: (() => void) | null): void {
  kicker = fn;
}

export function kickOutbox(): void {
  kicker?.();
}

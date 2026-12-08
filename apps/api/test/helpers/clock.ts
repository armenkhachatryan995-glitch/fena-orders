/** Everything jest can fake except `Date`: timers stay real so Prisma, Redis and HTTP keep working. */
const KEEP_REAL = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
] as const;

/**
 * Makes this process believe it is `offsetMs` later (or earlier, when negative)
 * than it is: both `Date.now()` and `new Date()` are shifted, and stand still
 * at that moment. The database keeps its own clock, so this is clock skew
 * between an API or worker instance and the database. Always pair it with
 * `restoreAppClock()` in `afterEach`.
 */
export function shiftAppClock(offsetMs: number): void {
  jest.useFakeTimers({ doNotFake: [...KEEP_REAL], now: Date.now() + offsetMs });
}

export function restoreAppClock(): void {
  jest.useRealTimers();
}

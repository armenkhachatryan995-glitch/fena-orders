import { createHook } from 'node:async_hooks';

interface TimerLike {
  hasRef(): boolean;
  /**
   * Node sets this on a Timeout the moment it is cleared, and right after the
   * callback of a one-shot timer has run. Not public API, but it is the only
   * synchronous signal: see `alive()`.
   */
  _destroyed?: boolean;
}

/**
 * Watches the timers (setTimeout and setInterval) created from now on.
 * `alive()` counts those that have neither fired nor been cleared and that
 * would keep the process running (`hasRef`). A component that stopped cleanly
 * leaves none, so a test can wait for `alive()` to reach 0 instead of
 * sleeping or comparing process-wide timer counts. Always call `stop()`.
 */
export function trackTimers(): { alive: () => number; stop: () => void } {
  const timers = new Map<number, TimerLike>();
  const hook = createHook({
    init(asyncId, type, _triggerAsyncId, resource) {
      if (type === 'Timeout') timers.set(asyncId, resource as unknown as TimerLike);
    },
    // Only keeps the map small. It cannot be what decides `alive()`: Node
    // delivers `destroy` later, from its own queue, not when the timer ends.
    destroy(asyncId) {
      timers.delete(asyncId);
    },
  }).enable();

  return {
    // `_destroyed` and not the `destroy` hook, because whoever polls this
    // with `waitFor` sleeps on a timer between polls. That timer has fired
    // when the next poll runs, but its `destroy` has not arrived yet: counted
    // by the hook alone, the poller's own timer would keep the count above 0
    // on every poll but the first. test/helpers/timers.int-spec.ts fails if a
    // Node version ever drops the field.
    alive: () => [...timers.values()].filter((timer) => !timer._destroyed && timer.hasRef()).length,
    stop: () => {
      hook.disable();
      timers.clear();
    },
  };
}

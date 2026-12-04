import { createHook } from 'node:async_hooks';

interface TimerLike {
  hasRef(): boolean;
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
    destroy(asyncId) {
      timers.delete(asyncId);
    },
  }).enable();

  return {
    alive: () => [...timers.values()].filter((timer) => timer.hasRef()).length,
    stop: () => {
      hook.disable();
      timers.clear();
    },
  };
}

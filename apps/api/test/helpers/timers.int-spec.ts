import { waitFor } from './queues';
import { trackTimers } from './timers';

describe('trackTimers', () => {
  it('reaches 0 once the watched timer has fired, while being polled with waitFor', async () => {
    const timers = trackTimers();
    try {
      setTimeout(() => undefined, 100);
      expect(timers.alive()).toBe(1);

      // `waitFor` sleeps on a timer of its own between polls. That timer has
      // fired by the time of the next poll and must not be counted, or the
      // count could never reach 0 after the first poll.
      await waitFor(
        async () => (timers.alive() === 0 ? true : undefined),
        2_000,
        'the 100 ms timer to end',
      );
    } finally {
      timers.stop();
    }
  });

  it('counts an interval until it is cleared, and never a timer without a ref', async () => {
    const timers = trackTimers();
    const interval = setInterval(() => undefined, 10);
    const unrefd = setTimeout(() => undefined, 60_000).unref();
    try {
      // Let the interval fire a few times: firing does not end an interval.
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(timers.alive()).toBe(1);

      clearInterval(interval);
      expect(timers.alive()).toBe(0);
    } finally {
      clearInterval(interval);
      clearTimeout(unrefd);
      timers.stop();
    }
  });
});

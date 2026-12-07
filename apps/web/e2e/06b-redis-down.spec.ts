import { expect, test } from '@playwright/test';
import {
  addToBasket,
  confirmationEmail,
  goToCheckout,
  payAndSucceed,
  placeOrder,
  showInMailpit,
  signIn,
} from './support/app';
import { caption, linger, spotlight } from './support/caption';
import { compose, skipUnlessComposeControl } from './support/compose';

// Waits for retries, restarts or a refund: three times the usual time limit.
test.slow();

test(
  'with Redis stopped orders are still placed and paid, and the queued work resumes',
  {
    annotation: {
      type: 'video',
      description:
        'Resilience, part 2: Redis (the queue) is stopped. The System page says Redis is ' +
        'unavailable. Dmitri still orders and pays at once, because the API writes the event ' +
        'to the outbox table in Postgres, not to Redis. Redis is started again, the relay ' +
        'empties the outbox and the confirmation email arrives.',
    },
  },
  async ({ page, request }) => {
    skipUnlessComposeControl();
    await signIn(page, 'dmitri@example.test');

    await caption(page, 'Step 1: stopping Redis, the queue (docker compose stop redis)', 500);
    compose('stop', 'redis');
    try {
      await page
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: 'System' })
        .click();
      const redisDown = page.getByText(/Redis did not answer/);
      await expect(redisDown).toBeVisible({ timeout: 30_000 });
      await spotlight(redisDown);
      await caption(page, 'The System page: Redis did not answer, queue jobs cannot be listed');

      await caption(page, 'Step 2: Dmitri orders and pays while Redis is down');
      await page
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: 'Shop' })
        .click();
      await addToBasket(page, 'Wireless Headphones');
      await goToCheckout(page);
      const orderId = await placeOrder(page);
      await payAndSucceed(page);
      await expect(page.getByRole('region', { name: 'Status' })).toContainText('Confirmed');
      const emailState = page.getByRole('region', { name: 'Confirmation email' });
      await spotlight(emailState);
      await caption(page, 'Placed and paid at once: the API never waits for Redis');

      await page
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: 'System' })
        .click();
      const outbox = page.getByRole('region', { name: 'Outbox' });
      const event = outbox
        .getByRole('row')
        .filter({ hasText: orderId })
        .filter({ hasText: 'Waiting' });
      await expect(event.first()).toBeVisible({ timeout: 30_000 });
      await spotlight(event.first());
      await caption(page, 'Step 3: the events wait in the outbox table (Postgres) for Redis');

      await caption(page, 'Step 4: starting Redis again (docker compose start redis)', 500);
      compose('start', 'redis');
      await expect(redisDown).toHaveCount(0, { timeout: 60_000 });
      await expect(outbox.getByRole('definition').first()).toHaveText('0', { timeout: 60_000 });
      await spotlight(outbox);
      await caption(page, 'Redis is back: the relay published the waiting events, none is left');

      await page.goto(`/orders/${orderId}`);
      await expect(emailState).toContainText('Sent', { timeout: 60_000 });
      await spotlight(emailState);
      const message = await confirmationEmail(request, orderId, 30_000);
      await caption(page, 'Step 5: the confirmation email was sent');
      await showInMailpit(page, message);
      await caption(page, 'and it is in Mailpit: nothing was lost');
      await linger(page);
    } finally {
      compose('start', 'redis');
    }
  },
);

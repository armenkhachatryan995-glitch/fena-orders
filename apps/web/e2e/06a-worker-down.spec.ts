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
  'with the worker stopped a payment still succeeds, and the email follows when it is back',
  {
    annotation: {
      type: 'video',
      description:
        'Resilience, part 1: the background worker is stopped (docker compose stop worker). ' +
        'Emma orders and pays: the payment is answered at once and the order is Paid, the ' +
        'email is "Sending" and its event waits in the outbox. The worker is started again ' +
        'and the email is sent by itself: nothing was lost.',
    },
  },
  async ({ page, request }) => {
    skipUnlessComposeControl();
    await signIn(page, 'emma@example.test');

    await caption(page, 'Step 1: stopping the worker container (docker compose stop worker)', 500);
    compose('stop', 'worker');
    try {
      await caption(page, 'The worker is down. Emma orders a desk lamp');
      await addToBasket(page, 'Desk Lamp');
      await goToCheckout(page);
      const orderId = await placeOrder(page);

      await caption(page, 'Step 2: pay: the API answers at once, it does not need the worker');
      await payAndSucceed(page);
      await expect(page.getByRole('region', { name: 'Status' })).toContainText('Confirmed');
      const emailState = page.getByRole('region', { name: 'Confirmation email' });
      await expect(emailState).toContainText('Sending');
      await spotlight(emailState);
      await caption(page, 'Paid and Confirmed; the email is pending because nobody sends it yet');

      await page
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: 'System' })
        .click();
      const waiting = page.getByRole('region', { name: 'Outbox' }).getByRole('definition').first();
      await expect(waiting).not.toHaveText('0');
      const event = page
        .getByRole('region', { name: 'Outbox' })
        .getByRole('row')
        .filter({ hasText: orderId })
        .filter({ hasText: 'Waiting' });
      await expect(event.first()).toBeVisible();
      await spotlight(event.first());
      await caption(page, 'Step 3: the System page: the "order paid" event waits in the outbox');

      await caption(page, 'Step 4: starting the worker again (docker compose start worker)', 500);
      compose('start', 'worker');

      await page.goto(`/orders/${orderId}`);
      await expect(emailState).toContainText('Sent', { timeout: 60_000 });
      await spotlight(emailState);
      await caption(page, 'The worker picked up the waiting event and the email is Sent');

      const message = await confirmationEmail(request, orderId);
      await showInMailpit(page, message);
      await caption(page, 'Step 5: the confirmation in Mailpit: nothing was lost');
      await linger(page);
    } finally {
      compose('start', 'worker');
    }
  },
);

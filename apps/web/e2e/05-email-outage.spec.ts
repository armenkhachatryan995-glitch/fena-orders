import { expect, test } from '@playwright/test';
import {
  addToBasket,
  confirmationEmail,
  goToCheckout,
  payAndSucceed,
  placeOrder,
  setEmailFailure,
  showInMailpit,
  signIn,
} from './support/app';
import { caption, linger, spotlight } from './support/caption';

/**
 * The email provider is down: payments are not affected, the worker retries
 * with backoff and then gives up, and the email is sent after a manual retry
 * once the provider is back. Uses the System page's failure switch.
 *
 * Five attempts with a backoff of EMAIL_BACKOFF_MS doubling each time: about
 * 30 seconds with the default 2000 ms (`npm run e2e`), about 15 with the
 * 1000 ms that `npm run e2e:video` starts its stack with.
 */
// Waits for retries, restarts or a refund: three times the usual time limit.
test.slow();

test.afterEach(async ({ request }) => {
  // The switch is global: never leave it on for the specs that follow.
  await setEmailFailure(request, false);
});

test(
  'an email outage delays the confirmation but not the payment, and a retry delivers it',
  {
    annotation: {
      type: 'video',
      description:
        'Email outage and recovery from the System page. Email sending is made to fail on ' +
        'purpose; Emma pays an order and it is Paid at once while the email is "Sending". On the ' +
        'System page the attempts go up with backoff until the email is "Not sent". The switch ' +
        'is turned off, Retry is clicked, and the email is Sent and present in Mailpit.',
    },
  },
  async ({ page, request }) => {
    await signIn(page, 'emma@example.test');

    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'System' })
      .click();
    await expect(page.getByRole('heading', { name: 'System', level: 1 })).toBeVisible();
    const failSwitch = page.getByRole('switch', { name: /Make email sending fail on purpose/ });
    await expect(failSwitch).not.toBeChecked();
    await caption(page, 'Step 1: on the System page, make email sending fail on purpose');
    await (await spotlight(failSwitch)).click();
    await expect(failSwitch).toBeChecked();
    await expect(page.getByText(/ON: every send fails/)).toBeVisible();
    await caption(page, 'The email provider is now "down": every send fails');

    await caption(page, 'Step 2: Emma buys headphones and pays');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Shop' })
      .click();
    await addToBasket(page, 'Wireless Headphones');
    await goToCheckout(page);
    const orderId = await placeOrder(page);
    const shortId = orderId.slice(0, 8);
    await payAndSucceed(page);
    const emailState = page.getByRole('region', { name: 'Confirmation email' });
    await expect(emailState).toContainText('Sending');
    await spotlight(emailState);
    await caption(page, 'The payment succeeds at once; the email is still "Sending"');

    await caption(page, 'Step 3: the System page shows the worker retrying with backoff');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'System' })
      .click();
    const row = page
      .getByRole('region', { name: 'Confirmation emails' })
      .getByRole('row')
      .filter({ hasText: shortId });
    await expect(row).toBeVisible();
    await spotlight(row);
    const emailStatus = row.getByRole('cell').nth(2);
    const attempts = row.getByRole('cell').nth(3);
    await expect(attempts).toHaveText(/^[2-5]$/, { timeout: 30_000 });
    await caption(page, 'Attempts go up; each failure waits twice as long as the one before');
    await expect(emailStatus).toHaveText('Not sent', { timeout: 90_000 });
    await expect(attempts).toHaveText('5');
    await spotlight(row);
    await caption(page, 'After 5 attempts the email is "Not sent". The payment was never affected');

    await caption(page, 'Step 4: the provider is back: switch the failure off');
    await (await spotlight(failSwitch)).click();
    await expect(failSwitch).not.toBeChecked();
    await expect(page.getByText(/OFF: emails are delivered to Mailpit/)).toBeVisible();

    await caption(page, 'Step 5: click Retry on the email');
    await (
      await spotlight(row.getByRole('button', { name: `Retry email for order ${shortId}` }))
    ).click();
    await expect(page.getByRole('status').filter({ hasText: 'queued again' })).toBeVisible();
    await expect(emailStatus).toHaveText('Sent', { timeout: 30_000 });
    await spotlight(row);
    await caption(page, 'The email is Sent');

    const message = await confirmationEmail(request, orderId);
    expect(message.To.map((to) => to.Address)).toEqual(['emma@example.test']);
    await showInMailpit(page, message);
    await caption(page, 'Step 6: and it is in Mailpit, exactly once');
    await linger(page, 1500);
  },
);

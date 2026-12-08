import { expect, test } from '@playwright/test';
import {
  addToBasket,
  amount,
  confirmationEmail,
  goToCheckout,
  MAILPIT_URL,
  placeOrder,
  showInMailpit,
  signIn,
} from './support/app';
import { caption, linger, spotlight } from './support/caption';

/**
 * The order lifecycle through the real system: browser, nginx, API, Postgres,
 * outbox, Redis, worker and SMTP (Mailpit).
 *
 * Elements are found the way a person or a screen reader finds them (role and
 * accessible name), so these tests also fail when a button loses its label.
 * Nothing sleeps: every wait is a wait for something to appear on the page or
 * in the inbox. (The pauses of video mode, in support/caption.ts, are the
 * only exception and do nothing in a normal run.)
 *
 * Amounts are never typed in here. The total the checkout shows is read from
 * the page and must be the total on the order and in the email.
 */

test(
  'an order is placed with a coupon, paid on the second try, confirmed by email and refunded',
  {
    annotation: {
      type: 'video',
      description:
        'The whole happy path with its detours: Alice orders a furniture item and an ' +
        'uncategorised one with the SOFA20 coupon (20% off furniture only), sees the ' +
        'server-calculated breakdown, places the order, a simulated payment fails and the order ' +
        'stays payable, the second payment succeeds, the confirmation email arrives in Mailpit ' +
        'with the same total, and a two-click refund cancels the order.',
    },
  },
  async ({ page, request }) => {
    await signIn(page, 'alice@example.test');
    await caption(page, 'Step 1: Alice (UK, pounds) sees prices in GBP excl. VAT');

    // One furniture product and one without a category: SOFA20 (20% off
    // furniture) must discount the first and leave the second alone.
    await caption(page, 'Step 2: add a furniture item and an item with no category to the basket');
    await addToBasket(page, 'Oak Dining Table');
    await addToBasket(page, 'Desk Lamp');
    await goToCheckout(page);

    const coupon = page.getByRole('radio', { name: /SOFA20/ });
    // SOFA20 can be used once and a refund does not give it back, so this test
    // needs a freshly seeded database. `npm run e2e` provides one.
    await expect(
      coupon,
      'SOFA20 is not usable: run against a freshly seeded database (npm run e2e)',
    ).toBeEnabled();
    await caption(page, 'Step 3: choose SOFA20 (20% off furniture): only the table is discounted');
    await (await spotlight(coupon)).check();

    const summary = page.getByRole('region', { name: 'Summary' });
    await expect(amount(summary, /Discount.*SOFA20/)).toHaveText(/^-£\d/);
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
    const quotedTotal = await amount(summary, /^Total$/).innerText();
    expect(quotedTotal).toMatch(/^£\d+\.\d{2}$/);
    await spotlight(summary);
    await caption(
      page,
      `The server prices the basket: subtotal, discount, UK VAT 20%, total ${quotedTotal}`,
    );

    await caption(page, 'Step 4: place the order: the items are held while it waits for payment');
    const orderId = await placeOrder(page);
    const status = page.getByRole('region', { name: 'Status' });
    const price = page.getByRole('region', { name: 'Price' });
    const payAndSucceed = page.getByRole('button', { name: 'Pay (simulate success)' });
    const payAndFail = page.getByRole('button', { name: 'Pay (simulate failure)' });

    // The order holds the price that was quoted.
    await expect(amount(price, /^Total$/)).toHaveText(quotedTotal);
    await expect(amount(price, /Discount.*SOFA20/)).toHaveText(/^-£\d/);
    await expect(status).toContainText('Awaiting payment');
    await caption(page, 'The order keeps the quoted price and shows the time left to pay');

    // A failed payment is reported, and the order can still be paid.
    await caption(page, 'Step 5: pay with simulated failure: the order stays payable');
    await (await spotlight(payAndFail)).click();
    await expect(page.getByRole('alert')).toContainText('Payment failed');
    await expect(status).toContainText('Awaiting payment');
    await expect(payAndSucceed).toBeEnabled();
    await caption(page, 'The failed attempt is recorded; the order is still Awaiting payment');

    await caption(page, 'Step 6: pay again, this time with success');
    await (await spotlight(payAndSucceed)).click();
    await expect(page.getByRole('status')).toContainText('Paid');
    await expect(status).toContainText('Confirmed');
    await expect(payAndSucceed).toHaveCount(0);
    await caption(page, 'Paid and Confirmed. The worker now sends the confirmation email');

    // The confirmation email: exactly one, to Alice, with the same total.
    // It is sent by the worker after the payment, so poll the inbox for it.
    const message = await confirmationEmail(request, orderId);
    expect(message.To.map((to) => to.Address)).toEqual(['alice@example.test']);
    expect(message.Subject).toContain(orderId.slice(0, 8).toUpperCase());
    const body = await request.get(`${MAILPIT_URL}/api/v1/message/${message.ID}`);
    expect(((await body.json()) as { Text: string }).Text).toContain(`Total: ${quotedTotal}`);
    // The page learns about the email by polling the order.
    await expect(page.getByRole('region', { name: 'Confirmation email' })).toContainText('Sent');
    await spotlight(page.getByRole('region', { name: 'Confirmation email' }));
    await caption(page, 'Step 7: the order page shows the email as Sent');

    const orderUrl = page.url();
    await showInMailpit(page, message);
    await caption(page, `Step 8: the email in Mailpit: one message to Alice, total ${quotedTotal}`);
    await linger(page, 1500);
    await page.goto(orderUrl);
    await expect(status).toContainText('Confirmed');

    // A refund needs a second, explicit click.
    await caption(page, 'Step 9: request a refund: it needs a second, explicit click');
    await (await spotlight(page.getByRole('button', { name: 'Request refund' }))).click();
    const yes = page
      .getByRole('group', { name: 'Confirm refund' })
      .getByRole('button', { name: 'Yes, refund' });
    await caption(page, 'Confirm: refund the full amount and cancel the order');
    await (await spotlight(yes)).click();
    await caption(page, 'The simulated provider takes about 3 seconds; the page follows by itself');
    // The simulated provider takes a few seconds; the page follows by itself.
    await expect(status).toContainText('Refunded', { timeout: 30_000 });
    await expect(status).toContainText('Cancelled');
    await expect(amount(price, /^Total$/)).toHaveText(quotedTotal);
    await expect(page.getByRole('region', { name: 'Refund' })).toContainText(quotedTotal);
    await expect(page.getByText('There are no actions for this order.')).toBeVisible();
    await caption(page, 'Refunded and Cancelled; no actions are left for this order');

    await caption(page, 'Step 10: My orders lists the order as Cancelled / Refunded');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'My orders' })
      .click();
    const row = page.getByRole('row').filter({ hasText: orderId.slice(0, 8) });
    await expect(row).toContainText('Refunded');
    await expect(row).toContainText(quotedTotal);
    await spotlight(row);
    await linger(page, 2000);
  },
);

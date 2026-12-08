import { expect, test } from '@playwright/test';
import { API_URL, addToBasket, goToCheckout, placeOrder, signIn } from './support/app';
import { caption, spotlight } from './support/caption';

/** The longest payment window this test is willing to sit through. */
const LONGEST_EXPIRY_WAIT_SECONDS = 60;

test(
  'an order that is not paid in time expires by itself',
  {
    annotation: {
      type: 'video',
      description:
        'Expiry needs no customer action. Brian places an order and never pays; the e2e stack ' +
        'holds orders for 20 seconds. The countdown runs out, the worker expires the order, and ' +
        'the open page notices by itself: Cancelled / Expired, nothing charged, no buttons left.',
    },
  },
  async ({ page, request }) => {
    // A different customer and product than the lifecycle test, so neither
    // test depends on what the other left behind.
    await signIn(page, 'brian@example.test');
    await caption(page, 'Step 1: Brian (Ireland, euros) adds a USB-C cable and goes to checkout');
    await addToBasket(page, 'USB-C Cable 2m');
    await goToCheckout(page);
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
    await caption(page, 'Step 2: place the order and then do nothing at all');
    const orderId = await placeOrder(page);

    // How long orders are held is a setting of the server (ORDER_EXPIRY_SECONDS),
    // and the server says how long this one has left. With the default of ten
    // minutes there is nothing sensible to wait for: say so instead of failing.
    const order = (await (await request.get(`${API_URL}/orders/${orderId}`)).json()) as {
      secondsUntilExpiry: number;
    };
    test.skip(
      order.secondsUntilExpiry > LONGEST_EXPIRY_WAIT_SECONDS,
      `This stack holds orders for ${order.secondsUntilExpiry}s. The expiry test needs ` +
        `ORDER_EXPIRY_SECONDS of ${LONGEST_EXPIRY_WAIT_SECONDS} or less: use \`npm run e2e\`.`,
    );
    test.setTimeout((order.secondsUntilExpiry + 90) * 1000);

    const status = page.getByRole('region', { name: 'Status' });
    await expect(status).toContainText('Awaiting payment');
    await expect(page.getByRole('timer')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Pay/ })).toHaveCount(2);
    await spotlight(page.getByRole('timer'));
    await caption(
      page,
      `Step 3: the payment window on this stack is 20 s; no clicks from here on`,
      0,
    );

    // No click from here on: the worker expires the order and the page notices.
    await expect(page.getByRole('status')).toContainText('not paid in time', {
      timeout: (order.secondsUntilExpiry + 30) * 1000,
    });
    await expect(status).toContainText('Cancelled');
    await expect(status).toContainText('Expired');
    await expect(page.getByRole('button', { name: /^Pay/ })).toHaveCount(0);
    await expect(page.getByText('There are no actions for this order.')).toBeVisible();
    await caption(page, 'Step 4: the worker expired it: Cancelled / Expired, nothing was charged');
    await caption(page, 'The held stock is released and the pay buttons are gone');
  },
);

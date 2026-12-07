import { expect, test } from '@playwright/test';
import {
  addToBasket,
  amount,
  goToCheckout,
  payAndSucceed,
  placeOrder,
  signIn,
} from './support/app';
import { VIDEO, caption, linger, spotlight } from './support/caption';

const PHONE = { width: 375, height: 812 };

// An iPhone-sized screen in Chromium (the WebKit device presets would need a
// second browser): small viewport, touch, mobile meta viewport.
test.use({
  viewport: PHONE,
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  ...(VIDEO ? { video: { mode: 'on', size: PHONE } } : {}),
});

test(
  'the shop, checkout, order and orders list work on a phone-sized screen',
  {
    annotation: {
      type: 'video',
      description:
        'The responsive layout at 375 x 812 (iPhone size). Chloe (UK delivery, euro prices) ' +
        'goes through the shop, the basket below the products, checkout with her HALF5 ' +
        'coupon (5.5% off everything), the order page with its stacked sections, pays, and ' +
        'opens My orders, where the table becomes one card per order.',
    },
  },
  async ({ page }) => {
    await signIn(page, 'chloe@example.test');
    await caption(page, 'Step 1: the shop on a phone: one product per row');
    await expect(page.getByText(/prices in EUR, VAT 20%/)).toBeVisible();

    await caption(page, 'Step 2: add a desk lamp; the basket is below the products');
    await addToBasket(page, 'Desk Lamp');
    await spotlight(page.getByRole('complementary', { name: 'Basket' }));
    await linger(page);
    await goToCheckout(page);

    await caption(page, 'Step 3: checkout: basket, coupon and summary stacked');
    await (await spotlight(page.getByRole('radio', { name: /HALF5/ }))).check();
    const summary = page.getByRole('region', { name: 'Summary' });
    await expect(amount(summary, /Discount.*HALF5/)).toHaveText(/^-€\d/);
    await spotlight(summary);
    await caption(page, 'HALF5: 5.5% off everything, UK VAT 20% on euro prices');

    await placeOrder(page);
    await caption(page, 'Step 4: the order page: status, countdown and the pay buttons');
    await payAndSucceed(page);
    await expect(page.getByRole('region', { name: 'Status' })).toContainText('Confirmed');
    await caption(page, 'Paid');
    await spotlight(page.getByRole('region', { name: 'Price' }));
    await linger(page);

    await caption(page, 'Step 5: My orders: on a phone each order is a card');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'My orders' })
      .click();
    await expect(page.getByRole('heading', { name: 'My orders', level: 1 })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Paid' }).first()).toBeVisible();
    await linger(page, 2500);
  },
);

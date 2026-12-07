import { expect, test } from '@playwright/test';
import {
  addToBasket,
  amount,
  goToCheckout,
  placeOrder,
  productCard,
  signIn,
  switchCustomer,
} from './support/app';
import { caption, linger, spotlight } from './support/caption';

/**
 * The rules a customer can run into, each shown where it happens: an unknown
 * email, products that cannot be ordered (wrong currency, sold out), one that
 * can (backorder), coupons that cannot be used, and the Irish VAT rate.
 *
 * Nothing here uses up data another spec needs: the only order placed is for
 * the backorder bookshelf, which has no stock limit, and no coupon is used.
 */
test(
  'unknown customers, unavailable products and unusable coupons are explained',
  {
    annotation: {
      type: 'video',
      description:
        'Validation and business rules, each shown where it applies: an unknown email is ' +
        'rejected at the gate; a pound customer sees the euro-only Travel Adapter as "Not sold ' +
        'in GBP"; the sold-out monitor is unavailable while the backorder bookshelf can be ' +
        "ordered; Brian's expired OLD50 coupon is shown as not usable; his TECH15 (electronics) " +
        "coupon on a furniture-only basket is rejected with the server's message; and the " +
        'Irish customer is charged VAT 23% in euros.',
    },
  },
  async ({ page }) => {
    // 1. Unknown email.
    await page.goto('/');
    await caption(page, 'Step 1: an email that is not a customer is rejected at the gate');
    await page.getByLabel('Email').fill('nobody@example.test');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toHaveText('No customer with this email');
    await expect(page.getByRole('heading', { name: 'Shop' })).toHaveCount(0);
    await caption(page, 'The API answers "No customer with this email"; the shop stays closed');

    // 2. A pound customer and a euro-only product.
    await signIn(page, 'dmitri@example.test');
    await expect(page.getByText(/prices in GBP, VAT 23%/)).toBeVisible();
    const adapter = productCard(page, 'Travel Adapter (EU)');
    await expect(adapter).toContainText('Not sold in GBP');
    await expect(adapter.getByRole('button', { name: 'Unavailable' })).toBeDisabled();
    await spotlight(adapter);
    await caption(
      page,
      'Step 2: Dmitri pays in pounds: the euro-only Travel Adapter is "Not sold in GBP"',
    );
    await switchCustomer(page);

    // 3. Brian: Ireland, euros.
    await signIn(page, 'brian@example.test');
    const intro = page.getByText(/Delivery to Ireland, prices in EUR, VAT 23%/);
    await expect(intro).toBeVisible();
    await spotlight(intro);
    await caption(page, 'Step 3: Brian is delivered to Ireland and pays in euros: VAT 23%');

    const kettle = productCard(page, 'Electric Kettle (UK plug)');
    await expect(kettle).toContainText('Not sold in EUR');
    await expect(kettle.getByRole('button', { name: 'Unavailable' })).toBeDisabled();

    const monitor = productCard(page, '27" Monitor (sold out)');
    await expect(monitor).toContainText('Out of stock');
    await expect(monitor.getByRole('button', { name: 'Unavailable' })).toBeDisabled();
    await spotlight(monitor);
    await caption(page, 'Step 4: the sold-out monitor (no backorder) cannot be added');

    const bookshelf = productCard(page, 'Walnut Bookshelf (backorder)');
    await expect(bookshelf).toContainText('Available on backorder');
    await spotlight(bookshelf);
    await caption(
      page,
      'Step 5: the bookshelf has no stock either, but allows backorder: it can be added',
    );
    await addToBasket(page, 'Walnut Bookshelf (backorder)');
    await goToCheckout(page);

    // 4. Coupons.
    const old50 = page.getByRole('radio', { name: /OLD50/ });
    await expect(old50).toBeDisabled();
    const old50Label = page.locator('label').filter({ has: old50 });
    await expect(old50Label).toContainText('Expired');
    await spotlight(old50Label);
    await caption(page, 'Step 6: the expired OLD50 coupon is listed but cannot be chosen');

    const tech15 = page.getByRole('radio', { name: /TECH15/ });
    await caption(
      page,
      'Step 7: TECH15 is 15% off electronics, and this basket has only furniture',
    );
    await (await spotlight(tech15)).check();
    const couponSection = page.getByRole('region', { name: 'Coupon' });
    await expect(couponSection.getByRole('alert')).toHaveText(
      'Coupon TECH15 does not apply to any product in this order',
    );
    await expect(page.getByRole('button', { name: 'Place order' })).toBeDisabled();
    await caption(page, 'The server rejects it with a reason, and Place order stays disabled');

    await caption(page, 'Step 8: without a coupon the order is priced: VAT 23% on euro prices');
    await (await spotlight(page.getByRole('radio', { name: 'No coupon' }))).check();
    const summary = page.getByRole('region', { name: 'Summary' });
    await expect(summary.getByRole('term').filter({ hasText: 'VAT (23%)' })).toBeVisible();
    await expect(amount(summary, /^Total$/)).toHaveText(/^€\d/);
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
    await spotlight(summary);
    await linger(page);

    await caption(
      page,
      'Step 9: the backorder is accepted: the order is created and awaits payment',
    );
    await placeOrder(page);
    await expect(page.getByRole('region', { name: 'Status' })).toContainText('Awaiting payment');
    await expect(page.getByText('Walnut Bookshelf (backorder)')).toBeVisible();
    await linger(page, 2000);
  },
);

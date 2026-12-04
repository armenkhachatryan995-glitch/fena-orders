import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * The order lifecycle through the real system: browser, nginx, API, Postgres,
 * outbox, Redis, worker and SMTP (Mailpit).
 *
 * Elements are found the way a person or a screen reader finds them (role and
 * accessible name), so these tests also fail when a button loses its label.
 * Nothing sleeps: every wait is a wait for something to appear on the page or
 * in the inbox.
 *
 * Amounts are never typed in here. The total the checkout shows is read from
 * the page and must be the total on the order and in the email.
 */

const API_URL = (process.env.E2E_API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const MAILPIT_URL = (process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025').replace(/\/+$/, '');

/** The longest payment window the expiry test is willing to sit through. */
const LONGEST_EXPIRY_WAIT_SECONDS = 60;

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Shop', level: 1 })).toBeVisible();
}

/** The value next to a label in a price breakdown, for example "Total" → "£364.44". */
function amount(section: Locator, label: string | RegExp): Locator {
  return section
    .getByRole('term')
    .filter({ hasText: label })
    .locator('xpath=following-sibling::dd');
}

/** Places the basket as an order and returns the order id from the address bar. */
async function placeOrder(page: Page): Promise<string> {
  // The button is disabled until the server has priced exactly this basket.
  await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  return new URL(page.url()).pathname.split('/').pop() as string;
}

interface MailpitSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

test('an order is placed with a coupon, paid on the second try, confirmed by email and refunded', async ({
  page,
  request,
}) => {
  await signIn(page, 'alice@example.test');

  // One furniture product and one without a category: SOFA20 (20% off
  // furniture) must discount the first and leave the second alone.
  await page.getByRole('button', { name: 'Add Oak Dining Table to basket' }).click();
  await page.getByRole('button', { name: 'Add Desk Lamp to basket' }).click();
  await page.getByRole('link', { name: 'Go to checkout' }).click();
  await expect(page.getByRole('heading', { name: 'Checkout', level: 1 })).toBeVisible();

  const coupon = page.getByRole('radio', { name: /SOFA20/ });
  // SOFA20 can be used once and a refund does not give it back, so this test
  // needs a freshly seeded database. `npm run e2e` provides one.
  await expect(
    coupon,
    'SOFA20 is not usable: run against a freshly seeded database (npm run e2e)',
  ).toBeEnabled();
  await coupon.check();

  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(amount(summary, /Discount.*SOFA20/)).toHaveText(/^-£\d/);
  await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
  const quotedTotal = await amount(summary, /^Total$/).innerText();
  expect(quotedTotal).toMatch(/^£\d+\.\d{2}$/);

  const orderId = await placeOrder(page);
  const status = page.getByRole('region', { name: 'Status' });
  const price = page.getByRole('region', { name: 'Price' });
  const payAndSucceed = page.getByRole('button', { name: 'Pay (simulate success)' });
  const payAndFail = page.getByRole('button', { name: 'Pay (simulate failure)' });

  // The order holds the price that was quoted.
  await expect(amount(price, /^Total$/)).toHaveText(quotedTotal);
  await expect(amount(price, /Discount.*SOFA20/)).toHaveText(/^-£\d/);
  await expect(status).toContainText('Awaiting payment');

  // A failed payment is reported, and the order can still be paid.
  await payAndFail.click();
  await expect(page.getByRole('alert')).toContainText('Payment failed');
  await expect(status).toContainText('Awaiting payment');
  await expect(payAndSucceed).toBeEnabled();

  await payAndSucceed.click();
  await expect(page.getByRole('status')).toContainText('Paid');
  await expect(status).toContainText('Confirmed');
  await expect(payAndSucceed).toHaveCount(0);

  // The confirmation email: exactly one, to Alice, with the same total.
  // It is sent by the worker after the payment, so poll the inbox for it.
  const search = `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`"${orderId}"`)}`;
  let messages: MailpitSummary[] = [];
  await expect
    .poll(
      async () => {
        const response = await request.get(search);
        messages = ((await response.json()) as { messages: MailpitSummary[] }).messages;
        return messages.length;
      },
      { message: 'confirmation email in Mailpit', timeout: 20_000 },
    )
    .toBe(1);
  const [message] = messages as [MailpitSummary];
  expect(message.To.map((to) => to.Address)).toEqual(['alice@example.test']);
  expect(message.Subject).toContain(orderId.slice(0, 8).toUpperCase());
  const body = await request.get(`${MAILPIT_URL}/api/v1/message/${message.ID}`);
  expect(((await body.json()) as { Text: string }).Text).toContain(`Total: ${quotedTotal}`);
  // The page learns about the email by polling the order.
  await expect(page.getByRole('region', { name: 'Confirmation email' })).toContainText('Sent');

  // A refund needs a second, explicit click.
  await page.getByRole('button', { name: 'Request refund' }).click();
  await page
    .getByRole('group', { name: 'Confirm refund' })
    .getByRole('button', { name: 'Yes, refund' })
    .click();
  // The simulated provider takes a few seconds; the page follows by itself.
  await expect(status).toContainText('Refunded', { timeout: 30_000 });
  await expect(status).toContainText('Cancelled');
  await expect(amount(price, /^Total$/)).toHaveText(quotedTotal);
  await expect(page.getByRole('region', { name: 'Refund' })).toContainText(quotedTotal);
  await expect(page.getByText('There are no actions for this order.')).toBeVisible();
});

test('an order that is not paid in time expires by itself', async ({ page, request }) => {
  // A different customer and product than the test above, so neither test
  // depends on what the other left behind.
  await signIn(page, 'brian@example.test');
  await page.getByRole('button', { name: 'Add USB-C Cable 2m to basket' }).click();
  await page.getByRole('link', { name: 'Go to checkout' }).click();
  await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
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
  test.setTimeout((order.secondsUntilExpiry + 60) * 1000);

  const status = page.getByRole('region', { name: 'Status' });
  await expect(status).toContainText('Awaiting payment');
  await expect(page.getByRole('timer')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pay/ })).toHaveCount(2);

  // No click from here on: the worker expires the order and the page notices.
  await expect(page.getByRole('status')).toContainText('not paid in time', {
    timeout: (order.secondsUntilExpiry + 30) * 1000,
  });
  await expect(status).toContainText('Cancelled');
  await expect(status).toContainText('Expired');
  await expect(page.getByRole('button', { name: /^Pay/ })).toHaveCount(0);
  await expect(page.getByText('There are no actions for this order.')).toBeVisible();
});

import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { caption, spotlight } from './caption';

/**
 * What the specs share: where the stack is, signing in, the basket, and a few
 * direct API calls for data a spec needs but does not want to click through.
 *
 * DATA PLAN. The specs run one after another on ONE freshly seeded database
 * (`npm run e2e`), so each uses customers, products and coupons the others do
 * not use up:
 *   01 lifecycle      alice: Oak Dining Table + Desk Lamp, SOFA20 (single use)
 *   02 expiry         brian: USB-C Cable
 *   03 validation     brian, dmitri, unknown email: Walnut Bookshelf (backorder)
 *   04 race           chloe + dmitri: Reading Armchair (the only unit)
 *   05 email outage   emma: Wireless Headphones
 *   06a worker down   emma: Desk Lamp
 *   06b redis down    dmitri: Wireless Headphones
 *   07 mobile         chloe: Desk Lamp, HALF5
 *   08 tour           emma (via the API): 21 x USB-C Cable, 1 x Wireless Headphones
 * Stock is ample for all of it (lamp 40, cable 100, headphones 30), and the
 * armchair is used by 04 only.
 */

export const API_URL = (process.env.E2E_API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
export const MAILPIT_URL = (process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025').replace(
  /\/+$/,
  '',
);

export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/');
  await caption(
    page,
    `Sign in as ${email}: there is no password, the email identifies the customer`,
  );
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Shop', level: 1 })).toBeVisible();
}

/** Back to the email gate, from any page with the header. */
export async function switchCustomer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Switch customer' }).click();
  await expect(page.getByLabel('Email')).toBeVisible();
}

/** The shop card of a product (the `li` whose heading is the product name). */
export function productCard(page: Page, name: string): Locator {
  return page
    .getByRole('list', { name: 'Products' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
}

export async function addToBasket(page: Page, productName: string): Promise<void> {
  const add = page.getByRole('button', { name: `Add ${productName} to basket` });
  await (await spotlight(add)).click();
}

export async function goToCheckout(page: Page): Promise<void> {
  await (await spotlight(page.getByRole('link', { name: 'Go to checkout' }))).click();
  await expect(page.getByRole('heading', { name: 'Checkout', level: 1 })).toBeVisible();
}

/** The value next to a label in a price breakdown, for example "Total" → "£364.44". */
export function amount(section: Locator, label: string | RegExp): Locator {
  return section
    .getByRole('term')
    .filter({ hasText: label })
    .locator('xpath=following-sibling::dd');
}

/** Places the basket as an order and returns the order id from the address bar. */
export async function placeOrder(page: Page): Promise<string> {
  // The button is disabled until the server has priced exactly this basket.
  const place = page.getByRole('button', { name: 'Place order' });
  await expect(place).toBeEnabled();
  await (await spotlight(place)).click();
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  return orderIdOf(page);
}

export function orderIdOf(page: Page): string {
  return new URL(page.url()).pathname.split('/').pop() as string;
}

/** The order page's "Pay (simulate success)", and the wait for "Paid". */
export async function payAndSucceed(page: Page): Promise<void> {
  await (await spotlight(page.getByRole('button', { name: 'Pay (simulate success)' }))).click();
  await expect(page.getByRole('status')).toContainText('Paid');
}

export interface MailpitSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

/** Polls Mailpit until exactly one message mentions the order, and returns it. */
export async function confirmationEmail(
  request: APIRequestContext,
  orderId: string,
  timeout = 20_000,
): Promise<MailpitSummary> {
  const search = `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`"${orderId}"`)}`;
  let messages: MailpitSummary[] = [];
  await expect
    .poll(
      async () => {
        const response = await request.get(search);
        messages = ((await response.json()) as { messages: MailpitSummary[] }).messages;
        return messages.length;
      },
      { message: `confirmation email for ${orderId} in Mailpit`, timeout },
    )
    .toBe(1);
  return messages[0] as MailpitSummary;
}

/** Opens the message in Mailpit's own web UI, so a video shows the real inbox. */
export async function showInMailpit(page: Page, message: MailpitSummary): Promise<void> {
  await page.goto(`${MAILPIT_URL}/view/${message.ID}`);
  await expect(page.getByText(message.Subject).first()).toBeVisible();
}

// --- Direct API calls (data set-up only; the flows under test are clicked) ---

interface ApiOrder {
  id: string;
  paymentStatus: string;
}

export async function createOrderViaApi(
  request: APIRequestContext,
  email: string,
  items: { productId: string; quantity: number }[],
): Promise<string> {
  const response = await request.post(`${API_URL}/orders`, {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { email, items, couponCode: null },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as ApiOrder).id;
}

export async function payViaApi(request: APIRequestContext, orderId: string): Promise<void> {
  const response = await request.post(`${API_URL}/orders/${orderId}/payments`, {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { outcome: 'succeed' },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

export async function refundViaApi(request: APIRequestContext, orderId: string): Promise<void> {
  const response = await request.post(`${API_URL}/orders/${orderId}/refund`);
  expect(response.status(), await response.text()).toBe(202);
  await expect
    .poll(
      async () =>
        ((await (await request.get(`${API_URL}/orders/${orderId}`)).json()) as ApiOrder)
          .paymentStatus,
      { message: 'refund completed', timeout: 30_000 },
    )
    .toBe('refunded');
}

export async function setEmailFailure(request: APIRequestContext, enabled: boolean): Promise<void> {
  const response = await request.put(`${API_URL}/system/email-failure`, { data: { enabled } });
  expect(response.ok(), await response.text()).toBe(true);
}

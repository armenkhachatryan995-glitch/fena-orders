import { expect, test } from '@playwright/test';
import { API_URL, createOrderViaApi, payViaApi, refundViaApi, signIn } from './support/app';
import { caption, linger, spotlight } from './support/caption';

/** The API lists 20 orders per page: one more makes a second page. */
const ORDERS_FOR_TWO_PAGES = 21;

// Waits for retries, restarts or a refund: three times the usual time limit.
test.slow();

test(
  'orders list with pagination, a refunded order, the System page and the API docs',
  {
    annotation: {
      type: 'video',
      description:
        'A tour of the remaining screens. Emma has more than 20 orders (created through the ' +
        'API for this video), so My orders has two pages with Previous / Next. The newest ' +
        'order was paid and refunded: its page shows the refund, the cancelled status and no ' +
        "actions. Then the System page (queues, confirmation emails, outbox) and the API's " +
        'Swagger documentation at /docs.',
    },
  },
  async ({ page, request }) => {
    // Set-up through the API: clicking 22 orders together would only make the video long.
    for (let index = 0; index < ORDERS_FOR_TWO_PAGES; index += 1) {
      await createOrderViaApi(request, 'emma@example.test', [
        { productId: 'prod_usb_cable', quantity: 1 },
      ]);
    }
    const refundedId = await createOrderViaApi(request, 'emma@example.test', [
      { productId: 'prod_headphones', quantity: 1 },
    ]);
    await payViaApi(request, refundedId);
    await refundViaApi(request, refundedId);
    const shortId = refundedId.slice(0, 8);

    await signIn(page, 'emma@example.test');
    await caption(page, 'Step 1: My orders, newest first, 20 per page');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'My orders' })
      .click();
    await expect(page.getByRole('heading', { name: 'My orders', level: 1 })).toBeVisible();
    const pages = page.getByRole('navigation', { name: 'Pages' });
    await expect(pages).toContainText(/Page 1 of [2-9]/);
    await spotlight(pages);
    await caption(page, 'More than 20 orders: there is a second page');

    await (await spotlight(pages.getByRole('button', { name: 'Next' }))).click();
    await expect(page).toHaveURL(/\?page=2$/);
    await expect(pages).toContainText(/Page 2 of/);
    await caption(
      page,
      'Step 2: page 2; the page number is in the address, so Back and reload keep it',
    );
    await (await spotlight(pages.getByRole('button', { name: 'Previous' }))).click();
    await expect(pages).toContainText(/Page 1 of/);

    const row = page.getByRole('row').filter({ hasText: shortId });
    await expect(row).toContainText('Refunded');
    await expect(row).toContainText('Cancelled');
    await spotlight(row);
    await caption(page, 'Step 3: the newest order was paid and then refunded');
    await (await spotlight(row.getByRole('link', { name: shortId }))).click();

    const status = page.getByRole('region', { name: 'Status' });
    await expect(status).toContainText('Refunded');
    await expect(status).toContainText('Cancelled');
    const refund = page.getByRole('region', { name: 'Refund' });
    await expect(refund).toContainText('Completed');
    await expect(page.getByText('There are no actions for this order.')).toBeVisible();
    await caption(page, 'The refunded order: Cancelled / Refunded, no actions left');
    await spotlight(refund);
    await caption(page, 'The refund section: completed, the full amount, with times');
    await spotlight(page.getByRole('region', { name: 'Payment attempts' }));
    await linger(page);

    await caption(page, 'Step 4: the System page, a demo tool for the reviewer');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'System' })
      .click();
    await expect(page.getByRole('heading', { name: 'System', level: 1 })).toBeVisible();
    const queues = page.getByRole('region', { name: 'Queues' });
    await expect(queues.getByRole('heading', { level: 3 }).first()).toBeVisible();
    await spotlight(queues);
    await caption(page, 'Queues: jobs per state, with their attempts');
    const emails = page.getByRole('region', { name: 'Confirmation emails' });
    await expect(emails.getByRole('row').filter({ hasText: shortId })).toBeVisible();
    await spotlight(emails);
    await caption(page, 'Confirmation emails: status, attempts and the last error of each');
    const outbox = page.getByRole('region', { name: 'Outbox' });
    await spotlight(outbox);
    await caption(page, 'Outbox: events written with the change they describe, then relayed');

    await caption(page, 'Step 5: the API documentation (Swagger) at /docs');
    await page.goto(`${API_URL}/docs`);
    await expect(page.getByRole('heading', { name: /Fena Orders API/ })).toBeVisible();
    await linger(page, 1500);
    const createOrder = page.getByText('/orders', { exact: true }).first();
    await expect(createOrder).toBeVisible();
    await spotlight(createOrder);
    await caption(page, 'Every endpoint with its request, responses and error codes');
  },
);

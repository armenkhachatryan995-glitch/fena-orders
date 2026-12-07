import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient, queryKeys } from '../api/hooks';
import type { Order } from '../api/types';
import {
  type RecordedCall,
  deferredResponse,
  errorResponse,
  jsonResponse,
  returnToTab,
  settle,
  stubFetch,
} from '../test/fetch';
import { order } from '../test/fixtures';
import { OrderPage } from './OrderPage';

afterEach(() => vi.unstubAllGlobals());

const isPay = (call: RecordedCall) => call.method === 'POST' && call.path.endsWith('/payments');
const keyOf = (call: RecordedCall | undefined) => call?.headers.get('Idempotency-Key');

const isGet = (call: RecordedCall) => call.method === 'GET';

function renderOrderPage(id: string, client: QueryClient = createQueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter
        initialEntries={[`/orders/${id}`]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        {/* Not part of the app: lets a test move from one order to another. */}
        <Link to="/orders/order-b">Open order B</Link>
        <Routes>
          <Route path="/orders/:id" element={<OrderPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const succeededAttempt = {
  id: 'attempt-2',
  outcome: 'succeeded' as const,
  failureReason: null,
  createdAt: '2026-12-04T10:02:00.000Z',
};

/** Paid, email sent: a final state, so the page does not poll. */
const PAID = order({
  status: 'confirmed',
  paymentStatus: 'paid',
  secondsUntilExpiry: 0,
  paidAt: '2026-12-04T10:02:00.000Z',
  availableActions: ['refund'],
  paymentAttempts: [succeededAttempt],
  emails: [
    { type: 'order_confirmation', status: 'sent', attempts: 1, sentAt: '2026-12-04T10:02:05.000Z' },
  ],
});

const REFUNDING: Order = {
  ...PAID,
  paymentStatus: 'refund_pending',
  availableActions: [],
  refund: {
    status: 'pending',
    amountMinor: 2940,
    requestedAt: '2026-12-04T10:03:00.000Z',
    completedAt: null,
  },
};

const busy = () => errorResponse(503, 'SERVICE_BUSY', 'The service is busy, please try again');

const failedAttempt = {
  id: 'attempt-1',
  outcome: 'failed' as const,
  failureReason: 'Simulated decline',
  createdAt: '2026-12-04T10:01:00.000Z',
};

describe('OrderPage', () => {
  it('shows amounts, statuses, the countdown and only the pay buttons for a pending order', async () => {
    stubFetch(() => jsonResponse(200, order({ secondsUntilExpiry: 540 })));
    renderOrderPage('order-1');

    expect(await screen.findByText('Awaiting payment')).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getByRole('timer')).toHaveTextContent('9:00');
    expect(screen.getByText('Desk Lamp')).toBeInTheDocument();
    expect(screen.getByText('VAT (20%)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay (simulate success)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request refund' })).not.toBeInTheDocument();
  });

  it('shows a discounted line at its discounted amount, with the price before it struck out', async () => {
    const table = {
      productId: 'prod_oak_table',
      productName: 'Oak Dining Table',
      category: 'furniture' as const,
      unitPriceMinor: 34900,
      quantity: 1,
      subtotalMinor: 34900,
      discountMinor: 6980,
      netMinor: 27920,
      vatMinor: 5584,
      totalMinor: 33504,
    };
    stubFetch(() => jsonResponse(200, order({ lines: [table] })));
    renderOrderPage('order-1');

    const line = (await screen.findByText('Oak Dining Table')).closest('li') as HTMLElement;
    expect(line.querySelector('.line-amount')).toHaveTextContent('£279.20');
    // The full price is still there, marked as removed, with words for screen readers.
    expect(line.querySelector('del')).toHaveTextContent('£349.00');
    expect(line).toHaveTextContent(/before discount/);
  });

  it('shows an undiscounted line at its plain amount, nothing struck out', async () => {
    stubFetch(() => jsonResponse(200, order()));
    renderOrderPage('order-1');

    const line = (await screen.findByText('Desk Lamp')).closest('li') as HTMLElement;
    expect(line.querySelector('.line-amount')).toHaveTextContent('£24.50');
    expect(line.querySelector('del')).toBeNull();
  });

  it('after a failed payment the order is still payable and the reason is shown', async () => {
    const pending = order();
    const afterFailure: Order = { ...pending, paymentAttempts: [failedAttempt] };
    stubFetch((call) =>
      isPay(call)
        ? jsonResponse(201, { order: afterFailure, attempt: failedAttempt })
        : jsonResponse(200, pending),
    );
    renderOrderPage(pending.id);

    await userEvent.click(await screen.findByRole('button', { name: 'Pay (simulate failure)' }));

    expect(await screen.findByText(/Payment failed: Simulated decline/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay (simulate success)' })).toBeEnabled();
  });

  it('says why a pending order cannot be paid after its last allowed failed attempt', async () => {
    const attempts = Array.from({ length: 10 }, (_, i) => ({ ...failedAttempt, id: `a-${i}` }));
    stubFetch(() =>
      jsonResponse(
        200,
        order({ paymentAttempts: attempts, availableActions: [], secondsUntilExpiry: 0 }),
      ),
    );
    renderOrderPage('order-1');

    expect(
      await screen.findByText(
        'Payment was refused 10 times; this order cannot be paid any more. It is cancelled when its time runs out.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Expired, updating…')).not.toBeInTheDocument();
  });

  it('repeats the SAME key after an unanswered payment, and a new key for the next attempt', async () => {
    const pending = order();
    let payCalls = 0;
    const calls = stubFetch((call) => {
      if (!isPay(call)) return jsonResponse(200, pending);
      payCalls += 1;
      if (payCalls === 1) {
        return errorResponse(503, 'SERVICE_BUSY', 'The service is busy, please try again');
      }
      return jsonResponse(201, {
        order: { ...pending, paymentAttempts: [failedAttempt] },
        attempt: failedAttempt,
      });
    });
    renderOrderPage(pending.id);
    const payFail = await screen.findByRole('button', { name: 'Pay (simulate failure)' });

    await userEvent.click(payFail);
    expect(await screen.findByText(/busy/i)).toBeInTheDocument();
    await userEvent.click(payFail);
    await screen.findByText(/Payment failed/);
    await userEvent.click(payFail);

    const pays = calls.filter(isPay);
    expect(pays).toHaveLength(3);
    expect(keyOf(pays[0])).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    // 503: the server may have recorded it. Same key, so it cannot be recorded twice.
    expect(keyOf(pays[1])).toBe(keyOf(pays[0]));
    // That attempt got its answer; the next click is a new attempt.
    expect(keyOf(pays[2])).not.toBe(keyOf(pays[1]));
  });

  it('shows the API message when the order does not exist', async () => {
    stubFetch(() => errorResponse(404, 'ORDER_NOT_FOUND', 'Order not found'));
    renderOrderPage('nope');

    expect(await screen.findByText('Order not found')).toBeInTheDocument();
  });

  it('requests the refund only after confirmation and shows the refund state', async () => {
    const paid = order({
      status: 'confirmed',
      paymentStatus: 'paid',
      secondsUntilExpiry: 0,
      availableActions: ['refund'],
      emails: [
        {
          type: 'order_confirmation',
          status: 'sent',
          attempts: 1,
          sentAt: '2026-12-04T10:02:00.000Z',
        },
      ],
    });
    const refunding: Order = {
      ...paid,
      paymentStatus: 'refund_pending',
      availableActions: [],
      refund: {
        status: 'pending',
        amountMinor: 2940,
        requestedAt: '2026-12-04T10:03:00.000Z',
        completedAt: null,
      },
    };
    const calls = stubFetch((call) =>
      call.path.endsWith('/refund') ? jsonResponse(202, refunding) : jsonResponse(200, paid),
    );
    renderOrderPage(paid.id);

    await userEvent.click(await screen.findByRole('button', { name: 'Request refund' }));
    expect(calls.some((call) => call.path.endsWith('/refund'))).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, refund' }));

    expect(await screen.findByText('Refund in progress')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request refund' })).not.toBeInTheDocument();
  });

  it('announces the status through one live region that the countdown is not part of', async () => {
    const pending = order();
    stubFetch((call) =>
      isPay(call)
        ? jsonResponse(201, { order: PAID, attempt: succeededAttempt })
        : jsonResponse(200, pending),
    );
    renderOrderPage(pending.id);

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Time left to pay');
    // A countdown inside a live region would be read out every second.
    expect(status).not.toContainElement(screen.getByRole('timer'));

    await userEvent.click(screen.getByRole('button', { name: 'Pay (simulate success)' }));

    // The SAME element now holds the new message: that is what gets announced.
    await waitFor(() => expect(status).toHaveTextContent(/^Paid on/));
    expect(screen.getAllByRole('status')).toEqual([status]);
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
  });

  describe('answers that arrive in the wrong order', () => {
    it('keeps "Paid" when a read that started BEFORE the payment answers after it', async () => {
      const pending = order();
      const staleRead = deferredResponse();
      const calls = stubFetch((call) => {
        if (isPay(call)) return jsonResponse(201, { order: PAID, attempt: succeededAttempt });
        return calls.filter(isGet).length === 1 ? jsonResponse(200, pending) : staleRead.promise;
      });
      renderOrderPage(pending.id);
      const payButton = await screen.findByRole('button', { name: 'Pay (simulate success)' });

      // A background read is on its way; the server answers it with "pending"...
      returnToTab();
      await waitFor(() => expect(calls.filter(isGet)).toHaveLength(2));
      // ...the payment goes through...
      await userEvent.click(payButton);
      expect(await screen.findByRole('button', { name: 'Request refund' })).toBeInTheDocument();
      // ...and only then the old read arrives.
      staleRead.resolve(jsonResponse(200, pending));
      await settle();

      expect(screen.getByText(/^Paid on/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
    });

    it('keeps "Paid" when a read that started DURING the payment answers after it', async () => {
      const pending = order();
      const payAnswer = deferredResponse();
      const staleRead = deferredResponse();
      const calls = stubFetch((call) => {
        if (isPay(call)) return payAnswer.promise;
        return calls.filter(isGet).length === 1 ? jsonResponse(200, pending) : staleRead.promise;
      });
      renderOrderPage(pending.id);

      await userEvent.click(await screen.findByRole('button', { name: 'Pay (simulate success)' }));
      returnToTab();
      await waitFor(() => expect(calls.filter(isGet)).toHaveLength(2));
      payAnswer.resolve(jsonResponse(201, { order: PAID, attempt: succeededAttempt }));
      expect(await screen.findByRole('button', { name: 'Request refund' })).toBeInTheDocument();
      staleRead.resolve(jsonResponse(200, pending));
      await settle();

      expect(screen.getByText(/^Paid on/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
    });

    it('keeps "Refund in progress" when an older read answers after the refund', async () => {
      const staleRead = deferredResponse();
      const calls = stubFetch((call) => {
        if (call.path.endsWith('/refund')) return jsonResponse(202, REFUNDING);
        const reads = calls.filter(isGet).length;
        if (reads === 1) return jsonResponse(200, PAID);
        // Later polls of the refunding order see the truth; only read 2 is stale.
        return reads === 2 ? staleRead.promise : jsonResponse(200, REFUNDING);
      });
      renderOrderPage(PAID.id);
      await userEvent.click(await screen.findByRole('button', { name: 'Request refund' }));

      returnToTab();
      await waitFor(() => expect(calls.filter(isGet)).toHaveLength(2));
      await userEvent.click(screen.getByRole('button', { name: 'Yes, refund' }));
      expect(await screen.findByText('Refund in progress')).toBeInTheDocument();
      staleRead.resolve(jsonResponse(200, PAID));
      await settle();

      expect(screen.getByText('Refund in progress')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Request refund' })).not.toBeInTheDocument();
    });
  });

  it('marks the order list, products and customer as outdated after a payment', async () => {
    const client = createQueryClient();
    const email = 'alice@example.test';
    const others = [
      queryKeys.orders(email, 1),
      queryKeys.products(email),
      queryKeys.customer(email),
    ];
    for (const key of others) client.setQueryData(key, {});
    stubFetch((call) =>
      isPay(call)
        ? jsonResponse(201, { order: PAID, attempt: succeededAttempt })
        : jsonResponse(200, order()),
    );
    renderOrderPage('order-1', client);

    await userEvent.click(await screen.findByRole('button', { name: 'Pay (simulate success)' }));
    await screen.findByRole('button', { name: 'Request refund' });

    // Stock, coupon state and the list's statuses come from other requests: refetch on next use.
    await waitFor(() =>
      expect(others.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
        true,
        true,
        true,
      ]),
    );
  });

  it('keeps the order and its buttons on screen when a later refresh fails', async () => {
    // No automatic retries here, so the failed refresh is reported at once
    // instead of after the 3 s of back-off the real client uses.
    const client = createQueryClient();
    client.setDefaultOptions({ queries: { retry: false } });
    const calls = stubFetch(() =>
      calls.filter(isGet).length === 1 ? jsonResponse(200, order()) : busy(),
    );
    renderOrderPage('order-1', client);
    await screen.findByText('Awaiting payment');

    returnToTab();

    expect(await screen.findByText(/Could not refresh/)).toBeInTheDocument();
    expect(screen.getByText('Awaiting payment')).toBeInTheDocument();
    expect(screen.getByText('Desk Lamp')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay (simulate success)' })).toBeEnabled();
  });

  it('drops the error of a payment once the order shows that it went through', async () => {
    const pending = order();
    const reload = deferredResponse();
    const calls = stubFetch((call) => {
      // The payment was recorded, but its answer never arrived.
      if (isPay(call)) return Promise.reject(new TypeError('Failed to fetch'));
      return calls.filter(isGet).length === 1 ? jsonResponse(200, pending) : reload.promise;
    });
    renderOrderPage(pending.id);

    await userEvent.click(await screen.findByRole('button', { name: 'Pay (simulate success)' }));
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument();

    reload.resolve(jsonResponse(200, PAID));

    expect(await screen.findByText(/^Paid on/)).toBeInTheDocument();
    expect(screen.queryByText(/Could not reach the server/)).not.toBeInTheDocument();
  });

  it('does not carry the error of one order over to another order', async () => {
    const orderA = order({ id: 'order-a' });
    const orderB = order({ id: 'order-b' });
    stubFetch((call) => {
      if (isPay(call)) return busy();
      return jsonResponse(200, call.path.endsWith('/order-b') ? orderB : orderA);
    });
    renderOrderPage('order-a');

    await userEvent.click(await screen.findByRole('button', { name: 'Pay (simulate failure)' }));
    expect(await screen.findByText(/busy/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: 'Open order B' }));

    expect(await screen.findByRole('heading', { name: 'Order order-b' })).toBeInTheDocument();
    expect(screen.queryByText(/busy/i)).not.toBeInTheDocument();
  });

  it('uses a NEW key when the outcome is changed after an unanswered payment', async () => {
    const pending = order();
    const calls = stubFetch((call) => (isPay(call) ? busy() : jsonResponse(200, pending)));
    renderOrderPage(pending.id);

    await userEvent.click(await screen.findByRole('button', { name: 'Pay (simulate failure)' }));
    expect(await screen.findByText(/busy/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Pay (simulate success)' }));
    await waitFor(() => expect(calls.filter(isPay)).toHaveLength(2));

    const pays = calls.filter(isPay);
    expect(pays.map((call) => call.body)).toEqual([{ outcome: 'fail' }, { outcome: 'succeed' }]);
    // A different body under the old key would be refused (IDEMPOTENCY_KEY_REUSED):
    // it is a different attempt and gets its own key.
    expect(keyOf(pays[1])).toBeTruthy();
    expect(keyOf(pays[1])).not.toBe(keyOf(pays[0]));
  });

  it('shows the message of 409 ORDER_EXPIRED, then the buttons go once the order is reloaded', async () => {
    const pending = order();
    const expired = order({
      status: 'cancelled',
      paymentStatus: 'expired',
      secondsUntilExpiry: 0,
      availableActions: [],
    });
    const reload = deferredResponse();
    const calls = stubFetch((call) => {
      if (isPay(call)) return errorResponse(409, 'ORDER_EXPIRED', 'This order has expired');
      return calls.filter(isGet).length === 1 ? jsonResponse(200, pending) : reload.promise;
    });
    renderOrderPage(pending.id);

    await userEvent.click(await screen.findByRole('button', { name: 'Pay (simulate success)' }));

    expect(await screen.findByText('This order has expired')).toBeInTheDocument();
    // The failed payment makes the page ask for the order again.
    await waitFor(() => expect(calls.filter(isGet)).toHaveLength(2));

    reload.resolve(jsonResponse(200, expired));

    expect(await screen.findByText(/was not paid in time/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
    expect(screen.getByText('There are no actions for this order.')).toBeInTheDocument();
  });

  describe('with the clock under control', () => {
    // `shouldAdvanceTime` keeps Testing Library's own waiting working; the
    // tests jump ahead with `advance`.
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    it('asks the server again when the countdown reaches zero', async () => {
      const calls = stubFetch(() => jsonResponse(200, order({ secondsUntilExpiry: 2 })));
      renderOrderPage('order-1');
      await screen.findByRole('timer');
      expect(calls).toHaveLength(1);

      // Not yet zero, and the 3 s poll is not due either.
      await advance(1_500);
      expect(calls).toHaveLength(1);

      await advance(600);
      expect(calls).toHaveLength(2);
    });

    it('marks products as outdated when a poll shows the refund completed: the stock is back', async () => {
      const client = createQueryClient();
      const products = queryKeys.products('alice@example.test');
      client.setQueryData(products, {});
      const REFUNDED: Order = {
        ...REFUNDING,
        paymentStatus: 'refunded',
        status: 'cancelled',
        refund: { ...REFUNDING.refund!, status: 'completed', completedAt: '2026-12-04T10:03:03Z' },
      };
      const calls = stubFetch(() => jsonResponse(200, calls.length === 1 ? REFUNDING : REFUNDED));
      renderOrderPage('order-1', client);
      await screen.findByText(/refund is being processed/);
      expect(client.getQueryState(products)?.isInvalidated).toBe(false);

      await advance(3_000);

      expect(await screen.findByText(/full amount was refunded/)).toBeInTheDocument();
      expect(client.getQueryState(products)?.isInvalidated).toBe(true);
    });

    it('polls while the order can still change and stops once its state is final', async () => {
      const calls = stubFetch(() => jsonResponse(200, calls.length === 1 ? order() : PAID));
      renderOrderPage('order-1');
      await screen.findByText('Awaiting payment');
      expect(calls).toHaveLength(1);

      await advance(3_000);
      expect(calls).toHaveLength(2);
      expect(await screen.findByText(/^Paid on/)).toBeInTheDocument();

      // Paid and the email is sent: nothing changes any more without a click.
      await advance(30_000);
      expect(calls).toHaveLength(2);
    });
  });
});

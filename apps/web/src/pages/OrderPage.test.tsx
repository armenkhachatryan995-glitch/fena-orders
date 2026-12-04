import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../api/hooks';
import type { Order } from '../api/types';
import { type RecordedCall, errorResponse, jsonResponse, stubFetch } from '../test/fetch';
import { order } from '../test/fixtures';
import { OrderPage } from './OrderPage';

afterEach(() => vi.unstubAllGlobals());

const isPay = (call: RecordedCall) => call.method === 'POST' && call.path.endsWith('/payments');
const keyOf = (call: RecordedCall | undefined) => call?.headers.get('Idempotency-Key');

function renderOrderPage(id: string) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter
        initialEntries={[`/orders/${id}`]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Routes>
          <Route path="/orders/:id" element={<OrderPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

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
});

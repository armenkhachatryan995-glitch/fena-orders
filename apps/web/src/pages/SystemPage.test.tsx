import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_POLL_MS, createQueryClient } from '../api/hooks';
import type { SystemOverview } from '../api/types';
import { formatTime } from '../lib/dates';
import { deferredResponse, errorResponse, jsonResponse, settle, stubFetch } from '../test/fetch';
import { SystemPage } from './SystemPage';

afterEach(() => vi.unstubAllGlobals());

const ORDER_ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';

const overview: SystemOverview = {
  emailFailureMode: false,
  // Not the usual 8025: the link must follow what the API reports.
  mailInboxUrl: 'http://localhost:8026',
  outbox: {
    unpublished: 1,
    deadLettered: 1,
    events: [
      {
        id: 'evt-1',
        type: 'order.paid',
        payload: { orderId: ORDER_ID },
        createdAt: '2026-12-04T10:00:00.000Z',
        publishedAt: null,
        attempts: 3,
        failedAt: '2026-12-04T10:00:05.000Z',
        lastError: 'Unknown event type',
      },
    ],
  },
  queues: {
    redis: 'ok',
    queues: [
      {
        name: 'email',
        counts: { waiting: 0, delayed: 1, active: 0, completed: 4, failed: 2 },
        jobs: [
          {
            id: `email-${ORDER_ID}`,
            name: 'send-order-confirmation',
            state: 'failed',
            data: { orderId: ORDER_ID },
            attemptsMade: 5,
            maxAttempts: 5,
            failedReason: 'Simulated email outage',
            createdAt: '2026-12-04T10:00:00.000Z',
            processedAt: '2026-12-04T10:00:30.000Z',
            finishedAt: '2026-12-04T10:00:31.000Z',
          },
        ],
      },
    ],
  },
  emails: [
    {
      orderId: ORDER_ID,
      type: 'order_confirmation',
      status: 'failed',
      attempts: 5,
      lastError: 'Simulated email outage',
      sentAt: null,
      lastActivityAt: '2026-12-04T10:00:31.000Z',
      recipient: 'alice@example.test',
    },
  ],
};

function renderSystemPage() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <SystemPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('SystemPage', () => {
  it('says the tools are disabled when the API has no system routes (404)', async () => {
    stubFetch(() => errorResponse(404, 'NOT_FOUND', 'Cannot GET /system/overview'));
    renderSystemPage();

    expect(await screen.findByText('System tools are disabled')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows queue counts, the failed job, the dead letter and the email error', async () => {
    stubFetch(() => jsonResponse(200, overview));
    renderSystemPage();

    expect(await screen.findByText(/Demo tool, not a customer feature/)).toBeInTheDocument();
    const queue = screen.getByRole('region', { name: 'Queue email' });
    // The first "failed" in the card is the counter; the second is the job's badge.
    expect(within(queue).getAllByText('failed')[0]?.closest('div')).toHaveTextContent('2');
    expect(within(queue).getByText('5 of 5')).toBeInTheDocument();
    expect(within(queue).getByText('Simulated email outage')).toBeInTheDocument();
    expect(screen.getByText('Dead letter')).toBeInTheDocument();
    expect(screen.getByText('Unknown event type')).toBeInTheDocument();
    const emailRow = screen.getByText('alice@example.test').closest('tr') as HTMLElement;
    expect(screen.getByRole('columnheader', { name: 'Last activity' })).toBeInTheDocument();
    expect(within(emailRow).getByText(formatTime('2026-12-04T10:00:31.000Z'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Mailpit/ })).toHaveAttribute(
      'href',
      'http://localhost:8026',
    );
  });

  it('says how often it refreshes: every 5 seconds, a light load for a page left open', async () => {
    stubFetch(() => jsonResponse(200, overview));
    renderSystemPage();

    expect(await screen.findByText(/Refreshes every 5 seconds\./)).toBeInTheDocument();
    expect(SYSTEM_POLL_MS).toBe(5_000);
  });

  it('marks Redis as unavailable instead of failing', async () => {
    stubFetch(() =>
      jsonResponse(200, { ...overview, queues: { redis: 'unavailable', queues: [] } }),
    );
    renderSystemPage();

    expect(await screen.findByText(/Redis did not answer/)).toBeInTheDocument();
    // The parts that come from Postgres are still shown.
    expect(screen.getByText('alice@example.test')).toBeInTheDocument();
  });

  it('switches the email failure mode on', async () => {
    const calls = stubFetch((call) =>
      call.method === 'PUT' ? jsonResponse(200, { enabled: true }) : jsonResponse(200, overview),
    );
    renderSystemPage();

    await userEvent.click(await screen.findByRole('switch', { name: /Make email sending fail/ }));

    await waitFor(() => expect(calls.find((call) => call.method === 'PUT')).toBeDefined());
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.path).toBe('/system/email-failure');
    expect(put?.body).toEqual({ enabled: true });
  });

  it('turns the switch on in the same moment as the click, not a tick later', async () => {
    stubFetch((call) =>
      call.method === 'PUT' ? new Promise<Response>(() => undefined) : jsonResponse(200, overview),
    );
    renderSystemPage();

    const toggle = await screen.findByRole('switch', { name: /Make email sending fail/ });
    fireEvent.click(toggle);

    // No await: a controlled checkbox that waits for the request state shows
    // the old value first, which looks like the switch bouncing back.
    expect(toggle).toBeChecked();
  });

  it('keeps the switch on after the request, while the overview is still being reloaded', async () => {
    const reload = deferredResponse();
    let gets = 0;
    stubFetch((call) => {
      if (call.method === 'PUT') return jsonResponse(200, { enabled: true });
      gets += 1;
      // First load answers at once; the reload after the switch is held back.
      return gets === 1 ? jsonResponse(200, overview) : reload.promise;
    });
    renderSystemPage();

    const toggle = await screen.findByRole('switch', { name: /Make email sending fail/ });
    await userEvent.click(toggle);
    await waitFor(() => expect(gets).toBeGreaterThan(1));
    await settle();

    // The API said "enabled: true"; an old overview must not flip it back.
    expect(toggle).toBeChecked();
    expect(screen.getByText(/ON: every send fails/)).toBeInTheDocument();

    reload.resolve(jsonResponse(200, { ...overview, emailFailureMode: true }));
    await settle();
    expect(toggle).toBeChecked();
  });

  it('shows the API message when a retry is not needed', async () => {
    const calls = stubFetch((call) =>
      call.method === 'POST'
        ? errorResponse(
            409,
            'EMAIL_RETRY_NOT_NEEDED',
            'A job for this email is already waiting or running; try again if it fails',
          )
        : jsonResponse(200, overview),
    );
    renderSystemPage();

    await userEvent.click(await screen.findByRole('button', { name: /Retry email/ }));

    expect(await screen.findByText(/already waiting or running/)).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.path).toBe(
      `/system/emails/${ORDER_ID}/retry`,
    );
  });
});

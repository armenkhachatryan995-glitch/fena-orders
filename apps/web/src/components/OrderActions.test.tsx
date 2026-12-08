import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { OrderAction } from '../api/types';
import { OrderActions } from './OrderActions';

function renderActions(availableActions: OrderAction[], pending = false) {
  const onPay = vi.fn();
  const onRefund = vi.fn();
  render(
    <OrderActions
      availableActions={availableActions}
      pending={pending}
      onPay={onPay}
      onRefund={onRefund}
    />,
  );
  return { onPay, onRefund };
}

const buttonNames = () => screen.queryAllByRole('button').map((button) => button.textContent);

describe('OrderActions', () => {
  it('offers both simulated payments, and no refund, for a payable order', async () => {
    const { onPay } = renderActions(['pay']);

    expect(buttonNames()).toEqual(['Pay (simulate success)', 'Pay (simulate failure)']);

    await userEvent.click(screen.getByRole('button', { name: 'Pay (simulate failure)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Pay (simulate success)' }));
    expect(onPay.mock.calls).toEqual([['fail'], ['succeed']]);
  });

  it('offers only the refund for a paid order', () => {
    renderActions(['refund']);

    expect(buttonNames()).toEqual(['Request refund']);
  });

  it('offers nothing when the server lists no actions', () => {
    renderActions([]);

    expect(buttonNames()).toEqual([]);
    expect(screen.getByText(/no actions/i)).toBeInTheDocument();
  });

  it('asks for confirmation before a refund', async () => {
    const { onRefund } = renderActions(['refund']);

    await userEvent.click(screen.getByRole('button', { name: 'Request refund' }));
    expect(onRefund).not.toHaveBeenCalled();
    expect(screen.getByText(/refund the full amount/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Keep the order' }));
    expect(onRefund).not.toHaveBeenCalled();
    expect(buttonNames()).toEqual(['Request refund']);

    await userEvent.click(screen.getByRole('button', { name: 'Request refund' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, refund' }));
    expect(onRefund).toHaveBeenCalledTimes(1);
  });

  it('disables every button while a request is running', async () => {
    const { onPay } = renderActions(['pay'], true);

    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Pay (simulate success)' }));
    expect(onPay).not.toHaveBeenCalled();
  });
});

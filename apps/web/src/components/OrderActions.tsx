import { useState } from 'react';
import type { OrderAction, PaymentRequestOutcome } from '../api/types';

interface Props {
  /** From the server. The ONLY thing that decides which buttons exist. */
  availableActions: OrderAction[];
  /** A pay or refund request is running: every button is disabled. */
  pending: boolean;
  onPay: (outcome: PaymentRequestOutcome) => void;
  onRefund: () => void;
}

/**
 * The buttons of an order. The browser does not work out what is allowed from
 * statuses or from the clock; it shows what `availableActions` lists.
 */
export function OrderActions({ availableActions, pending, onPay, onRefund }: Props) {
  // A refund cannot be undone, so it takes two clicks.
  const [confirmingRefund, setConfirmingRefund] = useState(false);
  const canPay = availableActions.includes('pay');
  const canRefund = availableActions.includes('refund');

  if (!canPay && !canRefund) {
    return <p className="muted">There are no actions for this order.</p>;
  }

  return (
    <div className="actions">
      {canPay && (
        <>
          <button
            type="button"
            className="button button-primary"
            disabled={pending}
            onClick={() => onPay('succeed')}
          >
            Pay (simulate success)
          </button>
          <button
            type="button"
            className="button button-secondary"
            disabled={pending}
            onClick={() => onPay('fail')}
          >
            Pay (simulate failure)
          </button>
        </>
      )}
      {canRefund && !confirmingRefund && (
        <button
          type="button"
          className="button button-danger"
          disabled={pending}
          onClick={() => setConfirmingRefund(true)}
        >
          Request refund
        </button>
      )}
      {canRefund && confirmingRefund && (
        <div className="confirm" role="group" aria-label="Confirm refund">
          <p>Refund the full amount and cancel this order? This cannot be undone.</p>
          <div className="actions">
            <button
              type="button"
              className="button button-danger"
              disabled={pending}
              onClick={() => {
                setConfirmingRefund(false);
                onRefund();
              }}
            >
              Yes, refund
            </button>
            <button
              type="button"
              className="button button-secondary"
              disabled={pending}
              onClick={() => setConfirmingRefund(false)}
            >
              Keep the order
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

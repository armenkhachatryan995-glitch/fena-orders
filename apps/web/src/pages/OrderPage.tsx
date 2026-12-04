import { Link, useParams } from 'react-router-dom';
import { hasCode } from '../api/client';
import { useOrder, usePayOrder, useRefundOrder } from '../api/hooks';
import type { Order, PaymentRequestOutcome } from '../api/types';
import { ErrorBlock, InlineError } from '../components/ErrorBlock';
import { ExpiryCountdown } from '../components/ExpiryCountdown';
import { OrderActions } from '../components/OrderActions';
import { PaymentAttempts } from '../components/PaymentAttempts';
import { PriceBreakdown } from '../components/PriceBreakdown';
import { Badge, OrderStatusBadge, PaymentStatusBadge } from '../components/StatusBadge';
import { formatDateTime } from '../lib/dates';
import { EMAIL_STATUS, describeDiscount, shortId } from '../lib/labels';
import { formatMoney } from '../lib/money';

export function OrderPage() {
  const { id = '' } = useParams();
  const order = useOrder(id);
  const pay = usePayOrder(id);
  const refund = useRefundOrder(id);

  if (order.isPending) return <p className="loading">Loading the order…</p>;
  if (order.isError) {
    return (
      <div className="stack">
        <ErrorBlock
          error={order.error}
          // A missing order stays missing: no point in offering a retry.
          onRetry={hasCode(order.error, 'ORDER_NOT_FOUND') ? undefined : () => void order.refetch()}
        />
        <Link to="/orders">Back to my orders</Link>
      </div>
    );
  }

  const data = order.data;
  const onPay = (outcome: PaymentRequestOutcome) => {
    refund.reset();
    pay.mutate(outcome);
  };
  const onRefund = () => {
    pay.reset();
    refund.mutate();
  };
  const actionError = pay.error ?? refund.error;
  // The answer to the last click, until the next click replaces it.
  const lastAttempt = pay.data?.attempt;

  return (
    <>
      <div className="page-header">
        <div>
          <h1>
            Order <span className="numeric">{shortId(data.id)}</span>
          </h1>
          <p>
            Placed {formatDateTime(data.createdAt)} for {data.customer.name}
          </p>
        </div>
        <Link to="/orders">All my orders</Link>
      </div>

      <div className="order">
        <div className="stack">
          <section className="card stack" aria-labelledby="order-status">
            <h2 id="order-status" className="visually-hidden">
              Status
            </h2>
            <dl className="status-list">
              <div>
                <dt>Order</dt>
                <dd>
                  <OrderStatusBadge status={data.status} />
                </dd>
              </div>
              <div>
                <dt>Payment</dt>
                <dd>
                  <PaymentStatusBadge status={data.paymentStatus} />
                </dd>
              </div>
            </dl>
            <StatusMessage
              order={data}
              syncedAt={order.dataUpdatedAt}
              onElapsed={() => void order.refetch()}
            />
            {lastAttempt?.outcome === 'failed' && data.availableActions.includes('pay') && (
              <p className="inline-error" role="alert">
                Payment failed: {lastAttempt.failureReason ?? 'declined'}. You can try again.
              </p>
            )}
            <OrderActions
              availableActions={data.availableActions}
              pending={pay.isPending || refund.isPending}
              onPay={onPay}
              onRefund={onRefund}
            />
            {actionError && <InlineError error={actionError} />}
          </section>

          <section className="card" aria-labelledby="order-items">
            <h2 id="order-items">Items</h2>
            <ul className="lines">
              {data.lines.map((line) => (
                <li key={line.productId} className="line line-readonly">
                  <div className="line-main">
                    <p className="line-name">{line.productName}</p>
                    <p className="muted small numeric">
                      {line.quantity} × {formatMoney(line.unitPriceMinor, data.currency)}
                      {line.discountMinor > 0 &&
                        `, discount -${formatMoney(line.discountMinor, data.currency)}`}
                    </p>
                  </div>
                  <p className="line-amount numeric">
                    {formatMoney(line.subtotalMinor, data.currency)}
                  </p>
                </li>
              ))}
            </ul>
          </section>

          <section className="card" aria-labelledby="order-attempts">
            <h2 id="order-attempts">Payment attempts</h2>
            <PaymentAttempts attempts={data.paymentAttempts} />
          </section>
        </div>

        <div className="stack">
          <section className="card" aria-labelledby="order-total">
            <h2 id="order-total">Total</h2>
            <PriceBreakdown summary={data} />
            {data.coupon && (
              <p className="muted small order-coupon">
                Coupon {data.coupon.code}: {describeDiscount(data.coupon)}.
              </p>
            )}
          </section>

          <section className="card" aria-labelledby="order-email">
            <h2 id="order-email">Confirmation email</h2>
            <EmailState order={data} />
          </section>

          {data.refund && (
            <section className="card" aria-labelledby="order-refund">
              <h2 id="order-refund">Refund</h2>
              <ul className="events">
                <li className="event">
                  <Badge
                    text={data.refund.status === 'completed' ? 'Completed' : 'In progress'}
                    tone={data.refund.status === 'completed' ? 'success' : 'warning'}
                  />
                  <span className="event-text numeric">
                    {formatMoney(data.refund.amountMinor, data.currency)}
                  </span>
                  <span className="muted small">
                    Requested {formatDateTime(data.refund.requestedAt)}
                    {data.refund.completedAt &&
                      `, completed ${formatDateTime(data.refund.completedAt)}`}
                  </span>
                </li>
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

interface StatusMessageProps {
  order: Order;
  syncedAt: number;
  onElapsed: () => void;
}

/** One sentence on where the order stands. Always present, so polling never moves the layout. */
function StatusMessage({ order, syncedAt, onElapsed }: StatusMessageProps) {
  if (order.availableActions.includes('pay')) {
    return (
      <p className="notice notice-info status-message">
        <span>Time left to pay</span>
        <ExpiryCountdown
          seconds={order.secondsUntilExpiry}
          syncedAt={syncedAt}
          onElapsed={onElapsed}
        />
      </p>
    );
  }

  switch (order.paymentStatus) {
    case 'pending':
      // Past the deadline, but the expiry job has not marked it yet. The page keeps polling.
      return <p className="notice notice-warning status-message">Expired, updating…</p>;
    case 'paid':
      return (
        <p className="notice notice-success status-message">
          Paid{order.paidAt && ` on ${formatDateTime(order.paidAt)}`}. Thank you.
        </p>
      );
    case 'expired':
      return (
        <p className="notice status-message">
          This order was not paid in time and has been cancelled. Nothing was charged.
        </p>
      );
    case 'refund_pending':
      return (
        <p className="notice notice-warning status-message">
          Your refund is being processed. This page updates by itself.
        </p>
      );
    case 'refunded':
      return (
        <p className="notice status-message">
          The full amount was refunded and the order is cancelled.
        </p>
      );
  }
}

function EmailState({ order }: { order: Order }) {
  if (order.emails.length === 0) {
    return <p className="muted">Sent once the order is paid.</p>;
  }

  return (
    <ul className="events">
      {order.emails.map((email) => (
        <li key={email.type} className="event">
          <Badge {...EMAIL_STATUS[email.status]} />
          <span className="event-text">
            {email.status === 'sent' && email.sentAt && `Sent ${formatDateTime(email.sentAt)}`}
            {email.status === 'pending' && 'On its way. Your payment is not affected.'}
            {email.status === 'failed' &&
              'We could not send the email. Your payment is not affected.'}
          </span>
          <span className="muted small">
            {email.attempts} {email.attempts === 1 ? 'attempt' : 'attempts'}
          </span>
        </li>
      ))}
    </ul>
  );
}

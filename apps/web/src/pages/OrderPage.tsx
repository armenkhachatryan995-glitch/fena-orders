import { MAX_FAILED_PAYMENT_ATTEMPTS } from '@fena/shared';
import { Link, useParams } from 'react-router-dom';
import { hasCode } from '../api/client';
import { orderCanStillChange, useOrder, usePayOrder, useRefundOrder } from '../api/hooks';
import type { Order, PaymentRequestOutcome } from '../api/types';
import { ErrorBlock, InlineError } from '../components/ErrorBlock';
import { ExpiryCountdown } from '../components/ExpiryCountdown';
import { OrderActions } from '../components/OrderActions';
import { PaymentAttempts } from '../components/PaymentAttempts';
import { PriceBreakdown } from '../components/PriceBreakdown';
import { Badge, OrderStatusBadge, PaymentStatusBadge } from '../components/StatusBadge';
import { usePageHeadingFocus } from '../hooks/usePageHeadingFocus';
import { formatDateTime } from '../lib/dates';
import { EMAIL_STATUS, shortId } from '../lib/labels';
import { formatMoney } from '../lib/money';

export function OrderPage() {
  const { id = '' } = useParams();
  // The key gives every order its own component: the unanswered payment key,
  // the last payment answer, an error or a half-confirmed refund of one order
  // can never show up on another.
  return <OrderDetails key={id} id={id} />;
}

function OrderDetails({ id }: { id: string }) {
  const order = useOrder(id);
  const pay = usePayOrder(id);
  const refund = useRefundOrder(id);
  const heading = usePageHeadingFocus();

  // Branch on the DATA, not on `isError`: a failed background refresh sets
  // `isError` while the last good order is still there. Only having no order
  // at all is a reason to replace the page with an error.
  const data = order.data;
  if (!data) {
    if (order.isPending) return <p className="loading">Loading the order…</p>;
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

  const onPay = (outcome: PaymentRequestOutcome) => {
    refund.reset();
    pay.mutate(outcome);
  };
  const onRefund = () => {
    pay.reset();
    refund.mutate();
  };
  // The error of an action is shown only while the server still offers that
  // action. Once it does not, the order has moved on (the "unanswered" payment
  // went through after all, the order expired, someone else refunded it) and
  // the status message tells the real story; an old "could not reach the
  // server" next to "Paid" would contradict it.
  const payError = data.availableActions.includes('pay') ? pay.error : null;
  const refundError = data.availableActions.includes('refund') ? refund.error : null;
  const actionError = payError ?? refundError;
  // The answer to the last click, until the next click replaces it.
  const lastAttempt = pay.data?.attempt;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 ref={heading} tabIndex={-1}>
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
            {/* Not alerts: the order above is still the last one the server
                confirmed. While the page polls, the next poll is the retry. */}
            {order.isError &&
              (orderCanStillChange(data) ? (
                <p className="muted small">Could not refresh this order, retrying…</p>
              ) : (
                <p className="muted small">
                  Could not refresh this order.{' '}
                  <button
                    type="button"
                    className="button button-quiet"
                    onClick={() => void order.refetch()}
                  >
                    Try again
                  </button>
                </p>
              ))}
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
                  {/* The amount after the line's discount (excl. VAT), so a
                      discounted line never reads as if the coupon was ignored. */}
                  <p className="line-amount numeric">
                    {line.discountMinor > 0 && (
                      <del className="line-was">
                        <span className="visually-hidden">before discount </span>
                        {formatMoney(line.subtotalMinor, data.currency)}
                      </del>
                    )}
                    {formatMoney(line.netMinor, data.currency)}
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
            <h2 id="order-total">Price</h2>
            <PriceBreakdown summary={data} />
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

type Notice = '' | 'notice-info' | 'notice-success' | 'notice-warning';

const failedAttempts = (order: Order) =>
  order.paymentAttempts.filter((attempt) => attempt.outcome === 'failed').length;

/** The sentence for an order that can no longer (or not yet again) be paid. */
function statusText(order: Order): { tone: Notice; text: string } {
  switch (order.paymentStatus) {
    case 'pending':
      // The server refuses payment after this many failed attempts (all of them are listed).
      if (failedAttempts(order) >= MAX_FAILED_PAYMENT_ATTEMPTS) {
        return {
          tone: 'notice-warning',
          text: `Payment was refused ${MAX_FAILED_PAYMENT_ATTEMPTS} times; this order cannot be paid any more. It is cancelled when its time runs out.`,
        };
      }
      // Past the deadline, but the expiry job has not marked it yet. The page keeps polling.
      return { tone: 'notice-warning', text: 'Expired, updating…' };
    case 'paid':
      return {
        tone: 'notice-success',
        text: `Paid${order.paidAt ? ` on ${formatDateTime(order.paidAt)}` : ''}. Thank you.`,
      };
    case 'expired':
      return {
        tone: '',
        text: 'This order was not paid in time and has been cancelled. Nothing was charged.',
      };
    case 'refund_pending':
      return {
        tone: 'notice-warning',
        text: 'Your refund is being processed. This page updates by itself.',
      };
    case 'refunded':
      return { tone: '', text: 'The full amount was refunded and the order is cancelled.' };
  }
}

/**
 * One sentence on where the order stands. Always present, so polling never
 * moves the layout.
 *
 * The sentence sits in ONE `role="status"` element that stays in the page
 * while its text changes: that is what makes a screen reader announce "Paid"
 * or "refund is being processed" when a poll brings it, without moving focus.
 * (A live region that is replaced together with its text is often not
 * announced at all.) The countdown is deliberately NOT inside it: it changes
 * every second and would be read out every second.
 */
function StatusMessage({ order, syncedAt, onElapsed }: StatusMessageProps) {
  const payable = order.availableActions.includes('pay');
  const { tone, text } = payable
    ? { tone: 'notice-info' as const, text: 'Time left to pay' }
    : statusText(order);

  return (
    <div className={`notice ${tone} status-message`}>
      <span role="status">{text}</span>
      {payable && (
        <ExpiryCountdown
          seconds={order.secondsUntilExpiry}
          syncedAt={syncedAt}
          onElapsed={onElapsed}
        />
      )}
    </div>
  );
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

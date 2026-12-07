import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useOrders } from '../api/hooks';
import type { Customer } from '../api/types';
import { ErrorBlock } from '../components/ErrorBlock';
import { RequireCustomer } from '../components/RequireCustomer';
import { Badge, OrderStatusBadge, PaymentStatusBadge } from '../components/StatusBadge';
import { usePageHeadingFocus } from '../hooks/usePageHeadingFocus';
import { formatDateTime } from '../lib/dates';
import { shortId } from '../lib/labels';
import { formatMoney } from '../lib/money';

export function OrdersPage() {
  return <RequireCustomer>{(customer) => <Orders customer={customer} />}</RequireCustomer>;
}

/** The page number lives in the URL (`?page=2`), so Back and reload keep the place. */
function pageFrom(params: URLSearchParams): number {
  const page = Number(params.get('page'));
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

function Orders({ customer }: { customer: Customer }) {
  const [params, setParams] = useSearchParams();
  const page = pageFrom(params);
  const orders = useOrders(customer.email, page);
  const heading = usePageHeadingFocus();

  // `?page=abc`, `?page=0`, `?page=1.5`: page 1 is shown, and the URL is
  // corrected (without a history entry) so that it says what the page shows.
  const rawPage = params.get('page');
  if (rawPage !== null && rawPage !== String(page)) {
    return <Navigate to={{ search: page > 1 ? `?page=${page}` : '' }} replace />;
  }

  if (orders.isPending) return <p className="loading">Loading your orders…</p>;
  if (orders.isError) {
    return <ErrorBlock error={orders.error} onRetry={() => void orders.refetch()} />;
  }

  const { data, meta } = orders.data;
  // Counting pages from the server's totals; no money is involved.
  const pageCount = Math.max(1, Math.ceil(meta.total / meta.pageSize));

  // A page beyond the last one (an old link, or orders that no longer fill
  // that many pages) would be an empty table under "Page 99 of 2". Only the
  // server knows the total, so this can be corrected only after its answer:
  // go to the last page that exists. Not while the previous page is still
  // shown as a placeholder: its `meta` belongs to another request.
  if (!orders.isPlaceholderData && page > pageCount) {
    return <Navigate to={{ search: `?page=${pageCount}` }} replace />;
  }

  if (meta.total === 0) {
    return (
      <div className="empty">
        <h1 ref={heading} tabIndex={-1}>
          No orders yet
        </h1>
        <p>Orders you place will be listed here.</p>
        <Link className="button button-primary" to="/">
          Go to the shop
        </Link>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1 ref={heading} tabIndex={-1}>
            My orders
          </h1>
          <p>
            {meta.total} {meta.total === 1 ? 'order' : 'orders'} for {customer.name}
          </p>
        </div>
      </div>

      {/* On phones each row is shown as a card (see .table-cards in styles.css). */}
      <div className={orders.isPlaceholderData ? 'card table-wrap is-updating' : 'card table-wrap'}>
        <table className="table table-cards">
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Placed</th>
              <th scope="col">Items</th>
              <th scope="col">Order status</th>
              <th scope="col">Payment</th>
              <th scope="col" className="cell-amount">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((order) => (
              <tr key={order.id}>
                <td data-label="Order">
                  <Link to={`/orders/${order.id}`} className="numeric table-link">
                    {shortId(order.id)}
                  </Link>
                </td>
                <td data-label="Placed">{formatDateTime(order.createdAt)}</td>
                <td data-label="Items" className="numeric">
                  {order.itemCount}
                  {order.lineCount > 1 && (
                    <span className="muted"> ({order.lineCount} products)</span>
                  )}
                </td>
                <td data-label="Order status">
                  <OrderStatusBadge status={order.status} />
                </td>
                <td data-label="Payment">
                  {order.paymentDeadlinePassed ? (
                    // The server says the deadline has passed; the order page says the same.
                    <Badge text="Expired, updating…" tone="warning" />
                  ) : (
                    <PaymentStatusBadge status={order.paymentStatus} />
                  )}
                </td>
                <td data-label="Total" className="numeric cell-amount">
                  {formatMoney(order.totalMinor, order.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pageCount > 1 && (
        <nav className="pagination" aria-label="Pages">
          <button
            type="button"
            className="button button-secondary"
            disabled={page <= 1}
            onClick={() => setParams({ page: String(page - 1) })}
          >
            Previous
          </button>
          <span className="numeric">
            Page {meta.page} of {pageCount}
          </span>
          <button
            type="button"
            className="button button-secondary"
            disabled={page >= pageCount}
            onClick={() => setParams({ page: String(page + 1) })}
          >
            Next
          </button>
        </nav>
      )}
    </>
  );
}

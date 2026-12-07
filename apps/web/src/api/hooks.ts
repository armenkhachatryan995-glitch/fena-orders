import {
  QueryClient,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useRef } from 'react';
import { ApiError, api } from './client';
import type { Order, OrderRequest, PaymentRequestOutcome } from './types';

/**
 * Every query key is built here, so a key can never be misspelled in one place
 * and invalidated under another name somewhere else.
 */
export const queryKeys = {
  customer: (email: string) => ['customer', email] as const,
  products: (email: string) => ['products', email] as const,
  /** All pages of one customer's list: used to invalidate after a change. */
  ordersOf: (email: string) => ['orders', email] as const,
  orders: (email: string, page: number) => ['orders', email, page] as const,
  order: (id: string) => ['order', id] as const,
  /** The price of one basket + coupon. The request is the key: see CheckoutPage. */
  quote: (request: OrderRequest) => ['quote', request] as const,
  system: () => ['system'] as const,
  // Prefixes of the keys above, to invalidate "every one of these" when the
  // email or request is not known at that place.
  allCustomers: () => ['customer'] as const,
  allProducts: () => ['products'] as const,
  allOrderLists: () => ['orders'] as const,
  allQuotes: () => ['quote'] as const,
};

/**
 * Retry a READ only when trying again can help: no answer at all, or the
 * server said "busy" (503). A 404 or 409 is a final answer; repeating it would
 * only delay the message. Writes are never retried automatically: the person
 * presses the button again, and the idempotency key makes that safe.
 */
function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  return isTransient(error) && failureCount < 2;
}

/** No answer at all, or "busy": the request may or may not have been carried out. */
function isTransient(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status === 503);
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetryQuery },
      mutations: { retry: false },
    },
  });
}

/** Country, currency, VAT rate and coupons of the customer with this email. */
export function useCustomer(email: string) {
  return useQuery({
    queryKey: queryKeys.customer(email),
    queryFn: ({ signal }) => api.lookupCustomer(email, signal),
  });
}

/** Products priced in the customer's currency. */
export function useProducts(email: string) {
  return useQuery({
    queryKey: queryKeys.products(email),
    queryFn: ({ signal }) => api.listProducts(email, signal),
  });
}

/** One page of the customer's orders, newest first. */
export function useOrders(email: string, page: number) {
  return useQuery({
    queryKey: queryKeys.orders(email, page),
    queryFn: ({ signal }) => api.listOrders(email, page, signal),
    // Keep showing the current page while the next one loads: no flash, no jump.
    placeholderData: keepPreviousData,
  });
}

const ORDER_POLL_MS = 3000;

/**
 * True while the server may still change the order by itself: the payment
 * window can run out, a refund can complete, the confirmation email can be
 * sent. In every other state nothing happens without a click, so polling
 * would only produce traffic.
 */
export function orderCanStillChange(order: Order | undefined): boolean {
  if (!order) return false;
  return (
    order.paymentStatus === 'pending' ||
    order.paymentStatus === 'refund_pending' ||
    order.emails.some((email) => email.status === 'pending')
  );
}

/**
 * One order, refreshed every 3 s while it can still change. TanStack Query
 * pauses the interval while the tab is hidden (its default) and refetches when
 * the tab gets focus again, so a background tab costs nothing.
 */
export function useOrder(id: string) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: queryKeys.order(id),
    queryFn: async ({ signal }) => {
      const before = queryClient.getQueryData<Order>(queryKeys.order(id));
      const order = await api.getOrder(id, signal);
      // The worker completed a refund or expired the order: its stock is back
      // on sale, so the shop's product list is out of date.
      if (before && returnedStock(before, order)) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.allProducts() });
      }
      return order;
    },
    refetchInterval: (query) => (orderCanStillChange(query.state.data) ? ORDER_POLL_MS : false),
  });
}

/** True when the order moved to a state that gave its stock back since `before`. */
export function returnedStock(before: Order, after: Order): boolean {
  const released = (order: Order) =>
    order.paymentStatus === 'refunded' || order.paymentStatus === 'expired';
  return !released(before) && released(after);
}

/**
 * A pay or refund answer carries the order as it is now, and goes straight
 * into the cache. A read of the same order that is still in flight was (or may
 * have been) answered BEFORE the change; if it landed afterwards it would put
 * the old state back: pay buttons on a paid order, or polling that stops on a
 * stale "paid" during a refund. So in-flight reads are cancelled twice:
 * when the action starts, and again just before its answer is written (a poll
 * can start while the action is running).
 */
function useOrderWriter(orderId: string) {
  const queryClient = useQueryClient();
  const key = queryKeys.order(orderId);

  return {
    cancelReads: () => queryClient.cancelQueries({ queryKey: key }),
    write: async (order: Order) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, order);
    },
    /** The order may have changed under us (expired, paid elsewhere): ask the server. */
    reload: () => void queryClient.invalidateQueries({ queryKey: key }),
    /**
     * What other screens show depends on this order too: its status in the
     * order list, stock (a completed refund returns it, see `useOrder`) and
     * the coupon (a payment uses it up; a refund does not give it back). The
     * order page does not know the email, so these are invalidated by key
     * prefix; only queries on screen refetch right away.
     */
    invalidateRelated: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.allOrderLists() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allProducts() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allCustomers() });
    },
  };
}

/**
 * Simulated payment.
 *
 * IDEMPOTENCY KEY RULE: every payment attempt gets a fresh key, EXCEPT when
 * the previous click got no definite answer (no response, or 503). Then the
 * server may have recorded the attempt without us hearing about it, so the
 * next click with the same outcome repeats the SAME key: the server replays
 * the recorded attempt instead of recording a second one. Any definite answer
 * (success or a business error) ends the attempt and drops the key.
 */
export function usePayOrder(orderId: string) {
  const cache = useOrderWriter(orderId);
  const unanswered = useRef<{ outcome: PaymentRequestOutcome; key: string } | null>(null);

  return useMutation({
    onMutate: cache.cancelReads,
    mutationFn: (outcome: PaymentRequestOutcome) => {
      const key =
        unanswered.current?.outcome === outcome ? unanswered.current.key : crypto.randomUUID();
      unanswered.current = { outcome, key };
      return api.pay(orderId, outcome, key);
    },
    onSuccess: (result) => {
      unanswered.current = null;
      // The answer contains the order as it is now: show it without waiting for a poll.
      return cache.write(result.order);
    },
    onError: (error) => {
      if (!isTransient(error)) unanswered.current = null;
      cache.reload();
    },
    // Also after an error: an unanswered payment may still have been recorded.
    onSettled: cache.invalidateRelated,
  });
}

/** Full refund. No key: the server answers a repeat with 409 and changes nothing. */
export function useRefundOrder(orderId: string) {
  const cache = useOrderWriter(orderId);

  return useMutation({
    onMutate: cache.cancelReads,
    mutationFn: () => api.requestRefund(orderId),
    onSuccess: cache.write,
    onError: cache.reload,
    onSettled: cache.invalidateRelated,
  });
}

/** Five seconds: the page is for watching background work, not for racing it. */
export const SYSTEM_POLL_MS = 5_000;

/** With ENABLE_SYSTEM_TOOLS=false the API has no /system routes at all: they answer 404. */
export function systemToolsDisabled(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** The demo overview, refreshed every `SYSTEM_POLL_MS`. Stops asking once it knows the tools are off. */
export function useSystemOverview() {
  return useQuery({
    queryKey: queryKeys.system(),
    queryFn: ({ signal }) => api.systemOverview(signal),
    refetchInterval: (query) => (systemToolsDisabled(query.state.error) ? false : SYSTEM_POLL_MS),
  });
}

import {
  QueryClient,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useRef } from 'react';
import { ApiError, api } from './client';
import type { Order, PaymentRequestOutcome } from './types';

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
  system: () => ['system'] as const,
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
  return useQuery({
    queryKey: queryKeys.order(id),
    queryFn: ({ signal }) => api.getOrder(id, signal),
    refetchInterval: (query) => (orderCanStillChange(query.state.data) ? ORDER_POLL_MS : false),
  });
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
  const queryClient = useQueryClient();
  const unanswered = useRef<{ outcome: PaymentRequestOutcome; key: string } | null>(null);

  return useMutation({
    mutationFn: (outcome: PaymentRequestOutcome) => {
      const key =
        unanswered.current?.outcome === outcome ? unanswered.current.key : crypto.randomUUID();
      unanswered.current = { outcome, key };
      return api.pay(orderId, outcome, key);
    },
    onSuccess: (result) => {
      unanswered.current = null;
      // The answer contains the order as it is now: show it without waiting for a poll.
      queryClient.setQueryData(queryKeys.order(orderId), result.order);
    },
    onError: (error) => {
      if (!isTransient(error)) unanswered.current = null;
      // The order may have changed under us (expired, paid elsewhere): reload it.
      void queryClient.invalidateQueries({ queryKey: queryKeys.order(orderId) });
    },
  });
}

/** Full refund. No key: the server answers a repeat with 409 and changes nothing. */
export function useRefundOrder(orderId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => api.requestRefund(orderId),
    onSuccess: (order) => queryClient.setQueryData(queryKeys.order(orderId), order),
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.order(orderId) }),
  });
}

const SYSTEM_POLL_MS = 2000;

/** With ENABLE_SYSTEM_TOOLS=false the API has no /system routes at all: they answer 404. */
export function systemToolsDisabled(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** The demo overview, refreshed every 2 s. Stops asking once it knows the tools are off. */
export function useSystemOverview() {
  return useQuery({
    queryKey: queryKeys.system(),
    queryFn: ({ signal }) => api.systemOverview(signal),
    refetchInterval: (query) => (systemToolsDisabled(query.state.error) ? false : SYSTEM_POLL_MS),
  });
}

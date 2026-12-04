import { QueryClient, keepPreviousData, useQuery } from '@tanstack/react-query';
import { ApiError, api } from './client';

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
  const transient = error instanceof ApiError && (error.status === 0 || error.status === 503);
  return transient && failureCount < 2;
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

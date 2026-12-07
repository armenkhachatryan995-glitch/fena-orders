import type { ErrorCode } from '@fena/shared';
import type {
  Customer,
  Order,
  OrderList,
  OrderRequest,
  PaymentRequestOutcome,
  PaymentResult,
  PlaceOrderRequest,
  ProductList,
  Quote,
  SystemOverview,
} from './types';

const DEFAULT_API_URL = 'http://localhost:3000';
const BASE_URL = (import.meta.env.VITE_API_URL ?? DEFAULT_API_URL).replace(/\/+$/, '');

/**
 * Every failed API call is thrown as one of these, so pages handle one error
 * type. `code` is normally an `ErrorCode` from @fena/shared; two codes are
 * made up here for failures that never reached the API's error contract:
 * NETWORK_ERROR (no response at all) and BAD_RESPONSE (a response that is not
 * the contract, for example a proxy's HTML error page).
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** True when `error` is an ApiError carrying this code. */
export function hasCode(error: unknown, code: ErrorCode): error is ApiError {
  return error instanceof ApiError && error.code === code;
}

/** The text to show a person for any thrown value. */
export function errorMessage(error: unknown): string {
  if (hasCode(error, 'SERVICE_BUSY')) {
    return 'The service is busy right now. Nothing was changed; please try again.';
  }
  if (error instanceof ApiError) return error.message;
  // Not from the API (a bug in this app): never show raw internals.
  return 'Something went wrong. Please try again.';
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT';
  body?: unknown;
  /** Sent as the `Idempotency-Key` header; the server needs it to make a retry safe. */
  idempotencyKey?: string;
  /** Lets TanStack Query cancel a request whose answer is no longer wanted. */
  signal?: AbortSignal;
}

function isErrorBody(
  value: unknown,
): value is { error: { code: string; message: string; details?: unknown } } {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const { error } = value as { error: unknown };
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'string' &&
    typeof (error as { message?: unknown }).message === 'string'
  );
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    // A cancelled request is not a failure: rethrow it untouched so TanStack
    // Query recognises the cancellation and shows nothing.
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Could not reach the server. Check your connection and try again.',
    );
  }

  // Read as text first: an error page from a proxy is not JSON and must not
  // crash the parser.
  const text = await response.text();
  let body: unknown;
  let isJson = false;
  try {
    if (text !== '') {
      body = JSON.parse(text);
      isJson = true;
    }
  } catch {
    // Not JSON: handled below as "not the contract".
  }

  if (response.ok) {
    if (isJson) return body as T;
    // Every endpoint of this API answers with a JSON body (none uses 204), so
    // "2xx without JSON" is a broken answer (a proxy page, a cut-off response).
    // Failing here beats handing `undefined` to a page that expects an order.
    throw new ApiError(
      response.status,
      'BAD_RESPONSE',
      'The server sent an answer this app could not read. Please try again.',
    );
  }

  if (isErrorBody(body)) {
    const { code, message, details } = body.error;
    throw new ApiError(response.status, code, message, details);
  }
  throw new ApiError(
    response.status,
    'BAD_RESPONSE',
    `The server answered with an unexpected error (HTTP ${response.status}).`,
  );
}

const query = (params: Record<string, string | number>): string =>
  new URLSearchParams(
    Object.entries(params).map(([name, value]): [string, string] => [name, String(value)]),
  ).toString();

/** One function per endpoint. Nothing else in the app calls `fetch`. */
export const api = {
  lookupCustomer: (email: string, signal?: AbortSignal) =>
    request<Customer>(`/customers/lookup?${query({ email })}`, { signal }),

  listProducts: (email: string, signal?: AbortSignal) =>
    request<ProductList>(`/products?${query({ email })}`, { signal }),

  /** Price preview. Saves nothing, so it needs no idempotency key. */
  quote: (body: OrderRequest, signal?: AbortSignal) =>
    request<Quote>('/orders/quote', { method: 'POST', body, signal }),

  /** 201 the first time, 200 with the same order when the key is replayed. */
  createOrder: (body: PlaceOrderRequest, idempotencyKey: string) =>
    request<Order>('/orders', { method: 'POST', body, idempotencyKey }),

  getOrder: (id: string, signal?: AbortSignal) =>
    request<Order>(`/orders/${encodeURIComponent(id)}`, { signal }),

  listOrders: (email: string, page: number, signal?: AbortSignal) =>
    request<OrderList>(`/orders?${query({ email, page })}`, { signal }),

  pay: (orderId: string, outcome: PaymentRequestOutcome, idempotencyKey: string) =>
    request<PaymentResult>(`/orders/${encodeURIComponent(orderId)}/payments`, {
      method: 'POST',
      body: { outcome },
      idempotencyKey,
    }),

  /** No key: the server answers a repeated refund with 409 ORDER_NOT_REFUNDABLE. */
  requestRefund: (orderId: string) =>
    request<Order>(`/orders/${encodeURIComponent(orderId)}/refund`, { method: 'POST' }),

  systemOverview: (signal?: AbortSignal) => request<SystemOverview>('/system/overview', { signal }),

  setEmailFailure: (enabled: boolean) =>
    request<{ enabled: boolean }>('/system/email-failure', { method: 'PUT', body: { enabled } }),

  retryEmail: (orderId: string) =>
    request<{ orderId: string; status: 'pending' }>(
      `/system/emails/${encodeURIComponent(orderId)}/retry`,
      { method: 'POST' },
    ),
};

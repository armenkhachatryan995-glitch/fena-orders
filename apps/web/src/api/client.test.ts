import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorResponse, jsonResponse, stubFetch } from '../test/fetch';
import { ApiError, api, errorMessage, hasCode } from './client';

afterEach(() => vi.unstubAllGlobals());

/** Runs the call and returns what it rejected with. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

describe('api client', () => {
  it('returns the parsed body of a successful response', async () => {
    const calls = stubFetch(() => jsonResponse(200, { name: 'Alice Carter' }));

    await expect(api.lookupCustomer('alice@example.test')).resolves.toEqual({
      name: 'Alice Carter',
    });
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.path).toBe('/customers/lookup?email=alice%40example.test');
  });

  it('turns the error contract into an ApiError with code, message, status and details', async () => {
    const details = { items: [{ productId: 'prod_last_armchair', requested: 2, available: 1 }] };
    stubFetch(() =>
      errorResponse(409, 'OUT_OF_STOCK', 'Not enough stock for Reading Armchair', details),
    );

    const error = await rejection(
      api.quote({ email: 'a@example.test', items: [], couponCode: null }),
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      code: 'OUT_OF_STOCK',
      message: 'Not enough stock for Reading Armchair',
      details,
    });
    expect(hasCode(error, 'OUT_OF_STOCK')).toBe(true);
    expect(hasCode(error, 'COUPON_EXPIRED')).toBe(false);
  });

  it('still fails with an ApiError when the error body is not the contract', async () => {
    stubFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));

    const error = await rejection(api.getOrder('some-order'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502, code: 'BAD_RESPONSE' });
  });

  it('fails with BAD_RESPONSE when a successful response has no JSON body', async () => {
    // Every endpoint of this API answers with JSON. "200, but empty" or
    // "200, but a proxy's HTML" must not reach a page as `undefined`.
    stubFetch(() => new Response('', { status: 200 }));
    expect(await rejection(api.getOrder('some-order'))).toMatchObject({
      name: 'ApiError',
      status: 200,
      code: 'BAD_RESPONSE',
    });

    stubFetch(() => new Response('<html>Welcome</html>', { status: 200 }));
    expect(await rejection(api.getOrder('some-order'))).toMatchObject({
      status: 200,
      code: 'BAD_RESPONSE',
    });
  });

  it('reports an unreachable server as NETWORK_ERROR', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));

    const error = await rejection(api.getOrder('some-order'));

    expect(error).toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
    expect(errorMessage(error)).toMatch(/could not reach the server/i);
  });

  it('lets a cancelled request through unchanged, so it is not shown as an error', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    vi.stubGlobal('fetch', () => Promise.reject(abort));

    expect(await rejection(api.getOrder('some-order'))).toBe(abort);
  });

  it('sends the idempotency key and a JSON body when creating an order', async () => {
    const calls = stubFetch(() => jsonResponse(201, { id: 'order-1' }));
    const body = {
      email: 'alice@example.test',
      items: [{ productId: 'prod_desk_lamp', quantity: 2 }],
      couponCode: 'WELCOME10',
      expectedTotalMinor: 5292,
    };

    await api.createOrder(body, 'key-0123456789abcdef');

    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.path).toBe('/orders');
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('key-0123456789abcdef');
    expect(calls[0]?.headers.get('Content-Type')).toBe('application/json');
    expect(calls[0]?.body).toEqual(body);
  });

  it('sends the idempotency key with a payment and none with a refund', async () => {
    const calls = stubFetch(() => jsonResponse(201, {}));

    await api.pay('order-1', 'fail', 'key-0123456789abcdef');
    await api.requestRefund('order-1');

    expect(calls[0]?.path).toBe('/orders/order-1/payments');
    expect(calls[0]?.body).toEqual({ outcome: 'fail' });
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('key-0123456789abcdef');
    expect(calls[1]?.path).toBe('/orders/order-1/refund');
    expect(calls[1]?.headers.has('Idempotency-Key')).toBe(false);
  });
});

describe('errorMessage', () => {
  it('shows the API message of a business error', () => {
    expect(
      errorMessage(new ApiError(404, 'CUSTOMER_NOT_FOUND', 'No customer with this email')),
    ).toBe('No customer with this email');
  });

  it('asks to try again when the service is busy', () => {
    const busy = new ApiError(503, 'SERVICE_BUSY', 'The service is busy, please try again');
    expect(errorMessage(busy)).toMatch(/busy.*try again/i);
  });

  it('does not leak the text of an unexpected error', () => {
    expect(errorMessage(new Error('Cannot read properties of undefined'))).toBe(
      'Something went wrong. Please try again.',
    );
  });
});

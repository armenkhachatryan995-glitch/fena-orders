import { vi } from 'vitest';

/** A `Response` as the API sends it: JSON with a status. */
export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** An error response in the API's contract: `{ error: { code, message, details? } }`. */
export function errorResponse(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): Response {
  return jsonResponse(status, { error: { code, message, details } });
}

export interface RecordedCall {
  method: string;
  /** Path and query, without the API base URL. */
  path: string;
  headers: Headers;
  body: unknown;
}

type Handler = (call: RecordedCall) => Response | Promise<Response>;

/**
 * Replaces `fetch` with `handler` and records every call, so a test can both
 * script the API and check what the app sent. No MSW: one function is enough.
 */
export function stubFetch(handler: Handler): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const call: RecordedCall = {
      method: init.method ?? 'GET',
      path: url.pathname + url.search,
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return handler(call);
  });
  return calls;
}

/** A response the test sends later, to script "this answer arrives after that one". */
export function deferredResponse(): {
  promise: Promise<Response>;
  resolve: (response: Response) => void;
} {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((done) => (resolve = done));
  return { promise, resolve };
}

/**
 * Makes TanStack Query refetch as if the tab came back into view (it listens
 * for `visibilitychange`). A way to start a background refetch without waiting
 * for the 3 s poll.
 */
export function returnToTab(): void {
  window.dispatchEvent(new Event('visibilitychange'));
}

/** Long enough for an answer that already arrived to be rendered (or wrongly rendered). */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

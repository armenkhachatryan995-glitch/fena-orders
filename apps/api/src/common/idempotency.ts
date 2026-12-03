import { createParamDecorator, type ExecutionContext, HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from './domain-error';

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
export const IDEMPOTENCY_KEY_FORMAT = '16 to 128 letters, digits, "_" or "-" (a UUID fits)';

/**
 * Validates the `Idempotency-Key` header value: 16 to 128 characters of
 * letters, digits, `_` and `-` (a UUID fits). The minimum length keeps short,
 * guessable keys out. Missing → 400 IDEMPOTENCY_KEY_REQUIRED; malformed → 422
 * VALIDATION_FAILED.
 */
export function parseIdempotencyKey(header: string | string[] | undefined): string {
  const key = typeof header === 'string' ? header.trim() : header;
  if (key === undefined || key === '') {
    throw new DomainError(
      'IDEMPOTENCY_KEY_REQUIRED',
      `The ${IDEMPOTENCY_KEY_HEADER} header is required`,
      HttpStatus.BAD_REQUEST,
    );
  }
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'Request validation failed',
      HttpStatus.UNPROCESSABLE_ENTITY,
      [
        {
          field: IDEMPOTENCY_KEY_HEADER,
          messages: ['must be 16 to 128 characters: letters, digits, "_" or "-"'],
        },
      ],
    );
  }
  return key;
}

/** Controller parameter: the validated `Idempotency-Key` header of the request. */
export const IdempotencyKey = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  parseIdempotencyKey(
    context.switchToHttp().getRequest<Request>().headers[IDEMPOTENCY_KEY_HEADER.toLowerCase()],
  ),
);

/**
 * Call when the write of an idempotent request failed. Another request with
 * the same key may have committed after this one looked the key up; this one
 * then fails on the unique key or on something the winner has just taken
 * (stock, a coupon, the payable order). Whatever the failure, a result stored
 * under the key decides the answer, so `findStored` is asked once more.
 *
 * - a stored result → returned (the caller answers with a replay);
 * - nothing stored → the original error is rethrown;
 * - the lookup throws a business error (the key belongs to a different
 *   request) → that error is thrown;
 * - the lookup itself breaks (database down) → the original error is rethrown,
 *   not the secondary one.
 */
export async function replayOrRethrow<T>(
  error: unknown,
  findStored: () => Promise<T | null>,
): Promise<T> {
  let stored: T | null;
  try {
    stored = await findStored();
  } catch (lookupError) {
    throw lookupError instanceof DomainError ? lookupError : error;
  }
  if (stored === null) throw error;
  return stored;
}

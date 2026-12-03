import { createParamDecorator, type ExecutionContext, HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from './domain-error';

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Validates the `Idempotency-Key` header value: 8 to 128 characters of
 * letters, digits, `_` and `-` (a UUID fits). Missing → 400
 * IDEMPOTENCY_KEY_REQUIRED; malformed → 422 VALIDATION_FAILED.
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
          messages: ['must be 8 to 128 characters: letters, digits, "_" or "-"'],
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

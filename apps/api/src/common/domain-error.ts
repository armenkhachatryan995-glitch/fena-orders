import type { ErrorCode } from '@fena/shared';

/**
 * A business rule violation. Services throw it; the exception filter turns it
 * into `{ error: { code, message, details? } }` with the given HTTP status.
 */
export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly httpStatus: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

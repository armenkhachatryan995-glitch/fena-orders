import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { DomainError } from './domain-error';

export interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

interface ErrorResponse {
  status: number;
  body: ErrorBody;
  headers?: Record<string, string>;
}

/**
 * Prisma errors that mean "unavailable right now", not "broken": P2028 the
 * transaction timed out or could not start in time, P2034 write conflict or
 * deadlock, P2024 no free connection in the pool, P1001 the database cannot
 * be reached, P1017 it closed the connection.
 *
 * The message does not promise that nothing was committed: P2024 can come
 * from the read after a commit (the order is returned after it was changed).
 * What is true is that a retry is safe: with the same Idempotency-Key (create,
 * pay), and for a refund because a repeat changes nothing (409).
 */
const BUSY_PRISMA_CODES = new Set(['P2028', 'P2034', 'P2024', 'P1001', 'P1017']);
const BUSY_MESSAGE =
  'The service is busy. Try again; repeating a request with the same Idempotency-Key is safe.';
const RETRY_AFTER_SECONDS = '1';

/**
 * Gives every error the same body shape: `{ error: { code, message, details? } }`.
 * Business errors carry a stable code from `@fena/shared`; framework errors use
 * the HTTP status name; a database that is momentarily overloaded becomes a
 * retryable 503; anything else becomes a 500 with no internals exposed.
 */
@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(DomainExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, body, headers = {} } = this.toResponse(exception);
    for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
    response.status(status).json(body);
  }

  private toResponse(exception: unknown): ErrorResponse {
    if (exception instanceof DomainError) {
      const { code, message, details } = exception;
      return {
        status: exception.httpStatus,
        body: { error: { code, message, ...(details === undefined ? {} : { details }) } },
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      return {
        status,
        body: { error: { code: HttpStatus[status] ?? 'HTTP_ERROR', message: exception.message } },
      };
    }

    const busyCode = busyPrismaCode(exception);
    if (busyCode) {
      this.logger.warn(`Database busy (${busyCode}): ${(exception as Error).message}`);
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        body: { error: { code: 'SERVICE_BUSY', message: BUSY_MESSAGE } },
        headers: { 'Retry-After': RETRY_AFTER_SECONDS },
      };
    }

    // Express's body parser throws plain errors with a 4xx `status`: a body
    // over the size limit (413) or one that is not JSON (400). The client's
    // mistake, not ours: its status, a stable code, and no stack in the log.
    const clientStatus = clientErrorStatus(exception);
    if (clientStatus) {
      const tooLarge = clientStatus === HttpStatus.PAYLOAD_TOO_LARGE;
      return {
        status: clientStatus,
        body: {
          error: tooLarge
            ? { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large' }
            : { code: 'BAD_REQUEST', message: 'The request body is not valid JSON' },
        },
      };
    }

    this.logger.error(
      exception instanceof Error ? (exception.stack ?? exception.message) : exception,
    );
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } },
    };
  }
}

function busyPrismaCode(exception: unknown): string | undefined {
  const code =
    exception instanceof Prisma.PrismaClientKnownRequestError
      ? exception.code
      : exception instanceof Prisma.PrismaClientInitializationError
        ? exception.errorCode
        : undefined;
  return code && BUSY_PRISMA_CODES.has(code) ? code : undefined;
}

/** The 4xx status an error from a library (the body parser) carries; undefined otherwise. */
function clientErrorStatus(exception: unknown): number | undefined {
  if (!(exception instanceof Error)) return undefined;
  const { status, statusCode } = exception as { status?: unknown; statusCode?: unknown };
  const value = typeof status === 'number' ? status : statusCode;
  return typeof value === 'number' && value >= 400 && value < 500 ? value : undefined;
}

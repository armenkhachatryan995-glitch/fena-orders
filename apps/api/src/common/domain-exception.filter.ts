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
 * Prisma errors that mean "overloaded right now", not "broken": P2028 the
 * transaction timed out or could not start in time, P2034 write conflict or
 * deadlock, P2024 no free connection in the pool. Nothing was committed, so
 * the client may simply retry (with the same Idempotency-Key).
 */
const BUSY_PRISMA_CODES = new Set(['P2028', 'P2034', 'P2024']);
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

    if (
      exception instanceof Prisma.PrismaClientKnownRequestError &&
      BUSY_PRISMA_CODES.has(exception.code)
    ) {
      this.logger.warn(`Database busy (${exception.code}): ${exception.message}`);
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        body: { error: { code: 'SERVICE_BUSY', message: 'The service is busy, please try again' } },
        headers: { 'Retry-After': RETRY_AFTER_SECONDS },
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

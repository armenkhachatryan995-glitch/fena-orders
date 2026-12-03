import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { DomainError } from './domain-error';

export interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

/**
 * Gives every error the same body shape: `{ error: { code, message, details? } }`.
 * Business errors carry a stable code from `@fena/shared`; framework errors use
 * the HTTP status name; anything else becomes a 500 with no internals exposed.
 */
@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(DomainExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.toResponse(exception);
    response.status(status).json(body);
  }

  private toResponse(exception: unknown): { status: number; body: ErrorBody } {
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

    this.logger.error(
      exception instanceof Error ? (exception.stack ?? exception.message) : exception,
    );
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } },
    };
  }
}

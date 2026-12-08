import { HttpStatus, ValidationPipe } from '@nestjs/common';
import type { ValidationError } from 'class-validator';
import { DomainError } from './domain-error';

export interface ValidationDetail {
  /** Dotted path of the invalid property, for example `items.0.quantity`. */
  field: string;
  messages: string[];
  /** Set when the problem concerns one product of the basket. */
  productId?: string;
}

function flatten(errors: ValidationError[], parentPath = ''): ValidationDetail[] {
  return errors.flatMap((error) => {
    const field = parentPath ? `${parentPath}.${error.property}` : error.property;
    const own = error.constraints ? [{ field, messages: Object.values(error.constraints) }] : [];
    return [...own, ...flatten(error.children ?? [], field)];
  });
}

/** The one validation pipe used by the app and by the tests. */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errors) =>
      new DomainError(
        'VALIDATION_FAILED',
        'Request validation failed',
        HttpStatus.UNPROCESSABLE_ENTITY,
        flatten(errors),
      ),
  });
}

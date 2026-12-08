import { HttpStatus } from '@nestjs/common';
import { DomainError } from '../common/domain-error';

/** 404 ORDER_NOT_FOUND: no such order, or an id that is not a UUID. */
export function orderNotFound(): DomainError {
  return new DomainError('ORDER_NOT_FOUND', 'Order not found', HttpStatus.NOT_FOUND);
}

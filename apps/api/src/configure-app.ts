import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { DomainExceptionFilter } from './common/domain-exception.filter';
import { createValidationPipe } from './common/validation';

/** Request handling shared by `main.ts` and the integration tests. */
export function configureApp(app: INestApplication): void {
  // Three headers that cost nothing and suit a JSON API: do not guess content
  // types, do not send the URL (it can hold a customer email) as referrer,
  // never render inside a frame. A complete set (CSP, HSTS) belongs to the
  // edge or to helmet in production, see docs/PRODUCTION.md.
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new DomainExceptionFilter());
}

import { ArgumentsHost, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsInt, IsString, Min } from 'class-validator';
import { DomainError } from './domain-error';
import { DomainExceptionFilter } from './domain-exception.filter';
import { createValidationPipe } from './validation';

class SampleDto {
  @IsString()
  productId!: string;

  @IsInt()
  @Min(1)
  quantity!: number;
}

interface FilterResult {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('internal detail', { code, clientVersion: 'test' });
const initError = (code: string) =>
  new Prisma.PrismaClientInitializationError('internal detail', 'test', code);
/** What Express's body parser throws: a plain Error with a status and a type. */
const bodyParserError = (message: string, status: number, type: string) =>
  Object.assign(new Error(message), { status, statusCode: status, expose: true, type });
const BUSY_MESSAGE =
  'The service is busy. Try again; repeating a request with the same Idempotency-Key is safe.';

/** Like `runFilter`, and also returns what was logged at error level. */
function runFilterLogged(exception: unknown): FilterResult & { errors: unknown[] } {
  const errors: unknown[] = [];
  const result = runFilter(exception, (message) => errors.push(message));
  return { ...result, errors };
}

function runFilter(
  exception: unknown,
  onError: (message: unknown) => void = () => undefined,
): FilterResult {
  const result: FilterResult = { status: 0, body: undefined, headers: {} };
  const response = {
    setHeader(name: string, value: string) {
      result.headers[name] = value;
      return response;
    },
    status(code: number) {
      result.status = code;
      return response;
    },
    json(payload: unknown) {
      result.body = payload;
      return response;
    },
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;

  const filter = new DomainExceptionFilter();
  // Silence the expected logs of the "unknown error" and "busy" cases.
  jest.spyOn(filter['logger'], 'error').mockImplementation(onError);
  jest.spyOn(filter['logger'], 'warn').mockImplementation(() => undefined);
  filter.catch(exception, host);
  return result;
}

describe('DomainExceptionFilter', () => {
  it('maps a DomainError to its HTTP status and the error contract', () => {
    const { status, body } = runFilter(new DomainError('OUT_OF_STOCK', 'msg', 409));

    expect(status).toBe(409);
    expect(body).toEqual({ error: { code: 'OUT_OF_STOCK', message: 'msg' } });
  });

  it('maps a class-validator failure to 422 VALIDATION_FAILED with details', async () => {
    const pipe = createValidationPipe();
    const failure: unknown = await pipe
      .transform({ quantity: 0, extra: true }, { type: 'body', metatype: SampleDto })
      .catch((error: unknown) => error);

    const { status, body } = runFilter(failure);

    expect(status).toBe(422);
    expect(body).toEqual({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Request validation failed',
        details: expect.arrayContaining([
          { field: 'productId', messages: [expect.any(String)] },
          { field: 'quantity', messages: [expect.stringContaining('1')] },
          { field: 'extra', messages: [expect.any(String)] },
        ]),
      },
    });
  });

  it('keeps the status of framework HTTP errors and uses the same body shape', () => {
    const { status, body } = runFilter(new NotFoundException('Cannot GET /nope'));

    expect(status).toBe(404);
    expect(body).toEqual({ error: { code: 'NOT_FOUND', message: 'Cannot GET /nope' } });
  });

  it('hides the details of unexpected errors behind a 500', () => {
    const { status, body } = runFilter(new Error('connection string with password'));

    expect(status).toBe(500);
    expect(body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } });
  });

  it.each([
    ['P2028', 'the transaction timed out or could not start in time'],
    ['P2034', 'the transaction hit a write conflict or a deadlock'],
    ['P2024', 'no connection was free in the pool in time'],
  ])('answers 503 SERVICE_BUSY with Retry-After when %s: %s', (code) => {
    const { status, body, headers } = runFilter(prismaError(code));

    expect(status).toBe(503);
    expect(body).toEqual({ error: { code: 'SERVICE_BUSY', message: BUSY_MESSAGE } });
    expect(headers).toEqual({ 'Retry-After': '1' });
  });

  it.each([
    ['P1001', 'the database server cannot be reached', initError('P1001')],
    ['P1017', 'the server closed the connection', prismaError('P1017')],
  ])('answers 503 SERVICE_BUSY when %s: %s', (_code, _what, error) => {
    const { status, body } = runFilter(error);

    expect(status).toBe(503);
    expect(body).toEqual({ error: { code: 'SERVICE_BUSY', message: BUSY_MESSAGE } });
  });

  it('answers a body over the size limit with 413 PAYLOAD_TOO_LARGE and logs no stack', () => {
    const { status, body, errors } = runFilterLogged(
      bodyParserError('request entity too large', 413, 'entity.too.large'),
    );

    expect(status).toBe(413);
    expect(body).toEqual({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large' },
    });
    expect(errors).toHaveLength(0);
  });

  it('answers a body that is not valid JSON with 400 BAD_REQUEST and logs no stack', () => {
    const { status, body, errors } = runFilterLogged(
      bodyParserError('Unexpected token } in JSON', 400, 'entity.parse.failed'),
    );

    expect(status).toBe(400);
    expect(body).toEqual({
      error: { code: 'BAD_REQUEST', message: 'The request body is not valid JSON' },
    });
    expect(errors).toHaveLength(0);
  });

  it('never takes a 5xx status from an unknown error: still a 500', () => {
    const { status } = runFilter(bodyParserError('boom', 502, 'whatever'));

    expect(status).toBe(500);
  });

  it('keeps other database errors a 500 without a Retry-After header', () => {
    const { status, body, headers } = runFilter(prismaError('P2002'));

    expect(status).toBe(500);
    expect(body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } });
    expect(headers).toEqual({});
  });
});

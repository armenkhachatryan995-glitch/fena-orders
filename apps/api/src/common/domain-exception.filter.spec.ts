import { ArgumentsHost, NotFoundException } from '@nestjs/common';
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

function runFilter(exception: unknown): { status: number; body: unknown } {
  const result = { status: 0, body: undefined as unknown };
  const response = {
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
  // Silence the expected error log for the "unknown error" case.
  jest.spyOn(filter['logger'], 'error').mockImplementation(() => undefined);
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
});

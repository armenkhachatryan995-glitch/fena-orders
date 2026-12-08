import { DomainError } from './domain-error';
import { parseIdempotencyKey, replayOrRethrow } from './idempotency';

describe('parseIdempotencyKey', () => {
  it.each([
    'abcd1234efgh5678',
    'A-b_9-xyz_A-b_9-',
    'a'.repeat(128),
    '2f1c9a52-7d1b-4c7e-9d59-0c8f6c0e2a11',
  ])('accepts %s', (key) => {
    expect(parseIdempotencyKey(key)).toBe(key);
  });

  it('ignores surrounding spaces', () => {
    expect(parseIdempotencyKey('  abcd1234efgh5678 ')).toBe('abcd1234efgh5678');
  });

  it.each([undefined, '', '   '])('answers 400 IDEMPOTENCY_KEY_REQUIRED for %p', (missing) => {
    expect(() => parseIdempotencyKey(missing)).toThrow(
      expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REQUIRED', httpStatus: 400 }),
    );
  });

  it.each([
    ['too short to be hard to guess (15 characters)', 'abcd1234efgh567'],
    ['too long', 'a'.repeat(129)],
    ['a space inside', 'abcd1234 efgh5678'],
    ['other characters', 'abcd1234efgh5678!'],
    ['a repeated header', ['abcd1234efgh5678', 'abcd5678efgh1234']],
  ])('answers 422 VALIDATION_FAILED for %s', (_name, key) => {
    const act = () => parseIdempotencyKey(key);

    expect(act).toThrow(DomainError);
    expect(act).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED', httpStatus: 422 }));
  });
});

describe('replayOrRethrow', () => {
  const original = new Error('stock ran out');

  it('returns the stored result when the key was written by another request', async () => {
    await expect(replayOrRethrow(original, async () => 'order-1')).resolves.toBe('order-1');
  });

  it('rethrows the original error when nothing is stored under the key', async () => {
    await expect(replayOrRethrow(original, async () => null)).rejects.toBe(original);
  });

  it('lets a business error of the lookup win: the key belongs to another request', async () => {
    const reused = new DomainError('IDEMPOTENCY_KEY_REUSED', 'reused', 409);

    await expect(
      replayOrRethrow(original, async () => {
        throw reused;
      }),
    ).rejects.toBe(reused);
  });

  it('rethrows the original error when the lookup itself breaks', async () => {
    const lookupBroke = new Error('database is down');

    await expect(
      replayOrRethrow(original, async () => {
        throw lookupBroke;
      }),
    ).rejects.toBe(original);
  });
});

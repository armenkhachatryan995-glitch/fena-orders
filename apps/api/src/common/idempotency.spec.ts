import { DomainError } from './domain-error';
import { parseIdempotencyKey } from './idempotency';

describe('parseIdempotencyKey', () => {
  it.each(['abcd1234', 'A-b_9-xyz', 'a'.repeat(128), '2f1c9a52-7d1b-4c7e-9d59-0c8f6c0e2a11'])(
    'accepts %s',
    (key) => {
      expect(parseIdempotencyKey(key)).toBe(key);
    },
  );

  it('ignores surrounding spaces', () => {
    expect(parseIdempotencyKey('  abcd1234 ')).toBe('abcd1234');
  });

  it.each([undefined, '', '   '])('answers 400 IDEMPOTENCY_KEY_REQUIRED for %p', (missing) => {
    expect(() => parseIdempotencyKey(missing)).toThrow(
      expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REQUIRED', httpStatus: 400 }),
    );
  });

  it.each([
    ['too short', 'abc1234'],
    ['too long', 'a'.repeat(129)],
    ['a space inside', 'abcd 1234'],
    ['other characters', 'abcd1234!'],
    ['a repeated header', ['abcd1234', 'abcd5678']],
  ])('answers 422 VALIDATION_FAILED for %s', (_name, key) => {
    const act = () => parseIdempotencyKey(key);

    expect(act).toThrow(DomainError);
    expect(act).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED', httpStatus: 422 }));
  });
});

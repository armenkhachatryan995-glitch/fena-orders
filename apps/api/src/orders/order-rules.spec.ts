import { availableActions, secondsUntilExpiry } from './order-rules';

const now = new Date('2026-12-03T12:00:00.000Z');
const at = (offsetMs: number) => new Date(now.getTime() + offsetMs);

describe('availableActions', () => {
  it('offers pay while pending and not past expiresAt', () => {
    expect(availableActions({ paymentStatus: 'pending', expiresAt: at(1) }, now)).toEqual(['pay']);
  });

  it('offers nothing at or after expiresAt, even if the expiry job has not run yet', () => {
    expect(availableActions({ paymentStatus: 'pending', expiresAt: at(0) }, now)).toEqual([]);
    expect(availableActions({ paymentStatus: 'pending', expiresAt: at(-1) }, now)).toEqual([]);
  });

  it('offers nothing once the failed payment attempts are used up', () => {
    const pending = { paymentStatus: 'pending' as const, expiresAt: at(60_000) };
    expect(availableActions({ ...pending, failedPaymentAttempts: 9 }, now)).toEqual(['pay']);
    expect(availableActions({ ...pending, failedPaymentAttempts: 10 }, now)).toEqual([]);
    expect(secondsUntilExpiry({ ...pending, failedPaymentAttempts: 10 }, now)).toBe(0);
  });

  it('offers refund for a paid order, whatever expiresAt says', () => {
    expect(availableActions({ paymentStatus: 'paid', expiresAt: at(-60_000) }, now)).toEqual([
      'refund',
    ]);
  });

  it.each(['expired', 'refund_pending', 'refunded'] as const)('offers nothing when %s', (s) => {
    expect(availableActions({ paymentStatus: s, expiresAt: at(60_000) }, now)).toEqual([]);
  });
});

describe('secondsUntilExpiry', () => {
  it('rounds up, so the countdown reaches 0 only when the order can no longer be paid', () => {
    expect(secondsUntilExpiry({ paymentStatus: 'pending', expiresAt: at(600_000) }, now)).toBe(600);
    expect(secondsUntilExpiry({ paymentStatus: 'pending', expiresAt: at(1_001) }, now)).toBe(2);
    expect(secondsUntilExpiry({ paymentStatus: 'pending', expiresAt: at(1) }, now)).toBe(1);
  });

  it('is 0 once past', () => {
    expect(secondsUntilExpiry({ paymentStatus: 'pending', expiresAt: at(0) }, now)).toBe(0);
    expect(secondsUntilExpiry({ paymentStatus: 'pending', expiresAt: at(-5_000) }, now)).toBe(0);
  });

  it('is 0 for an order that is no longer waiting for payment', () => {
    expect(secondsUntilExpiry({ paymentStatus: 'paid', expiresAt: at(300_000) }, now)).toBe(0);
  });
});

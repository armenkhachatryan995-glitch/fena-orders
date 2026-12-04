import { describe, expect, it } from 'vitest';
import { order } from '../test/fixtures';
import { orderCanStillChange } from './hooks';

const email = (status: 'pending' | 'sent' | 'failed') => ({
  type: 'order_confirmation',
  status,
  attempts: 1,
  sentAt: null,
});

describe('orderCanStillChange (decides whether the order page keeps polling)', () => {
  it('polls while the order waits for payment or for its expiry', () => {
    expect(orderCanStillChange(order({ paymentStatus: 'pending' }))).toBe(true);
  });

  it('polls while a refund is in progress', () => {
    expect(orderCanStillChange(order({ paymentStatus: 'refund_pending' }))).toBe(true);
  });

  it('polls a paid order while its confirmation email is still being sent', () => {
    const paid = order({ paymentStatus: 'paid', status: 'confirmed', emails: [email('pending')] });
    expect(orderCanStillChange(paid)).toBe(true);
  });

  it('stops for a paid order whose email is sent or has failed for good', () => {
    const paid = { paymentStatus: 'paid', status: 'confirmed' } as const;
    expect(orderCanStillChange(order({ ...paid, emails: [email('sent')] }))).toBe(false);
    expect(orderCanStillChange(order({ ...paid, emails: [email('failed')] }))).toBe(false);
  });

  it('stops for expired and refunded orders, and before the order has loaded', () => {
    expect(orderCanStillChange(order({ paymentStatus: 'expired', status: 'cancelled' }))).toBe(
      false,
    );
    expect(
      orderCanStillChange(
        order({ paymentStatus: 'refunded', status: 'cancelled', emails: [email('sent')] }),
      ),
    ).toBe(false);
    expect(orderCanStillChange(undefined)).toBe(false);
  });
});

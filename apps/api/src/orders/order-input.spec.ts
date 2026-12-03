import { hashOrderInput, normalizeOrderInput } from './order-input';

const hash = (input: Parameters<typeof normalizeOrderInput>[0]) =>
  hashOrderInput(normalizeOrderInput(input));

describe('hashOrderInput', () => {
  const base = {
    email: 'alice@example.test',
    items: [
      { productId: 'prod_b', quantity: 2 },
      { productId: 'prod_a', quantity: 1 },
    ],
    couponCode: 'SOFA20',
  };

  it('is a SHA-256 hex digest', () => {
    expect(hash(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ignores email case, coupon case, item order and how duplicates are split', () => {
    const same = {
      email: ' Alice@Example.TEST',
      items: [
        { productId: 'prod_a', quantity: 1 },
        { productId: 'prod_b', quantity: 1 },
        { productId: 'prod_b', quantity: 1 },
      ],
      couponCode: 'sofa20 ',
    };

    expect(hash(same)).toBe(hash(base));
  });

  it('treats a missing coupon and a null coupon as the same request', () => {
    const { couponCode: _dropped, ...withoutCoupon } = base;

    expect(hash(withoutCoupon)).toBe(hash({ ...base, couponCode: null }));
  });

  it.each([
    ['email', { ...base, email: 'emma@example.test' }],
    ['quantity', { ...base, items: [base.items[0]!, { productId: 'prod_a', quantity: 2 }] }],
    ['product', { ...base, items: [base.items[0]!, { productId: 'prod_c', quantity: 1 }] }],
    ['coupon', { ...base, couponCode: 'WELCOME10' }],
    ['no coupon', { ...base, couponCode: null }],
  ])('changes when the %s differs', (_name, other) => {
    expect(hash(other)).not.toBe(hash(base));
  });
});

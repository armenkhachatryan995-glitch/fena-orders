import { closeDb, db, resetDb } from './helpers/db';

describe('database constraints', () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await closeDb();
  });

  const createCoupon = (discountPercentage: string) =>
    db.discountCoupon.create({
      data: { customerId: 'cus_emma', code: `TEST${discountPercentage}`, discountPercentage },
    });

  describe('DiscountCoupon.discountPercentage', () => {
    it.each(['0.01', '5.50', '100.00'])('accepts %s', async (percentage) => {
      await expect(createCoupon(percentage)).resolves.toMatchObject({ customerId: 'cus_emma' });
    });

    it.each(['0.00', '-5.00', '100.01'])('rejects %s', async (percentage) => {
      await expect(createCoupon(percentage)).rejects.toThrow(
        /DiscountCoupon_discountPercentage_check/,
      );
    });
  });
});

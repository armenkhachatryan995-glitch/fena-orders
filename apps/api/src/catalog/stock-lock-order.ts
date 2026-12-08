/**
 * The one order in which product rows are locked. EVERY change that touches
 * the stock of several products in one transaction (reserving at order
 * creation, releasing on expiry and on refund) must sort its lines with this
 * comparator first. Transactions that lock the same rows in the same order
 * cannot deadlock; one place that sorts differently breaks that guarantee.
 *
 * Compares code units, so the result does not depend on the locale of the
 * machine and every API and worker instance produces the same order.
 */
export const byProductId = (a: { productId: string }, b: { productId: string }): number =>
  a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0;

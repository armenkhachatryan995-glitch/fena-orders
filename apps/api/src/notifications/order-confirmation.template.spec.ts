import {
  type OrderConfirmationInput,
  renderOrderConfirmation,
} from './order-confirmation.template';

const order: OrderConfirmationInput = {
  id: '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b',
  customerName: 'Alice Carter',
  currency: 'GBP',
  vatRateBps: 2000,
  couponCode: 'SOFA20',
  lines: [
    { productName: 'Oak dining table', quantity: 2, totalMinor: 57_594 },
    { productName: 'Headphones', quantity: 3, totalMinor: 1_234 },
  ],
  subtotalMinor: 61_229,
  discountMinor: 12_000,
  vatMinor: 9_599,
  totalMinor: 58_828,
};

describe('renderOrderConfirmation', () => {
  it('puts a short order reference in the subject', () => {
    const { subject } = renderOrderConfirmation(order);

    expect(subject).toBe('Your order 3F2B8C1E is confirmed');
  });

  it.each(['text', 'html'] as const)(
    'shows the order, every line and the price breakdown in the %s version',
    (version) => {
      const body = renderOrderConfirmation(order)[version];

      expect(body).toContain('Alice Carter');
      expect(body).toContain('3F2B8C1E');
      // The full id too: it is what the order page and support look up.
      expect(body).toContain(order.id);
      expect(body).toContain('Oak dining table');
      expect(body).toContain('2');
      expect(body).toContain('£575.94');
      expect(body).toContain('Headphones');
      expect(body).toContain('£12.34');
      expect(body).toContain('£612.29'); // subtotal
      expect(body).toContain('SOFA20');
      expect(body).toContain('£120.00'); // discount
      expect(body).toContain('VAT (20%)');
      expect(body).toContain('£95.99');
      expect(body).toContain('£588.28'); // total
    },
  );

  it('keeps a line together: quantity, name and line total', () => {
    const { text } = renderOrderConfirmation(order);

    expect(text).toContain('2 x Oak dining table: £575.94');
    expect(text).toContain('3 x Headphones: £12.34');
  });

  it('formats amounts in the currency of the order', () => {
    const euro = renderOrderConfirmation({ ...order, currency: 'EUR', vatRateBps: 2300 });

    expect(euro.text).toContain('€12.34');
    expect(euro.html).toContain('€12.34');
    expect(euro.text).toContain('VAT (23%)');
    expect(euro.text).not.toContain('£');
  });

  it('shows a VAT rate that is not a whole percentage', () => {
    expect(renderOrderConfirmation({ ...order, vatRateBps: 1350 }).text).toContain('VAT (13.5%)');
  });

  it('leaves out the discount when there is none', () => {
    const plain = renderOrderConfirmation({ ...order, couponCode: null, discountMinor: 0 });

    expect(plain.text).not.toContain('Discount');
    expect(plain.html).not.toContain('Discount');
  });

  it('escapes every dynamic value in the HTML version', () => {
    const { html, text } = renderOrderConfirmation({
      ...order,
      customerName: 'Al <b>ice</b> & "Co"',
      couponCode: "<img src=x onerror='x'>",
      lines: [{ productName: '<script>alert(1)</script>', quantity: 1, totalMinor: 100 }],
    });

    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('Al &lt;b&gt;ice&lt;/b&gt; &amp; &quot;Co&quot;');
    expect(html).toContain('&lt;img src=x onerror=&#39;x&#39;&gt;');
    expect(html).not.toContain('<img');
    // Plain text has no markup to break out of: values are shown as they are.
    expect(text).toContain('<script>alert(1)</script>');
  });
});

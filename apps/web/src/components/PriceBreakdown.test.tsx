import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PriceSummary } from '../api/types';
import { PriceBreakdown } from './PriceBreakdown';

// Deliberately NOT self-consistent (the total is not subtotal - discount + VAT):
// the component must print the server's numbers, not work them out.
const summary: PriceSummary = {
  currency: 'GBP',
  vatRateBps: 2000,
  coupon: { code: 'SOFA20', discountPercentage: 20, category: 'furniture' },
  subtotalMinor: 38635,
  discountMinor: 6980,
  vatMinor: 6331,
  totalMinor: 99999,
};

const row = (name: RegExp) => screen.getByText(name).closest('div') as HTMLElement;

describe('PriceBreakdown', () => {
  it('shows subtotal, discount with the coupon, VAT with its rate, and the total', () => {
    render(<PriceBreakdown summary={summary} />);

    expect(within(row(/^Subtotal/)).getByText('£386.35')).toBeInTheDocument();
    expect(within(row(/^Discount/)).getByText('-£69.80')).toBeInTheDocument();
    expect(row(/^Discount/)).toHaveTextContent('SOFA20');
    expect(row(/^Discount/)).toHaveTextContent('20% off furniture');
    expect(within(row(/^VAT/)).getByText('£63.31')).toBeInTheDocument();
    expect(row(/^VAT/)).toHaveTextContent('VAT (20%)');
    expect(within(row(/^Total/)).getByText('£999.99')).toBeInTheDocument();
  });

  it('uses the currency and VAT rate of the summary', () => {
    render(
      <PriceBreakdown
        summary={{ ...summary, currency: 'EUR', vatRateBps: 2300, coupon: null, discountMinor: 0 }}
      />,
    );

    expect(row(/^VAT/)).toHaveTextContent('VAT (23%)');
    expect(within(row(/^Total/)).getByText('€999.99')).toBeInTheDocument();
  });

  it('has no discount row when no coupon was applied', () => {
    render(<PriceBreakdown summary={{ ...summary, coupon: null, discountMinor: 0 }} />);

    expect(screen.queryByText(/^Discount/)).not.toBeInTheDocument();
  });

  it('shows placeholders, not zeros, while there is no price yet', () => {
    render(<PriceBreakdown summary={undefined} />);

    expect(within(row(/^Total/)).getByText('—')).toBeInTheDocument();
    expect(screen.queryByText(/£0\.00/)).not.toBeInTheDocument();
  });
});

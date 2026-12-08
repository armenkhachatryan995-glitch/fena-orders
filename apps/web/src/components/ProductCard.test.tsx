import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { Product } from '../api/types';
import { PRODUCTS } from '../test/fixtures';
import { ProductCard } from './ProductCard';

const [LAMP, ARMCHAIR] = PRODUCTS.products as [Product, Product];

function renderCard(product: Product) {
  function Harness() {
    const [quantity, setQuantity] = useState(0);
    return (
      <ul>
        <ProductCard
          product={product}
          currency="GBP"
          quantity={quantity}
          onQuantityChange={setQuantity}
        />
      </ul>
    );
  }
  render(<Harness />);
}

describe('ProductCard', () => {
  it('keeps focus in the card when "Add" becomes the stepper and back', async () => {
    renderCard(LAMP);

    await userEvent.click(screen.getByRole('button', { name: 'Add Desk Lamp to basket' }));
    // "Add" is gone; "+" is where the next press continues what was started.
    expect(screen.getByRole('button', { name: 'Increase quantity of Desk Lamp' })).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: 'Decrease quantity of Desk Lamp' }));
    expect(screen.getByRole('button', { name: 'Add Desk Lamp to basket' })).toHaveFocus();
  });

  it('focuses "−" after "Add" when the single unit in stock is already in the basket', async () => {
    renderCard(ARMCHAIR);

    await userEvent.click(screen.getByRole('button', { name: 'Add Reading Armchair to basket' }));

    expect(
      screen.getByRole('button', { name: 'Increase quantity of Reading Armchair' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Decrease quantity of Reading Armchair' }),
    ).toHaveFocus();
  });

  it('gives the disabled "Unavailable" button its reason', () => {
    renderCard({ ...LAMP, inStock: 0, orderable: false, reason: 'OUT_OF_STOCK' });

    const button = screen.getByRole('button', { name: 'Unavailable' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('Out of stock');
  });
});

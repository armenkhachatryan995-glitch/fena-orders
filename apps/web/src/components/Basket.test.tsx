import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { BasketItem } from '../api/types';
import { PRODUCTS } from '../test/fixtures';
import { Basket } from './Basket';

/** The basket with real state around it, as a page holds it. */
function renderBasket(initial: BasketItem[]) {
  const onEmptied = vi.fn();
  function Harness() {
    const [items, setItems] = useState(initial);
    return (
      <Basket
        items={items}
        products={PRODUCTS.products}
        currency="GBP"
        onEmptied={onEmptied}
        onQuantityChange={(productId, quantity) =>
          setItems((current) =>
            current
              .map((item) => (item.productId === productId ? { productId, quantity } : item))
              .filter((item) => item.quantity > 0),
          )
        }
      />
    );
  }
  render(<Harness />);
  return { onEmptied };
}

const LAMP = { productId: 'prod_desk_lamp', quantity: 1 };
const ARMCHAIR = { productId: 'prod_last_armchair', quantity: 1 };
const line = (name: string) => screen.getByText(name).closest('li');

describe('Basket focus', () => {
  it('moves focus to the line that takes the place of a removed line', async () => {
    renderBasket([LAMP, ARMCHAIR]);

    await userEvent.click(screen.getByRole('button', { name: 'Remove Desk Lamp from basket' }));

    expect(screen.queryByText('Desk Lamp')).not.toBeInTheDocument();
    expect(line('Reading Armchair')).toHaveFocus();
  });

  it('moves focus to the previous line when the last line is removed with "−"', async () => {
    renderBasket([LAMP, ARMCHAIR]);

    await userEvent.click(
      screen.getByRole('button', { name: 'Decrease quantity of Reading Armchair' }),
    );

    expect(line('Desk Lamp')).toHaveFocus();
  });

  it('keeps focus on "−" while the line stays, and reports when the basket is emptied', async () => {
    const { onEmptied } = renderBasket([{ ...LAMP, quantity: 2 }]);
    const minus = screen.getByRole('button', { name: 'Decrease quantity of Desk Lamp' });

    await userEvent.click(minus);
    expect(minus).toHaveFocus();
    expect(onEmptied).not.toHaveBeenCalled();

    await userEvent.click(minus);
    // Nothing of the basket is left to focus: the page decides where focus goes.
    expect(onEmptied).toHaveBeenCalledTimes(1);
  });
});

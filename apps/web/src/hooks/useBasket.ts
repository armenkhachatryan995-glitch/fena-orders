import { useCallback, useEffect, useState } from 'react';
import type { BasketItem } from '../api/types';
import { readSession, writeSession } from '../lib/storage';

/** The largest quantity per product the API accepts (MAX_ITEM_QUANTITY there). */
export const MAX_QUANTITY = 999;

export interface Basket {
  items: BasketItem[];
  quantityOf: (productId: string) => number;
  /** Sets the quantity of a product; 0 removes it. */
  setQuantity: (productId: string, quantity: number) => void;
  clear: () => void;
}

// Keyed by email: switching customer on a shared tab must not show (or order)
// the previous customer's basket.
const storageKey = (email: string) => `fena.basket.${email}`;

const isBasketItem = (value: unknown): value is BasketItem => {
  if (typeof value !== 'object' || value === null) return false;
  const { productId, quantity } = value as Record<string, unknown>;
  return (
    typeof productId === 'string' &&
    typeof quantity === 'number' &&
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    quantity <= MAX_QUANTITY
  );
};

const NO_ITEMS: BasketItem[] = [];

/** Stored data is untrusted (old format, edited by hand): anything odd is an empty basket. */
function load(email: string): BasketItem[] {
  const stored = readSession<unknown>(storageKey(email));
  return Array.isArray(stored) && stored.every(isBasketItem) ? stored : [];
}

/**
 * The basket of one customer: product ids and quantities only. It holds no
 * prices; those always come from the server (product list, quote, order).
 */
export function useBasket(email: string): Basket {
  const [state, setState] = useState(() => ({ email, items: load(email) }));

  // A different customer: swap to their basket during this render, so the
  // previous customer's lines are never shown or saved under the new email.
  // (React's documented way to reset state when a prop changes.)
  if (state.email !== email) {
    setState({ email, items: load(email) });
  }
  const items = state.email === email ? state.items : NO_ITEMS;

  useEffect(() => {
    writeSession(storageKey(state.email), state.items);
  }, [state]);

  const setQuantity = useCallback((productId: string, quantity: number) => {
    const wanted = Math.min(Math.max(Math.trunc(quantity), 0), MAX_QUANTITY);
    setState((current) => {
      const exists = current.items.some((item) => item.productId === productId);
      let next: BasketItem[];
      if (wanted === 0) {
        next = current.items.filter((item) => item.productId !== productId);
      } else if (exists) {
        // Replace in place so the line keeps its position on screen.
        next = current.items.map((item) =>
          item.productId === productId ? { productId, quantity: wanted } : item,
        );
      } else {
        next = [...current.items, { productId, quantity: wanted }];
      }
      return { email: current.email, items: next };
    });
  }, []);

  const clear = useCallback(() => {
    // Written right away, not left to the effect above: clear() is called just
    // before navigating away after an order, and an unmounted component's
    // effects do not run. The stored basket must be empty all the same.
    writeSession(storageKey(email), []);
    setState({ email, items: [] });
  }, [email]);

  const quantityOf = useCallback(
    (productId: string) => items.find((item) => item.productId === productId)?.quantity ?? 0,
    [items],
  );

  return { items, quantityOf, setQuantity, clear };
}

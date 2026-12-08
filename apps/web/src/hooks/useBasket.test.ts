import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MAX_ITEM_QUANTITY } from '@fena/shared';
import { useBasket } from './useBasket';

const ALICE = 'alice@example.test';
const BRIAN = 'brian@example.test';

describe('useBasket', () => {
  it('starts empty', () => {
    const { result } = renderHook(() => useBasket(ALICE));

    expect(result.current.items).toEqual([]);
    expect(result.current.quantityOf('prod_desk_lamp')).toBe(0);
  });

  it('adds a product, changes its quantity and removes it', () => {
    const { result } = renderHook(() => useBasket(ALICE));

    act(() => result.current.setQuantity('prod_desk_lamp', 1));
    act(() => result.current.setQuantity('prod_usb_cable', 2));
    expect(result.current.items).toEqual([
      { productId: 'prod_desk_lamp', quantity: 1 },
      { productId: 'prod_usb_cable', quantity: 2 },
    ]);

    act(() => result.current.setQuantity('prod_desk_lamp', 4));
    expect(result.current.quantityOf('prod_desk_lamp')).toBe(4);
    // Changing a quantity keeps the line where it was.
    expect(result.current.items[0]).toEqual({ productId: 'prod_desk_lamp', quantity: 4 });

    act(() => result.current.setQuantity('prod_desk_lamp', 0));
    expect(result.current.items).toEqual([{ productId: 'prod_usb_cable', quantity: 2 }]);
  });

  it('never holds a quantity above the limit the API accepts', () => {
    const { result } = renderHook(() => useBasket(ALICE));

    act(() => result.current.setQuantity('prod_usb_cable', 5000));

    expect(result.current.quantityOf('prod_usb_cable')).toBe(MAX_ITEM_QUANTITY);
  });

  it('survives a reload: a new hook reads what the last one stored', () => {
    const first = renderHook(() => useBasket(ALICE));
    act(() => first.result.current.setQuantity('prod_desk_lamp', 3));
    first.unmount();

    const second = renderHook(() => useBasket(ALICE));

    expect(second.result.current.items).toEqual([{ productId: 'prod_desk_lamp', quantity: 3 }]);
  });

  it('keeps one basket per email', () => {
    const { result, rerender } = renderHook(({ email }) => useBasket(email), {
      initialProps: { email: ALICE },
    });
    act(() => result.current.setQuantity('prod_desk_lamp', 3));

    rerender({ email: BRIAN });
    expect(result.current.items).toEqual([]);
    act(() => result.current.setQuantity('prod_eu_adapter', 1));

    rerender({ email: ALICE });
    expect(result.current.items).toEqual([{ productId: 'prod_desk_lamp', quantity: 3 }]);
  });

  it('clear empties the basket and the stored copy', () => {
    const first = renderHook(() => useBasket(ALICE));
    act(() => first.result.current.setQuantity('prod_desk_lamp', 3));
    act(() => first.result.current.clear());
    expect(first.result.current.items).toEqual([]);
    first.unmount();

    expect(renderHook(() => useBasket(ALICE)).result.current.items).toEqual([]);
  });

  it('ignores stored data that is not a basket', () => {
    window.sessionStorage.setItem(`fena.basket.${ALICE}`, '{"not":"a basket"');
    expect(renderHook(() => useBasket(ALICE)).result.current.items).toEqual([]);

    window.sessionStorage.setItem(
      `fena.basket.${ALICE}`,
      JSON.stringify([{ productId: 'prod_desk_lamp', quantity: -2 }, { productId: 7 }]),
    );
    expect(renderHook(() => useBasket(ALICE)).result.current.items).toEqual([]);
  });

  it('keeps working when sessionStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    const { result } = renderHook(() => useBasket(ALICE));

    act(() => result.current.setQuantity('prod_desk_lamp', 2));

    expect(result.current.items).toEqual([{ productId: 'prod_desk_lamp', quantity: 2 }]);
  });
});

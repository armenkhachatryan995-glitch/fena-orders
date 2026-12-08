import { useCallback, useRef } from 'react';

/**
 * Where focus goes when the last basket line is removed. The basket then
 * disappears together with the button that was pressed, and only the page
 * knows what it shows instead ("Your basket is empty").
 *
 * Use: pass `onEmptied` to <Basket> and put `ref` (with `tabIndex={-1}`) on
 * the element that replaces the basket. It is focused once, when it appears
 * right after the basket was emptied from inside; never on a normal page load.
 */
export function useEmptiedFocus(): {
  onEmptied: () => void;
  ref: (element: HTMLElement | null) => void;
} {
  const emptied = useRef(false);
  const onEmptied = useCallback(() => {
    emptied.current = true;
  }, []);
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element || !emptied.current) return;
    emptied.current = false;
    element.focus();
  }, []);
  return { onEmptied, ref };
}

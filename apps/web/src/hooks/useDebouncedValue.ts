import { useEffect, useState } from 'react';

/**
 * Returns `value`, but only after it has stopped changing for `delayMs`.
 * Used so that tapping "+" five times asks for one quote, not five.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    // A newer value (or leaving the page) cancels the pending update.
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

import { useEffect, useRef, useState } from 'react';

interface Props {
  /** `secondsUntilExpiry` from the API: time left on the SERVER clock when it answered. */
  seconds: number;
  /** Changes whenever a new answer arrived (the query's `dataUpdatedAt`), even with equal seconds. */
  syncedAt: number;
  /** Called once when the countdown reaches zero, so the page can ask the server. */
  onElapsed: () => void;
}

// Checked four times a second so the display never lags a visible second behind.
const TICK_MS = 250;

function formatDuration(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Time left to pay. The deadline is decided on the database clock, and the
 * browser's clock may be minutes (or years) off, so this never computes
 * `expiresAt - Date.now()`. It starts from the server's "seconds left" and
 * subtracts the time that passed locally since then, measured with
 * `performance.now()`: a monotonic stopwatch that ignores clock changes.
 * Each poll brings a fresh server value and restarts the stopwatch.
 *
 * It is a display only. Whether the order can be paid is the server's call
 * (`availableActions`); at zero this asks the server via `onElapsed`.
 */
export function ExpiryCountdown({ seconds, syncedAt, onElapsed }: Props) {
  const [remaining, setRemaining] = useState(seconds);
  const elapsedReported = useRef(false);
  // The latest callback without restarting the timer when the parent re-renders.
  const onElapsedRef = useRef(onElapsed);
  useEffect(() => {
    onElapsedRef.current = onElapsed;
  });

  useEffect(() => {
    const startedAt = performance.now();
    if (seconds > 0) elapsedReported.current = false;

    const tick = () => {
      const passed = Math.floor((performance.now() - startedAt) / 1000);
      const left = Math.max(seconds - passed, 0);
      setRemaining(left);
      if (left === 0) {
        clearInterval(timer);
        if (!elapsedReported.current) {
          elapsedReported.current = true;
          onElapsedRef.current();
        }
      }
    };

    const timer = setInterval(tick, TICK_MS);
    tick();
    return () => clearInterval(timer);
  }, [seconds, syncedAt]);

  return (
    // role="timer" is not announced on every tick, which would be unusable.
    <span className="countdown numeric" role="timer">
      {remaining > 0 ? formatDuration(remaining) : 'Expired, updating…'}
    </span>
  );
}

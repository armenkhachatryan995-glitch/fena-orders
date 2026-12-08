import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExpiryCountdown } from './ExpiryCountdown';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('ExpiryCountdown', () => {
  it('shows the time the server reported and counts down', () => {
    render(<ExpiryCountdown seconds={125} syncedAt={1} onElapsed={() => undefined} />);
    expect(screen.getByRole('timer')).toHaveTextContent('2:05');

    advance(5_000);
    expect(screen.getByRole('timer')).toHaveTextContent('2:00');

    advance(61_000);
    expect(screen.getByRole('timer')).toHaveTextContent('0:59');
  });

  it('calls onElapsed exactly once when it reaches zero', () => {
    const onElapsed = vi.fn();
    render(<ExpiryCountdown seconds={3} syncedAt={1} onElapsed={onElapsed} />);

    advance(2_000);
    expect(onElapsed).not.toHaveBeenCalled();

    advance(1_000);
    expect(onElapsed).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('timer')).toHaveTextContent('Expired, updating…');

    advance(60_000);
    expect(onElapsed).toHaveBeenCalledTimes(1);
  });

  it('is driven by the server value, not by the wall clock of the browser', () => {
    // A browser whose clock is a year ahead: `expiresAt - Date.now()` would be
    // hugely negative and show an order with 10 minutes left as expired.
    vi.setSystemTime(new Date('2027-12-04T10:00:00Z'));
    const onElapsed = vi.fn();
    render(<ExpiryCountdown seconds={600} syncedAt={1} onElapsed={onElapsed} />);
    expect(screen.getByRole('timer')).toHaveTextContent('10:00');

    advance(10_000);
    expect(screen.getByRole('timer')).toHaveTextContent('9:50');

    // The wall clock jumps (user changes it, NTP correction, laptop wakes up).
    vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
    advance(10_000);

    expect(screen.getByRole('timer')).toHaveTextContent('9:40');
    expect(onElapsed).not.toHaveBeenCalled();
  });

  it('starts again from a newer server value', () => {
    const { rerender } = render(
      <ExpiryCountdown seconds={100} syncedAt={1} onElapsed={() => undefined} />,
    );
    advance(10_000);
    expect(screen.getByRole('timer')).toHaveTextContent('1:30');

    // A poll answered: the server says 95 seconds are left.
    rerender(<ExpiryCountdown seconds={95} syncedAt={2} onElapsed={() => undefined} />);
    expect(screen.getByRole('timer')).toHaveTextContent('1:35');

    advance(5_000);
    expect(screen.getByRole('timer')).toHaveTextContent('1:30');
  });

  it('stops its timer when it leaves the page', () => {
    const onElapsed = vi.fn();
    const { unmount } = render(<ExpiryCountdown seconds={2} syncedAt={1} onElapsed={onElapsed} />);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
    advance(10_000);
    expect(onElapsed).not.toHaveBeenCalled();
  });
});

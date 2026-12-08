import type { PaymentAttempt } from '../api/types';
import { formatDateTime } from '../lib/dates';
import { Badge } from './StatusBadge';

/** Payment attempts as the API lists them: newest first. */
export function PaymentAttempts({ attempts }: { attempts: PaymentAttempt[] }) {
  if (attempts.length === 0) {
    return <p className="muted">No payment attempts yet.</p>;
  }

  return (
    <ul className="events">
      {attempts.map((attempt) => (
        <li key={attempt.id} className="event">
          <Badge
            text={attempt.outcome === 'succeeded' ? 'Succeeded' : 'Failed'}
            tone={attempt.outcome === 'succeeded' ? 'success' : 'danger'}
          />
          <span className="event-text">{attempt.failureReason ?? 'Payment accepted'}</span>
          <time className="muted small" dateTime={attempt.createdAt}>
            {formatDateTime(attempt.createdAt)}
          </time>
        </li>
      ))}
    </ul>
  );
}

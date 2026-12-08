import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { SYSTEM_POLL_MS, queryKeys, systemToolsDisabled, useSystemOverview } from '../api/hooks';
import type { Job, JobState, OutboxEvent, QueueOverview, SystemEmail } from '../api/types';
import { ErrorBlock, InlineError } from '../components/ErrorBlock';
import { Badge } from '../components/StatusBadge';
import { formatTime } from '../lib/dates';
import { EMAIL_STATUS, type Tone, shortId } from '../lib/labels';

const JOB_STATES: JobState[] = ['waiting', 'delayed', 'active', 'completed', 'failed'];
const JOB_TONE: Record<JobState, Tone> = {
  waiting: 'info',
  delayed: 'warning',
  active: 'info',
  completed: 'success',
  failed: 'danger',
};

/** Job data and outbox payloads are small JSON objects; shown as they are. */
const asJson = (value: unknown): string => JSON.stringify(value);

/**
 * What happens behind the API: outbox rows, queue jobs and emails. For the
 * reviewer of this assessment only; a real shop would not expose it.
 */
export function SystemPage() {
  const queryClient = useQueryClient();
  const overview = useSystemOverview();
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.system() });

  // The value the user just asked for, set in the click handler itself. The
  // mutation's own state reaches React one tick later, and in between a
  // controlled checkbox would show the old value: the switch would bounce.
  const [requestedFailureMode, setRequestedFailureMode] = useState<boolean | null>(null);
  const failureSwitch = useMutation({
    mutationFn: (enabled: boolean) => api.setEmailFailure(enabled),
    // Held until the overview has been reloaded, so it never shows an old value.
    onSettled: async () => {
      await refresh();
      setRequestedFailureMode(null);
    },
  });
  const retry = useMutation({
    mutationFn: (orderId: string) => api.retryEmail(orderId),
    onSettled: refresh,
  });

  if (overview.isPending) return <p className="loading">Loading the system overview…</p>;
  if (systemToolsDisabled(overview.error)) {
    return (
      <div className="empty">
        <h1>System tools are disabled</h1>
        <p>
          The API runs without the demo tools. Start it with ENABLE_SYSTEM_TOOLS=true to see queues,
          the outbox and emails here.
        </p>
      </div>
    );
  }
  // Keep the last good overview on screen if one poll fails; say so above it.
  if (!overview.data) {
    return <ErrorBlock error={overview.error} onRetry={() => void overview.refetch()} />;
  }

  const { emailFailureMode, mailInboxUrl, outbox, queues, emails } = overview.data;
  const failureShown = requestedFailureMode ?? emailFailureMode;

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>System</h1>
          <p>Background work behind the shop. Refreshes every {SYSTEM_POLL_MS / 1_000} seconds.</p>
        </div>
        <a href={mailInboxUrl} target="_blank" rel="noreferrer">
          Open Mailpit (sent emails)
        </a>
      </div>

      <p className="notice notice-warning">
        <span className="notice-title">Demo tool, not a customer feature</span>
        <span>
          It shows internals (customer emails, raw errors) and has no access control. It exists only
          when the API runs with ENABLE_SYSTEM_TOOLS=true.
        </span>
      </p>

      {overview.isError && (
        <ErrorBlock title="The overview could not be refreshed" error={overview.error} />
      )}

      <section className="card stack" aria-labelledby="system-switch">
        <h2 id="system-switch">Email failure switch</h2>
        <label className="choice">
          <input
            type="checkbox"
            role="switch"
            checked={failureShown}
            disabled={failureSwitch.isPending}
            onChange={(event) => {
              setRequestedFailureMode(event.target.checked);
              failureSwitch.mutate(event.target.checked);
            }}
          />
          <span>
            <strong>Make email sending fail on purpose</strong>
            <span className="choice-note">
              {failureShown
                ? 'ON: every send fails, so retries and backoff can be watched. Payments still succeed.'
                : 'OFF: emails are delivered to Mailpit.'}
            </span>
          </span>
        </label>
        {failureSwitch.isError && <InlineError error={failureSwitch.error} />}
      </section>

      <section className="stack" aria-labelledby="system-queues">
        <h2 id="system-queues">Queues</h2>
        {queues.redis === 'unavailable' ? (
          <p className="notice notice-warning">
            Redis did not answer, so queue jobs cannot be listed right now. Orders are not affected:
            their events wait in the outbox below.
          </p>
        ) : (
          <div className="queue-grid">
            {queues.queues.map((queue) => (
              <QueueCard key={queue.name} queue={queue} />
            ))}
          </div>
        )}
      </section>

      <section className="stack" aria-labelledby="system-emails">
        <h2 id="system-emails">Confirmation emails</h2>
        {retry.isError && <InlineError error={retry.error} />}
        {retry.isSuccess && (
          <p className="notice notice-success" role="status">
            The email for order {shortId(retry.data.orderId)} is queued again.
          </p>
        )}
        {emails.length === 0 ? (
          <p className="card muted">No emails yet. Pay an order to create one.</p>
        ) : (
          <div className="card table-wrap">
            <table className="table table-cards table-wide">
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Recipient</th>
                  <th scope="col">Status</th>
                  <th scope="col">Attempts</th>
                  <th scope="col">Last error</th>
                  <th scope="col">Sent</th>
                  <th scope="col">Last activity</th>
                  <th scope="col">
                    <span className="visually-hidden">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {emails.map((email) => (
                  <EmailRow
                    key={`${email.orderId}-${email.type}`}
                    email={email}
                    retrying={retry.isPending}
                    onRetry={() => retry.mutate(email.orderId)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="stack" aria-labelledby="system-outbox">
        <div>
          <h2 id="system-outbox">Outbox</h2>
          <p className="muted">
            Events written in the same transaction as the change they describe, then moved to a
            queue by the relay.
          </p>
        </div>
        <dl className="counts counts-compact">
          <div>
            <dt>waiting for the relay</dt>
            <dd className="numeric">{outbox.unpublished}</dd>
          </div>
          <div>
            <dt>dead letters</dt>
            <dd className="numeric">{outbox.deadLettered}</dd>
          </div>
        </dl>
        {outbox.events.length === 0 ? (
          <p className="card muted">No events yet.</p>
        ) : (
          <div className="card table-wrap">
            <table className="table table-cards table-wide">
              <thead>
                <tr>
                  <th scope="col">Event</th>
                  <th scope="col">Payload</th>
                  <th scope="col">Created</th>
                  <th scope="col">State</th>
                  <th scope="col">Failed tries</th>
                  <th scope="col">Last error</th>
                </tr>
              </thead>
              <tbody>
                {outbox.events.map((event) => (
                  <OutboxRow key={event.id} event={event} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function QueueCard({ queue }: { queue: QueueOverview }) {
  return (
    <section className="card stack" aria-label={`Queue ${queue.name}`}>
      <h3>{queue.name}</h3>
      <dl className="counts">
        {JOB_STATES.map((state) => (
          <div key={state}>
            <dt>{state}</dt>
            <dd className="numeric">{queue.counts[state]}</dd>
          </div>
        ))}
      </dl>
      {queue.jobs.length === 0 ? (
        <p className="muted small">No jobs.</p>
      ) : (
        <ul className="jobs">
          {queue.jobs.map((job) => (
            <JobItem key={job.id} job={job} />
          ))}
        </ul>
      )}
    </section>
  );
}

function JobItem({ job }: { job: Job }) {
  return (
    <li className="job">
      <div className="row row-between">
        <Badge text={job.state} tone={JOB_TONE[job.state]} />
        <span className="muted small numeric">
          attempts <span>{`${job.attemptsMade} of ${job.maxAttempts}`}</span>,{' '}
          {formatTime(job.createdAt)}
        </span>
      </div>
      <p className="small">{job.name}</p>
      <p className="mono muted">{asJson(job.data)}</p>
      {job.failedReason && <p className="inline-error small">{job.failedReason}</p>}
    </li>
  );
}

interface EmailRowProps {
  email: SystemEmail;
  retrying: boolean;
  onRetry: () => void;
}

function EmailRow({ email, retrying, onRetry }: EmailRowProps) {
  return (
    <tr>
      <td data-label="Order">
        <Link to={`/orders/${email.orderId}`} className="numeric table-link">
          {shortId(email.orderId)}
        </Link>
      </td>
      <td data-label="Recipient">{email.recipient}</td>
      <td data-label="Status">
        <Badge {...EMAIL_STATUS[email.status]} />
      </td>
      <td data-label="Attempts" className="numeric">
        {email.attempts}
      </td>
      <td data-label="Last error">{email.lastError ?? '—'}</td>
      <td data-label="Sent">{email.sentAt ? formatTime(email.sentAt) : '—'}</td>
      <td data-label="Last activity">{formatTime(email.lastActivityAt)}</td>
      <td data-label="Action">
        {/* The server decides whether a retry makes sense; a sent email needs none. */}
        {email.status !== 'sent' && (
          <button
            type="button"
            className="button button-secondary"
            disabled={retrying}
            aria-label={`Retry email for order ${shortId(email.orderId)}`}
            onClick={onRetry}
          >
            Retry
          </button>
        )}
      </td>
    </tr>
  );
}

function OutboxRow({ event }: { event: OutboxEvent }) {
  const state = event.failedAt
    ? ({ text: 'Dead letter', tone: 'danger' } as const)
    : event.publishedAt
      ? ({ text: 'Published', tone: 'success' } as const)
      : ({ text: 'Waiting', tone: 'warning' } as const);

  return (
    <tr>
      <td data-label="Event">{event.type}</td>
      <td data-label="Payload" className="mono">
        {asJson(event.payload)}
      </td>
      <td data-label="Created">{formatTime(event.createdAt)}</td>
      <td data-label="State">
        <Badge {...state} />
      </td>
      <td data-label="Failed tries" className="numeric">
        {event.attempts}
      </td>
      <td data-label="Last error">{event.lastError ?? '—'}</td>
    </tr>
  );
}

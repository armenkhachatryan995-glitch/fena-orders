# Production readiness

Answers section 8.6 of the brief: what would be needed to deploy and operate this system. None
of it is done here. The order is the order in which I would do it.

## Must have before launch

**Authentication and authorisation**

- Real customer login (the existing project's, or an identity provider). The customer comes
  from the session, never from an `email` field or query parameter.
- Every order read, payment and refund checks that the order belongs to the caller.
- Remove the System tools (`ENABLE_SYSTEM_TOOLS=false`) or put them behind staff login on an
  internal network. The email retry becomes a support tool with an audit trail.

**Real payment provider**

- Replace the simulated outcome with a provider call. Our `Idempotency-Key` handling stays; the
  provider gets its own idempotency key per attempt.
- The payment result arrives by signed webhook. Verify the signature, store the event id and
  ignore repeats. The webhook handler runs the same conditional update as today's "succeed".
- Decide what happens when money arrives after the order expired (refund it automatically).
- Refund: the worker calls the provider with the refund id as idempotency key, where the
  simulated wait is now. The refund sweep makes the same call.
- A daily reconciliation job compares our orders and refunds with the provider's report.

**Real email provider**

- Use the provider's HTTP API and pass the notification id as idempotency key. That closes the
  duplicate window that plain SMTP leaves open. Over SMTP: TLS and credentials.
- Handle bounces and complaints by webhook. Set up SPF, DKIM and DMARC for the sender domain.
  A hard bounce should end the email sweep's retries at once, not after 24 hours.

**Database**

- Run migrations as a separate step of the deploy, before the new version starts, never from
  the application. Use expand and contract: add first, deploy, remove later.
- Connection pooling (PgBouncer or the cloud provider's) and a pool size per instance that
  fits the database limit. Statement and lock timeouts.
- Automated backups with point-in-time recovery, and a restore test on a schedule.
- No seed in production. The seed is demo data.

**Observability**

- Structured JSON logs with a request id and the order id, passed from the API through the
  outbox row into the job, so one order can be followed across processes.
- Metrics and alerts on: age of the oldest unpublished outbox row, dead-lettered outbox rows,
  queue depth and failed jobs per queue, orders expired by the sweep instead of the job,
  refunds completed by the sweep, emails in `failed`, HTTP error rate and latency, 503
  `SERVICE_BUSY` answers.
- Health checks: liveness as today, plus readiness that checks the database.
- Error tracking.

**Security and abuse**

- Rate limits at the load balancer and per customer, especially on order creation: an unpaid
  order holds stock for the whole payment window.
- TLS everywhere, CORS limited to the real origin. The API sets three basic headers by hand
  (`nosniff`, `Referrer-Policy`, `X-Frame-Options`); the full set (CSP, HSTS) comes from
  `helmet` or the edge proxy.
- Swagger (`/docs`) is public today. In production: behind staff login, or not served at all.
- Postgres and Redis are not published by the production deployment at all (compose binds
  them to `127.0.0.1` for development), and they get real credentials.
- Secrets from a secrets manager, not from `.env`. Separate database users for the API, the
  worker and migrations.
- Dependency and image scanning, automated. `npm audit --omit=dev` on 2026-12-04 reports 7
  vulnerable packages (6 high, 1 moderate): `react-router` 6, `zod` 3 (used only to parse the environment
  at start-up) and the Prisma CLI's own dependencies (in the image for migrations, not on the
  request path). Each fix is a major version upgrade: a pre-launch item, not done here.
- Node 20 passed its end of life in April 2026. The repository pins it because it was built and
  tested on it; move to the current LTS before production.
- A runtime image without development dependencies.

**Delivery**

- CI as defined in `.github/workflows/ci.yml`, required before merge. Build one image per
  commit and promote the same image through the environments.
- Rolling deploys. Both processes already drain on SIGTERM: the API finishes requests, the
  worker finishes the jobs and the batch in flight.

## Redis: persistence and what happens if its data is lost

Use a managed Redis with a replica and failover, append-only persistence and `noeviction`
(BullMQ requires that keys are never evicted).

If Redis loses all its data, no order, payment or refund is lost, because Redis holds only
jobs and every job can be rebuilt from Postgres:

- Outbox rows not yet published are published when Redis is back.
- Lost expiry jobs: the expiry sweep expires those orders, at most one sweep interval late.
- Lost refund jobs: the refund sweep completes them.
- Lost email jobs: the email sweep queues them again after `EMAIL_SWEEP_AFTER_SECONDS`.

## Next, as load grows

- **Relay.** Polling every second is fine for now. At higher volume read the outbox through
  change data capture (logical replication, for example Debezium) instead of polling.
- **Outbox and job history.** Delete or archive published outbox rows after some days;
  partition the table by date so that this is cheap.
- **Reads.** Send order lists to a read replica. Move from offset to keyset pagination.
- **Load test** the stock guard and the pay against expire race at production concurrency, and
  measure lock waits on popular products.
- **Worker pools.** Separate worker deployments per queue, so that an email backlog does not
  delay expiry.
- **Live updates.** Replace polling of the order page with server-sent events if it matters.

## Data and compliance

- Retention rules for personal data: customer emails in orders, in email logs and in job
  payloads. Jobs carry only the order id (and the deadline) today, so Redis holds no personal
  data.
- An audit trail of status changes (who, when, why). Today only the current state, payment
  attempts and the refund row are stored.
- Payment data stays with the provider; we store references only.
- Multi-region and disaster recovery targets, once the business sets them.

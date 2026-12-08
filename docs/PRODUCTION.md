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
  fits the database limit. Prisma 6 opens up to `num_physical_cpus × 2 + 1` connections per
  process by default: 9 on a 4-core host. Six API and four worker processes are then 90 of
  Postgres's default `max_connections` of 100, before migrations, a console or a deploy that
  briefly runs old and new side by side. Set `connection_limit` in `DATABASE_URL` per process
  (for example 5) and size it from the instance counts. A worker needs more than it seems: each
  of its three queues runs 5 jobs at a time, plus the relay and three sweeps; a pool that is too
  small shows as `P2024` (a 503 in the API, a retried job in the worker).
- Statement and lock timeouts.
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

- Rate limits at the load balancer, per customer email and per IP, especially on order
  creation: an unpaid order holds stock for the whole payment window. Without authentication
  anyone who knows an email can also loop create, pay, refund for it: every loop sends a real
  confirmation email to that inbox (email bombing, damage to our sender reputation), uses up
  the customer's coupons and inflates `completedOrdersCount`. Authentication plus these limits
  are a must, not only for stock.
- TLS everywhere, CORS limited to the real origin. The API sets three basic headers by hand
  (`nosniff`, `Referrer-Policy`, `X-Frame-Options`) and no `X-Powered-By`; nginx sends the same
  three on the web app's files and hides its version. The full set (CSP, HSTS) comes from
  `helmet` or the edge proxy.
- Swagger (`/docs`) is public today. In production: behind staff login, or not served at all.
- Postgres and Redis are not published by the production deployment at all (compose binds
  every port, the web app and Mailpit included, to `127.0.0.1` for development), and they get
  real credentials.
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
(BullMQ requires that keys are never evicted). With `noeviction` a full Redis refuses writes and every queue
stops, so nothing is kept there for ever: finished jobs go after a day, failed ones after a week
(at most 10,000 per queue). Postgres holds the state they belonged to.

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
- **Hot products.** The stock row of a popular product is a point where orders queue: each
  create holds its row lock until it commits (order, lines, coupon and outbox row are written
  after the stock is taken). The load test below took 300 orders a second on one product
  without errors, but its p99 grew to about 200 ms. Fixes, in order: take the stock last, just
  before the commit, to shorten the hold; then batch reservations for hot products into one
  `UPDATE`. Repeat the load test on production hardware, and measure lock waits there.
- **Fewer queries per read.** `GET /orders/:id`, polled every 3 seconds per open order page,
  runs 6 to 7 queries (the order, one per relation, the database clock). Prisma's
  `relationJoins` would make it one or two.
- **Relay batches.** The relay adds one job per row; BullMQ's `addBulk` would make a batch one
  round trip to Redis.
- **Worker pools.** Separate worker deployments per queue, so that an email backlog does not
  delay expiry.
- **Live updates.** Replace polling of the order page with server-sent events if it matters.

## Load test

`npm run load-test` runs k6 (in Docker) against a new, throwaway Compose project, through nginx
like the browser. Every checkout orders the same backorder product, so every order updates one
stock row: the worst case for lock contention. `LOAD=stress` ramps the rate instead;
`API_REPLICAS=2` runs two API instances.

Results of 2026-12-08, one API instance and one worker, on a laptop (Apple M3, 8 cores, Docker
with 8 GB) that also ran k6, Postgres and Redis:

| Run               | Traffic                                                                    | Requests       | Failed | Latency (all requests)                            |
| ----------------- | -------------------------------------------------------------------------- | -------------- | ------ | ------------------------------------------------- |
| steady, 1 minute  | 50 browse/s (lookup, products, quote) + 10 checkouts/s (create, pay, read) | 10,803 (180/s) | 0      | browse p95 2.1 ms; checkout p95 8.7 ms, p99 14 ms |
| stress, 2 minutes | checkouts ramped 10 → 300/s (900 requests/s at the end)                    | 45,141 (376/s) | 0      | median 3.4 ms, p95 62 ms, p99 203 ms, max 0.94 s  |

- Every check passed: each order was created, paid (`paid` in the answer) and read back.
- In the stress run 103 of 15,150 checkouts (0.7%) could not start on time: k6 needed more
  virtual users during one pause of about a second near 170 checkouts/s. Latency, not errors.
- Not found: the breaking point. 300 checkouts a second on one product was not it on this
  machine.
- Not measured: how fast the worker sends the emails of 15,000 paid orders afterwards, and the
  cost of the page polling. The numbers describe this laptop, not production: there the
  database is on its own machine and the network adds latency to every query.

## Data and compliance

- Retention rules for personal data: customer emails in orders, in email logs and in job
  payloads. Jobs carry only the order id (and the deadline) today, so Redis holds no personal
  data. Mail server errors are stored (`EmailNotification.lastError`) and logged as they come,
  and an SMTP error can contain the recipient's address: redact them or treat the logs as
  personal data.
- An audit trail of status changes (who, when, why). Today only the current state, payment
  attempts and the refund row are stored.
- Payment data stays with the provider; we store references only.
- Multi-region and disaster recovery targets, once the business sets them.

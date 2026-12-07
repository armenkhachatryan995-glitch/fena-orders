# Architecture

Answers section 8.3 of the brief: the proposed production architecture, what each part does, how
data flows, and what is implemented, simulated or still to introduce.

## Production diagram

```mermaid
flowchart LR
  browser["Browser: React app"]
  cdn["CDN: static files"]
  lb["Load balancer: TLS, rate limits"]
  pay["Payment provider"]
  mail["Email provider"]
  obs["Logs, metrics, alerts"]

  subgraph app["One codebase, two kinds of process"]
    api["API instances x N, stateless"]
    worker["Worker instances x N: outbox relay, jobs, sweeps"]
  end

  subgraph data["Data"]
    pg[("Postgres primary")]
    replica[("Postgres read replica")]
    redis[("Managed Redis: BullMQ queues")]
  end

  browser -->|"static files"| cdn
  browser -->|"HTTPS"| lb
  pay -->|"signed webhooks"| lb
  lb --> api
  api -->|"one transaction: state change + outbox row"| pg
  api -.->|"order lists"| replica
  api -->|"start payment"| pay
  pg -.->|"replication"| replica
  worker -->|"claim outbox rows, conditional updates, sweeps"| pg
  worker -->|"add jobs, run jobs"| redis
  worker -->|"send, with idempotency key"| mail
  worker -->|"refund, with idempotency key"| pay
  api -.-> obs
  worker -.-> obs
```

The API never writes to Redis. Work for the worker leaves the API as a row in the `OutboxEvent`
table, written in the same transaction as the change it belongs to. One exception: the System
demo tools read the queues and can requeue an email; they exist only with
`ENABLE_SYSTEM_TOOLS=true`.

## Components

| Component        | Responsibility                                                                                 | Status                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Web app          | Shop, checkout, order page, order list. Shows only the actions the server offers.              | Implemented (static files behind nginx). CDN: to introduce.                               |
| Load balancer    | One entrance, spreads requests over API instances.                                             | Simulated by nginx in the `web` container. TLS and rate limits: to introduce.             |
| API              | Validates requests, changes state in Postgres, writes outbox rows. No background work.         | Implemented. Runs as several instances (`--scale api=2`).                                 |
| Worker           | Outbox relay; expiry, email and refund jobs; expiry, refund and email sweeps. No HTTP port.    | Implemented. Runs as several instances (`--scale worker=2`).                              |
| Postgres         | Source of truth: orders, stock, coupons, payments, refunds, email state, outbox.               | Implemented (one container). Replica, backups, pooling: to introduce.                     |
| Redis (BullMQ)   | Delayed jobs, retries with backoff, list of failed jobs. Holds nothing that cannot be rebuilt. | Implemented (one container, append-only file). Managed, highly available: to introduce.   |
| Email provider   | Delivers the confirmation email.                                                               | Simulated: real SMTP to Mailpit. Provider with idempotency key and bounces: to introduce. |
| Payment provider | Takes payments and refunds, reports results by webhook.                                        | Simulated: the caller chooses the outcome; a refund is a 3 second wait. To introduce.     |
| Observability    | Structured logs, metrics, alerts.                                                              | To introduce. Today: process logs and the System demo page.                               |
| Authentication   | Who the customer is, and which orders they may see.                                            | To introduce (out of scope in the brief). Today the email identifies the customer.        |

Redis can be rebuilt from Postgres: the relay publishes outbox rows that were not published yet,
and for jobs that were already in Redis the expiry sweep expires overdue orders, the refund sweep
completes pending refunds and the email sweep queues unsent emails again.

## Data flows

**Create an order** (`POST /orders`, `Idempotency-Key` required)

1. The web app shows a price from `POST /orders/quote`. Quote and create use the same code.
2. One transaction: set `expiresAt` from the database clock; validate and price; refuse with
   `PRICE_CHANGED` if the total differs from the one the customer saw (`expectedTotalMinor`);
   take stock with one conditional `UPDATE` per product, in product id order; insert the order
   with a snapshot of prices, VAT rate and coupon; reserve the coupon with a conditional
   `UPDATE`; insert the outbox row `order.created`.
3. The relay in a worker reads unpublished rows with `FOR UPDATE SKIP LOCKED`, adds the delayed
   job `expire-<orderId>` and marks the row published. A second publish of the same row adds
   nothing, because the job id is fixed.

**Pay** (`POST /orders/:id/payments`, `Idempotency-Key` required)

1. Success is one statement: `UPDATE ... WHERE paymentStatus = 'pending' AND expiresAt > now()`.
   If it matches, the same transaction stores the attempt, marks the coupon used, increments the
   customer's completed counter, inserts a `pending` email notification and the outbox row
   `order.paid`.
2. The response is sent. No Redis and no SMTP call happened in the request.
3. A simulated failure only stores a failed attempt; the order stays `pending`. After 10 failed
   attempts the order cannot be paid any more (`TOO_MANY_PAYMENT_ATTEMPTS`) and expires as usual.

**Expire**

1. The delayed job runs `UPDATE ... WHERE paymentStatus = 'pending' AND expiresAt <= now()`.
   This is the mirror of the payment condition on the same row, so only one of them can win.
2. If it matches, the same transaction returns the stock, frees the coupon and increments the
   abandoned counter. A job that wakes early goes back to sleep for the time the database says
   is left, without using a retry.
3. A sweep in every worker looks for overdue pending orders every `EXPIRY_SWEEP_SECONDS` and
   expires them the same way. It covers a lost job.

**Confirmation email**

1. The relay turns `order.paid` into the job `email-<orderId>`.
2. The worker claims the notification with one `UPDATE` (a 60 second lease, attempt counter +1,
   only while the order is `paid`), sends outside any transaction with a 30 second limit, then
   records `sent`. A send cut off by the limit keeps the claim: it may still be delivered, and
   no retry may send next to it before the lease ends.
3. Fast tier: a failed send is retried by BullMQ with exponential backoff, `EMAIL_MAX_ATTEMPTS`
   times (by default 5 sends within about 30 seconds). The last attempt marks the notification
   `failed`.
4. Slow tier: every `EMAIL_SWEEP_SECONDS` the email sweep takes the unsent emails that nothing
   has touched for `EMAIL_SWEEP_AFTER_SECONDS` (5 minutes) and queues them again, each with a
   full set of fast attempts. This also re-creates a job that was lost from Redis.
5. The sweep gives up when the email is older than `EMAIL_GIVE_UP_AFTER_SECONDS` (24 hours), so
   a bad address is not retried for ever. It then stays `failed` until someone retries it by
   hand (System page), which is possible at any time.
6. A failure is only recorded if the notification still carries this claim's attempt number, so
   a stalled worker cannot overwrite the result of the worker that took over.

**Refund** (`POST /orders/:id/refund`)

1. One transaction: `UPDATE ... WHERE paymentStatus = 'paid'` to `refund_pending`, insert the
   refund row (unique per order), mark a confirmation email that has not gone out as not to be
   sent, insert the outbox row `refund.requested`. Answer 202. A repeat gets 409 "A refund was
   already requested".
2. The job `refund-<orderId>` waits (the simulated provider call), then in one transaction marks
   the refund `completed`, the order `refunded` and `cancelled`, and returns the stock.
3. A refund sweep completes refunds that are still pending after `REFUND_SWEEP_AFTER_SECONDS`.

The expiry and refund sweeps take the oldest rows first, in batches of 100, and skip for the
rest of the poll a row that failed, so a batch of rows that always fail cannot hide the newer
ones. The email sweep needs no such rule: it marks every email it takes as just touched, which
moves it out of the selection.

## How the concerns of section 5 are answered

| Concern                         | Answer                                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Multiple instances              | The API keeps no state in memory. Workers share the queues. Relay uses `SKIP LOCKED`; sweeps and jobs are safe to run twice because the database decides.     |
| Different workloads             | API and worker are separate processes of one image, scaled separately.                                                                                        |
| Work independent of requests    | Expiry, email and refund run in the worker, started by outbox rows and by timers, not by a browser.                                                           |
| Simultaneous customers          | Every guarded change is one conditional `UPDATE` under a row lock (stock, coupon, pay, expire, refund). Stock rows are locked in a fixed order: no deadlocks. |
| Restarts and temporary failures | State and pending work are rows in Postgres. Outbox rows wait while Redis is down. Jobs are idempotent and retried. Sweeps cover lost jobs. Shutdown drains.  |
| Growth                          | Add API or worker instances. Next steps (replica, change data capture, outbox archiving) are in [PRODUCTION.md](PRODUCTION.md).                               |

## Verified behaviour

Observed on 2026-12-04 with the Compose stack. These are manual runs, in addition to the
automated tests.

- **Two API and two worker instances** (`docker compose up -d --wait --scale worker=2 --scale api=2`).
  6 paid orders gave 6 emails. Then 5 paid and 5 unpaid orders with a 10 second window: each
  paid order got exactly 1 email, all 5 unpaid orders expired, their stock came back exactly
  once each, and the expiry queue showed 10 completed and 0 failed jobs.
- **Worker stopped.** Create an order, `docker compose stop worker`, pay: paid at once, email
  `pending`, nothing sent. `docker compose start worker`: the email arrived after about 2 seconds.
- **Redis stopped.** `docker compose stop redis`, pay: HTTP 201 in about 30 ms and the API stayed
  responsive. The System page showed Redis as unavailable and 2 unpublished outbox rows.
  `docker compose start redis`: the email arrived after about 3 seconds; 0 unpublished and 0
  dead-lettered rows.
- **Clock skew.** The full integration suite passes with the application clock 13 minutes ahead
  of and 13 minutes behind the database. This was found for real: the laptop slept and Docker's
  clock fell behind (see [AI_USAGE.md](AI_USAGE.md)).

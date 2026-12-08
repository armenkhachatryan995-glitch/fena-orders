# Decisions, assumptions and limitations

Answers section 8.4 of the brief: key technical decisions and the reasons, business assumptions,
and known limitations.

## Technical decisions

**NestJS.** The task is "add an Orders module to an existing project". Nest gives modules,
dependency injection, validation, OpenAPI and a BullMQ integration without glue code. Rejected:
plain Express or Fastify, which would mean writing that structure by hand.

**Postgres with Prisma; raw SQL for the guards.** Stock, coupons and status changes need
transactions and row locks, so a relational database. Prisma gives typed queries and migrations.
Raw SQL is used where one statement must check and change a row, use the database clock, return
the changed row or skip locked rows: stock reserve and release, pay, expire, the refund
transitions, the email claim, the relay query and the sweeps. Rejected: a document store (the data
is relational and the guards are row locks); ORM calls only (read, then write, which races).

**Outbox table plus BullMQ on Redis.** The API writes an outbox row in the same transaction as
the state change. A relay in the worker moves rows to BullMQ, which gives delayed jobs, retries
with backoff, a list of failed jobs and inspection out of the box. Rejected: enqueueing from the
request (if Redis is down or the process dies after commit, the email or the expiry job is
lost); RabbitMQ (heavier to run, delayed messages need a plugin). A Postgres-only queue such as
pg-boss is the real alternative: jobs written in the order's transaction, no outbox, no relay, no
Redis. I kept the outbox because it is needed anyway once any external broker or provider is
involved, so the exercise shows the pattern. The cost: one more moving part (Redis) and
at-least-once delivery. At small volume, where one system fewer matters most, Postgres-only is
the better choice.

**API and worker: two processes, one codebase.** They share the rules and the schema but have
different workloads and scale separately. A unit test (`process-separation.spec.ts`) fails if
the API module imports a processor, the relay or a sweep. Rejected: one process (a slow email
would compete with requests); separate services (no need yet).

**Conditional single-statement updates, not explicit locks.** For example
`UPDATE "Product" SET "inStock" = "inStock" - n WHERE id = ? AND ("allowSellingWhenOutOfStock" OR "inStock" >= n)`.
The statement checks and changes under the row lock it takes; the loser re-checks and matches
nothing. Transactions name READ COMMITTED explicitly because this relies on it. Rejected:
`SELECT ... FOR UPDATE` then update (two round trips, easy to forget); optimistic version
columns (need retry loops); SERIALIZABLE (retries everywhere).

**One clock.** Deadlines are set, compared and reported with the database's `now()`:
`expiresAt`, pay and expire conditions, `secondsUntilExpiry`, the delay of the expiry job, email
leases. Instances can disagree about the time; they share one database. Stored timestamps too:
`createdAt` and `Refund.requestedAt` default to the database's `now()` (`dbgenerated`), because
Prisma's `@default(now())` is filled in with the instance's clock; only `updatedAt` is Prisma's,
and nothing decides on it. Columns are `timestamptz`, so the session time zone does not matter. Rejected: `Date.now()` in the
application (a real 13 minute skew showed a new order as not payable).

**Changes to the given data structures.** Coupons moved from the customer record to their own
table with `id`, `reservedByOrderId` and `usedAt`, so that holding and using a coupon is a
conditional update of one row. The percentage is a `Decimal(5,2)`, turned into whole basis points
for the calculation. `priceList` became two nullable integer columns, `gbpMinor` and `eurMinor`
(null: not sold in that currency); a third currency would be a schema change. The Orders module
also writes `Customer.completedOrdersCount`, `Customer.abandonedOrdersCount` and
`Product.inStock`, which belong to the existing customer and product code: only as atomic
increments and conditional updates, and in the real project through that code's own interface.

**`expiresAt` is the source of truth; delayed job plus sweep.** A pending order past its
deadline cannot be paid even if no job has run yet. The delayed job expires it on time; the
sweep expires it if the job was lost. Rejected: only a job (lost job means stock held for ever);
only a periodic sweep (late by up to the sweep interval). Refunds and emails have the same pair:
a job, and a sweep that reads the database. A sweep works oldest first and skips, for the rest
of its poll, a row that failed, so rows that always fail cannot hide the newer ones.

**Idempotency keys on create and pay.** The key is stored with a hash of the request. Same key
and same request returns the first result; same key with a different request is a 409. Refund
needs no key: the transition `paid` to `refund_pending` can happen once, and a repeat changes
nothing. A client that retries after a 503 cannot tell its own earlier request from someone
else's, so the repeat gets 409 `ORDER_NOT_REFUNDABLE` with the message "A refund was already
requested for this order": true either way, and the order shows the refund. A 503 never claims
that nothing was committed: a pool timeout can come from the read after a commit.

**At most 10 failed payment attempts per order.** Every attempt with a fresh key is a stored
row, so without a limit one order could collect any number of them. After the tenth failure
the order cannot be paid at all (409 `TOO_MANY_PAYMENT_ATTEMPTS`, no "pay" action), not only
further failures: with a real provider the outcome is known only after the attempt, and an
attempt limit is also what stops an order being used to try card after card. The order then
expires as usual and frees its stock and coupon. Rejected: refusing only failed attempts
(impossible to tell in advance with a real provider).

**Money.** Integer minor units everywhere. Coupon percentages are converted to basis points as
decimals (5.5% is exactly 550). Per line: subtotal, discount (rounded half up), VAT on the
discounted amount (rounded half up). Order totals are sums of lines, so they always add up.
Rejected: floats; rounding VAT once on the order total (lines would not sum to it).

**Stock is reserved when the order is created.** Product rows are always locked in product id
order (`stock-lock-order.ts`), so two orders with the same products cannot deadlock. Rejected:
reserving at payment (a customer could pay for something already sold). The price is that an
unpaid order holds stock for the whole window. Limiting that (open orders per customer, using
`abandonedOrdersCount`, or a shorter hold) is a production item.

**Coupon held at creation, consumed at payment.** An unpaid order holds its coupon; payment
makes that permanent; expiry frees it. So one coupon cannot discount two orders. Single use is
an assumption: the given structure only has `expired`, and without it one coupon would discount
any number of orders. A refund does not give the coupon back, or buying and refunding would mint
discounts. Both are product decisions to confirm with the product manager.

**Email claim with a lease and a fencing token.** The database, not the job id, decides whether
to send. A worker claims the notification for 60 seconds; the send is cut off at 30. A send that
fails gives the claim back at once; one that is cut off keeps it, because it is not cancelled and
may still be delivered, and the rest of the lease covers it. A failure is recorded only if the
attempt number is still its own. A crashed worker needs no cleanup: the lease runs out. Only
emails of `paid` orders are sent: once a refund is requested, "your order is confirmed" would be
false. Rejected: a transaction held open during SMTP (pins a connection per email).

**Dead-letter only rows that can never be delivered.** An outbox row with an unknown type or a
malformed payload is marked failed at once so it cannot block newer rows. A row that fails
because Redis is down is retried without limit: the row is healthy, Redis is not.

**The server computes what the client shows.** Prices come from `POST /orders/quote`;
`availableActions` and `secondsUntilExpiry` come with the order, and the order list says when a
pending order is past its deadline (`paymentDeadlinePassed`). The web app never calculates money
or decides whether an order can be paid. It polls the order every 3 seconds while it can still
change.

**The customer agrees to a total.** `POST /orders` takes the total of the quote on screen
(`expectedTotalMinor`, optional in the API, always sent by the web app). If the order would cost
something else (a price or coupon changed in between), it is refused with 409 `PRICE_CHANGED`
and the new total, before anything is reserved. The idempotency key stays per basket, not per
total: a retry after a lost answer must find the order it created.

**System tools behind a flag.** `/system` shows internals and has no authentication. With
`ENABLE_SYSTEM_TOOLS=false` the module is not loaded: the routes are 404 and the API has no
Redis connection.

**Tests.** Integration tests run against real Postgres and Redis (Testcontainers), because the
guards are SQL and locks; a mock would prove nothing. Concurrency tests hold the contended row,
wait until `pg_locks` shows every request blocked, then release them, so the overlap is proven
and not hoped for. A small set of browser tests walks each user-visible flow once through the
whole stack; they double as recorded demo videos. Rejected: browser tests for every rule (slow,
and the rules are already tested below).

## Business assumptions

Customer and price

- The email must match an existing customer (compared without case); otherwise 404, no order.
- Country and currency come from the customer record. VAT: GB 20%, IE 23%, by delivery country.
  Country and currency are independent (a GB customer may pay in EUR).
- A product with no price in the customer's currency cannot be ordered.
- Prices, product names, VAT rate and coupon are copied into the order at creation.
- An order has 1 to 50 products, quantity 1 to 999 each. Repeated products are merged.

Coupons

- One coupon per order. It must belong to the customer and not be expired.
- A coupon is single-use. A coupon with no category discounts every line; a category coupon
  discounts only lines of that category and is rejected if no line matches.
- Held by the unpaid order, used when paid, free again when the order expires. A refund does
  not give it back.

Stock

- Reserved at creation, returned on expiry and when a refund completes.
- `allowSellingWhenOutOfStock` off: more than the stock is rejected. On: accepted, stock may go
  negative (backorder).

Statuses

- Payment: `pending` to `paid` or `expired`; `paid` to `refund_pending` to `refunded`.
- Order: `open` to `confirmed` (paid) or `cancelled` (expired); `confirmed` to `cancelled` when
  the refund completes.
- A failed payment attempt is recorded; the order stays `pending` and can be paid until the
  deadline, for at most 10 failed attempts. The deadline is fixed at creation and is not
  extended.
- Pay and expire at the same moment: exactly one wins.
- Refunds are full, one per order, only for a `paid` order.

Counters and email

- Paid: `completedOrdersCount` +1. Expired: `abandonedOrdersCount` +1. A refund changes neither.
- One confirmation email per order, sent after payment. A failed email never changes the
  payment or the order. If a refund is requested before it went out, it is not sent at all:
  it shows as `failed`, "Not sent: the order was refunded first", and cannot be retried.

## Known limitations

- **No authentication** (out of scope in the brief). Knowing a customer's email is enough:
  `GET /orders?email=` and `GET /customers/lookup?email=` return that customer's name, coupons
  and order ids, and whoever has an order id can read, pay and refund the order. The email also
  travels in query strings. Order responses do not contain it. It is also an abuse path: a
  script can loop create, pay (simulated success), refund for someone else's email, sending a
  real confirmation email to that inbox every time (email bombing, and our sender reputation),
  using up the customer's coupons and inflating `completedOrdersCount`. Authentication and rate
  limits per email and per IP are must-haves, not only to protect stock.
- **Email is at-least-once.** If the mail server accepts the message and the worker dies before
  recording it, the retry sends a duplicate. The same if a send cut off at 30 seconds is
  delivered after its lease ended. Never a lost email, possibly a second copy.
- **Mail server errors are stored and logged as they come** (`lastError`, worker log). An SMTP
  error can contain the recipient's address: personal data in logs.
- **Email retries end.** Fast tier about 30 seconds, then the sweep every 5 minutes for 24
  hours. After that the email stays `failed` and needs the manual retry, which today is a demo
  tool. Nothing alerts.
- **Relay delay.** Jobs reach Redis up to `OUTBOX_POLL_MS` (1 second) after the commit.
- **Expiry precision.** On time when the job runs; within `EXPIRY_SWEEP_SECONDS` (60) if the job
  was lost. Payment is refused from the deadline on in both cases.
- **Dead-lettered outbox rows** need a person: nothing alerts, the System page shows a count.
- **Published outbox rows are never deleted.** The table grows; production needs a retention job.
- **Two partial indexes are raw SQL** (the relay's waiting rows, the dead-letter count): Prisma 6
  cannot describe them, so `prisma migrate dev` plans to drop them in every new migration. New
  migrations are created with `--create-only` and that statement deleted (see `schema.prisma`).
- **Stock can be held without paying.** Unpaid orders reserve stock for the whole window and
  there is no rate limit.
- **Simulated payment and refund.** The caller chooses the outcome; there is no provider, no
  webhook, no reconciliation.
- **No partial refunds, shipping costs or order editing.** Coupons are not restored on refund.
- **System page is unauthenticated** and shows customer emails. It must be off in production.
- **Single region, single Postgres, single Redis** locally. `/health` is liveness only: it does
  not check Postgres or Redis.
- **Lists use offset pagination** and the web app polls; fine at this size.

# Orders module: design

Date: 2026-12-03
Source: "Fena — Full-Stack Engineering Assessment" (PDF).

## Goal

Add an Orders module to an existing shop that already has customers and products:
create orders, simulate payments, expire unpaid orders after 10 minutes, send a
confirmation email after payment, refund paid orders, and list and view orders.

The app runs locally but is designed for production: several instances, restarts,
simultaneous customers, and work that happens outside API requests.

## Stack

| Part | Choice | Reason |
|---|---|---|
| Backend | NestJS, TypeScript | Module structure fits "add an Orders module"; built-in DI, testing, BullMQ and scheduler support |
| Database | Postgres, Prisma | Transactions and row locks for stock and status changes |
| Queue | Redis, BullMQ | Delayed jobs, retries with backoff, failed-job list |
| Reliability | Outbox table + relay | A paid order never loses its email or its expiry job |
| Frontend | React, Vite, TanStack Query | Simple, polling built in |
| Email (local) | Mailpit | Fake SMTP inbox to see sent emails |
| Local run | Docker Compose | One command starts everything with seed data |

Alternatives considered: jobs in Postgres only (pg-boss), which is simpler but hides
the dual-write problem the task is probing; RabbitMQ, which is heavier and needs
plugins for delayed jobs.

## Business rules (assumptions where the brief is silent)

**Customer and price**
- The email must match an existing customer, otherwise the order is rejected.
- Delivery country and currency come from the customer record. Price is taken in the
  customer's currency, VAT rate from the delivery country (GB 20%, IE 23%).
- A product with no price in the customer's currency cannot be ordered.
- Prices, VAT rate and coupon are copied into the order at creation.

**Money**
- All amounts are integer minor units.
- Line total → discount → VAT on the discounted amount → total.
- VAT is rounded per line, half up; lines always sum to the order total.

**Coupons**
- One coupon per order; it must belong to the customer and not be expired.
- A category coupon discounts only lines in that category; a coupon with no category
  discounts every line.
- A category coupon with no matching line is rejected.
- Single-use: held at order creation, consumed on payment, released on expiry.
  Not released on refund.

**Stock**
- Reserved at order creation, released on expiry and on refund.
- `allowSellingWhenOutOfStock` off: a quantity above stock is rejected. On: the order
  is accepted and stock may go negative (backorder).
- Two simultaneous orders for the last item: exactly one succeeds.

**Statuses**
- Payment: `pending` → `paid` | `expired`; `paid` → `refund_pending` → `refunded`.
- Order: `open` → `confirmed` | `cancelled`.
- A failed payment attempt is recorded; the order stays `pending` and can be retried
  until expiry.
- Pay and expire at the same moment: only one wins.

**Customer counters**
- Paid → `completedOrdersCount` +1. Expired → `abandonedOrdersCount` +1.
- Refund does not change the counters.

**Out of scope (documented as limits)**
- No authentication: an email identifies the customer.
- Shipping costs, partial refunds, order editing.

## Architecture

```
Browser (React) ──HTTP──▶ API (NestJS) ──▶ Postgres (orders, lines, payments,
                                                     refunds, stock, outbox)
                                                │ unsent outbox rows
                                              Relay
                                                ▼
                                         Redis (BullMQ): expiry, email, refund
                                                ▼
                                             Worker ──▶ Mailpit (fake inbox)
```

- **API:** handles requests only. Each change is one transaction that also writes an
  outbox row. It never calls Redis or email directly.
- **Relay:** claims unsent outbox rows with `FOR UPDATE SKIP LOCKED`, enqueues them,
  marks them sent. At-least-once delivery.
- **Worker:** separate process; every job is idempotent.
  - Expiry: delayed 10 minutes; expires only if still `pending`; releases stock and
    coupon; increments the abandoned counter.
  - Email: sends the confirmation; retries with exponential backoff; stays in the
    failed list after the last attempt for manual retry.
  - Refund: simulates the provider, marks `refunded`, releases stock.
- **Sweep:** scheduled every minute; expires overdue orders whose delayed job was lost.

| Concern from the brief | Answer |
|---|---|
| Several instances | Stateless API; workers share queues; relay and sweep use row locks |
| Different workloads | API and worker are separate processes |
| Work outside requests | Queues and the sweep |
| Simultaneous customers | Conditional updates inside transactions |
| Restarts and failures | Outbox rows and Redis jobs persist; retries cover email outages |
| Repeated requests | Idempotency key on create and pay |

The expiry window is configurable so a reviewer can shorten it for a demo.

## API

| Call | Purpose |
|---|---|
| `GET /products?email=` | Products with price in the customer's currency, stock, orderable flag |
| `GET /customers/lookup?email=` | Customer exists; country, currency, usable coupons |
| `POST /orders/quote` | Price preview; saves nothing |
| `POST /orders` | Create order, reserve stock and coupon, schedule expiry |
| `GET /orders?email=` | Customer's orders, newest first, paginated |
| `GET /orders/:id` | Full order, statuses, payment attempts, email state, time left |
| `POST /orders/:id/payments` | Simulated payment (succeed or fail) |
| `POST /orders/:id/refund` | Request a full refund |

- `POST /orders` and `POST /orders/:id/payments` require an `Idempotency-Key` header.
- Quote and create share one pricing function.
- Errors: stable code plus message (`OUT_OF_STOCK`, `COUPON_NOT_ELIGIBLE`,
  `ORDER_EXPIRED`, ...).
- OpenAPI page served by the API.

## Screens

1. **Shop:** enter email, browse products, build a basket.
2. **Checkout:** basket, coupon picker, live price breakdown, place order.
3. **Order page:** amounts, statuses, expiry countdown, only the currently valid
   actions; polls for changes.
4. **My orders:** list with status badges.
5. **System (demo tool):** outbox rows, queue jobs, sent emails, and a switch that
   makes email fail on purpose so retries can be watched.

Responsive; plain styling.

## Tests

| Level | Scenarios |
|---|---|
| Pricing (unit) | Discount then VAT, per-line rounding, GB vs IE, category coupon on mixed baskets, lines sum to total |
| Order rules (real Postgres) | Unknown email, missing currency price, out of stock vs backorder, expired or foreign coupon |
| Concurrency | Last item ordered twice; pay vs expire; same idempotency key twice |
| Background (real Redis) | Expiry releases stock and coupon; sweep catches a lost job; email retry then success; payment unaffected by email failure; duplicate job sends one email |
| Refund | Only paid orders; no double refund; stock returns |
| Browser | One happy path: shop → order → pay → email → refund |

Tests start Postgres and Redis in containers. CI runs lint, type check and tests.

## Documents to deliver

- README: setup, two-minute demo of each flow.
- Architecture: production diagram; each part marked built, simulated or to add.
- Decisions and assumptions; known limits.
- Production readiness: authentication, real payment provider with webhooks, real
  email provider, monitoring and alerts, migrations on deploy, rate limits, backups.
- AI usage: how AI was used per stage, with real excerpts, including places where
  the author corrected or overruled it.

## Open point

The brief says customers and products "are provided as initial data", but only the
PDF was received. Ask Fena whether a data file exists; otherwise write our own seed
covering every edge case and say so in the README.

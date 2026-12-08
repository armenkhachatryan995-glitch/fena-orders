# Fena orders

Answers section 8.2 of the brief (setup instructions) and links to the other deliverables.

An Orders module for a shop that already has customers and products: create an order, pay it
(simulated), let it expire if unpaid, send a confirmation email, refund it, list and view orders.
NestJS API and worker, React web app, Postgres, Redis (BullMQ) and Mailpit as a fake inbox.

| Deliverable                             | Where                                        |
| --------------------------------------- | -------------------------------------------- |
| 8.3 Architecture diagram                | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 8.4 Decisions, assumptions, limitations | [docs/DECISIONS.md](docs/DECISIONS.md)       |
| 8.6 Production readiness                | [docs/PRODUCTION.md](docs/PRODUCTION.md)     |
| 8.7 AI-assisted development             | [docs/AI_USAGE.md](docs/AI_USAGE.md)         |

## Run it

Needs Docker with Compose. Node 20 is only needed for development and for the tests.

```sh
cp .env.example .env && docker compose up --build
```

The first start builds the images, applies the migrations and seeds the database.

| What    | URL                          | Notes                                   |
| ------- | ---------------------------- | --------------------------------------- |
| Web app | http://localhost:5173        | start here                              |
| API     | http://localhost:3000        | Swagger at http://localhost:3000/docs   |
| Mailpit | http://localhost:8025        | the inbox that catches every email      |
| System  | http://localhost:5173/system | demo page: outbox, queues, email switch |

If a port is taken, move it in `.env` or inline, for example
`API_HOST_PORT=3001 WEB_HOST_PORT=8080 docker compose up --build`. The variables are
`WEB_HOST_PORT`, `API_HOST_PORT`, `MAILPIT_UI_HOST_PORT`, `MAILPIT_SMTP_HOST_PORT`,
`POSTGRES_HOST_PORT` (default 5433) and `REDIS_HOST_PORT` (default 6380). Every port is published on
127.0.0.1 only: the inbox and the System tools are not reachable from the network.

Reset all data: `docker compose down -v`, then start again.

## Seed data

The brief says customers and products "are provided as initial data", but only the PDF was
received. The seed (`apps/api/prisma/seed.ts`) is our own and is built to cover every rule.
There is no login: type one of these emails on the first page.

| Customer email        | Country, currency | Coupons                                         | Shows                                     |
| --------------------- | ----------------- | ----------------------------------------------- | ----------------------------------------- |
| `alice@example.test`  | GB, GBP           | `WELCOME10` 10% all, `SOFA20` 20% furniture     | UK VAT 20%, category coupon               |
| `brian@example.test`  | IE, EUR           | `TECH15` 15% electronics, `OLD50` 50% (expired) | Irish VAT 23%, expired coupon             |
| `chloe@example.test`  | GB, EUR           | `HALF5` 5.5% all                                | UK VAT on euro prices, decimal percentage |
| `dmitri@example.test` | IE, GBP           | none                                            | Irish VAT on pound prices                 |
| `emma@example.test`   | GB, GBP           | none                                            | plain order, no coupon                    |

| Product                          | Shows                                                      |
| -------------------------------- | ---------------------------------------------------------- |
| Oak Dining Table, Velvet Sofa    | furniture, discounted by `SOFA20`                          |
| Wireless Headphones, USB-C Cable | electronics; the cable price lands on a rounding half      |
| Desk Lamp                        | no category: only an "all products" coupon discounts it    |
| Electric Kettle (UK plug)        | GBP price only: a euro customer cannot order it            |
| Travel Adapter (EU)              | EUR price only: a pound customer cannot order it           |
| Reading Armchair (last one)      | stock 1: of two simultaneous orders exactly one succeeds   |
| 27" Monitor (sold out)           | stock 0, backorder off: cannot be ordered                  |
| Walnut Bookshelf (backorder)     | stock 0, backorder on: can be ordered, stock goes negative |

## Demo script

**1. Order, failed payment, payment, email, refund (2 minutes)**

1. Open the web app, enter `alice@example.test`.
2. Add Oak Dining Table and Desk Lamp, go to checkout, choose `SOFA20`. The discount applies to
   the table only. The price is calculated by the server.
3. Place the order. The order page shows the countdown and two actions.
4. Click "Pay (simulate failure)": the attempt is recorded, the order can still be paid.
5. Click "Pay (simulate success)": status Paid and Confirmed.
6. Open Mailpit: one confirmation email with the same total.
7. Click "Request refund", then "Yes, refund". After about 3 seconds the order is Refunded and
   the stock is back. `SOFA20` stays used (see the assumptions).

**2. Expiry without any customer activity**

```sh
ORDER_EXPIRY_SECONDS=20 docker compose up -d
```

Place an order and do nothing (you can close the tab). After 20 seconds it is Expired and
Cancelled, the stock and the coupon are free again. Back to 10 minutes: `docker compose up -d`.

**3. Email outage**

1. On the System page switch on "Make email sending fail on purpose".
2. Pay an order. The payment succeeds at once. Under "Confirmation emails" the attempts go up
   (5 attempts, backoff 2, 4, 8, 16 seconds), then the email is Failed.
3. Switch the failure off and click "Retry" in that row. The email arrives in Mailpit.
   Without the click the email sweep would queue it again by itself, about 5 minutes after the last attempt.

**4. The worker is down, nothing is lost**

```sh
docker compose stop worker     # then create an order and pay it: paid at once, email pending
docker compose start worker    # the email arrives a few seconds later
```

**5. Redis is down, nothing is lost**

```sh
docker compose stop redis      # pay an order: still answered at once
docker compose start redis     # the email arrives a few seconds later
```

While Redis is down the System page says so and shows the events waiting in the outbox.

**6. Several instances**

```sh
docker compose up -d --wait --scale api=2 --scale worker=2
```

Recorded results of 4, 5 and 6 are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#verified-behaviour).

## Development without Docker for the app

Postgres, Redis and Mailpit still come from Compose; the API, the worker and the web app run on
your machine with reload. Stop the full stack first, it uses the same ports.

```sh
npm install
cp .env.example .env
docker compose up -d postgres redis mailpit
npm run db:deploy && npm run db:seed
npm run dev
```

## Tests

| Command                         | Needs  | What it covers                                                   | Now        |
| ------------------------------- | ------ | ---------------------------------------------------------------- | ---------- |
| `npm test`                      | Node   | API unit tests: pricing and rounding, order rules, outbox routes | 111 passed |
|                                 |        | Web unit tests: components and pages against a fake `fetch`      | 118 passed |
| `npm run test:int -w @fena/api` | Docker | API against real Postgres and Redis (Testcontainers), see below  | 364 passed |
| `npm run e2e`                   | Docker | Browser tests of every flow through the whole stack (Playwright) | 9 passed   |
| `npm run load-test`             | Docker | k6 load test of browsing and checkout, see docs/PRODUCTION.md    | 0 failed   |

Counts are from a run on 2026-12-07.
Also: `npm run lint`, `npm run typecheck`.

- Integration tests cover the rules (unknown email, missing price, stock, coupons), idempotent
  create and pay, the races (last item, one coupon in two orders, pay against expire, the same
  key twice at once, pay against refund, stock taken and returned at once), the query plans of
  the hot queries, the outbox relay with Redis not answering, expiry by job and by sweep, email
  retries, claims and sweep, refunds, and an application clock that disagrees with the database.
- The concurrency tests do not just fire requests together. They hold the contended row locked,
  wait until the database reports every request blocked on it, then release them.
- `npm run e2e` starts a second, empty Compose project on other ports with a 20 second payment
  window, runs the browser tests and removes it. Before the first run:
  `npx playwright install chromium`. The two resilience tests (worker down, Redis down) stop
  and start containers of that project; run against any other stack
  (`npm run test:e2e -w @fena/web`) they skip themselves.
- `npm run e2e:video` runs the same tests slowed down with step captions and writes one video
  per flow to `videos/` (open `videos/index.html`). About 9 minutes.
- `npm run load-test` runs k6 in Docker against its own throwaway stack: one minute of browsing
  and checkout at a steady rate, with thresholds. `LOAD=stress` ramps checkouts to 300 a second.
  Results and what they do not show: docs/PRODUCTION.md, "Load test".
- CI (`.github/workflows/ci.yml`) runs lint, typecheck, all tests and the builds.

## Project layout

```
apps/api/src/main.ts, worker.ts   two entry points of one NestJS codebase: API and worker
apps/api/src/orders, payments, refunds, catalog   request handling and business rules
apps/api/src/outbox, expiry, notifications, queues   background work
apps/api/src/system                demo tools, only when ENABLE_SYSTEM_TOOLS=true
apps/api/prisma                    schema, migrations, seed
apps/api/test                      integration tests
apps/web/src                       React app (Vite, TanStack Query)
apps/web/e2e                       browser tests
packages/shared                    the API contract (request/response types, statuses, error codes) and constants used by both
scripts/dev.mjs, e2e.mjs           `npm run dev`, `npm run e2e`
scripts/load-test.*                `npm run load-test` (k6)
docs/                              the four documents above; docs/plans holds design and plan
```

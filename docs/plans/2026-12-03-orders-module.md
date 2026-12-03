# Orders Module Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build the Orders module of the Fena assessment: order creation with coupons and VAT, simulated payments, automatic 10-minute expiry, confirmation email, full refunds, order list and detail, plus the written deliverables.

**Architecture:** One NestJS codebase with two entrypoints (API and worker) over Postgres. Every state change writes an outbox row in the same transaction; a relay moves outbox rows to BullMQ queues on Redis; the worker runs expiry, email and refund jobs idempotently, with a scheduled sweep as a safety net. A Vite + React app talks to the API over HTTP.

**Tech Stack:** Node 20, TypeScript, NestJS, Prisma, Postgres 16, BullMQ, Redis 7, nodemailer + Mailpit, React 18, Vite, TanStack Query, React Router, Jest, Testcontainers, Vitest + Testing Library, Playwright, Docker Compose, GitHub Actions.

**Design:** `docs/plans/2026-12-03-orders-module-design.md`. Read it first. Business rules there are binding.

**Conventions for every task**
- TDD: failing test → see it fail → minimal code → see it pass → commit. Use @superpowers:test-driven-development.
- Commit format: `type(scope): description`, scopes `api`, `web`, `infra`, `docs`.
- Money is always integer minor units. Never use floats for amounts.
- Never push. The repository stays local until the author says "push".
- Before any library API you are not certain of (NestJS BullMQ, Prisma interactive transactions, Testcontainers), check current docs with context7.
- After each task group marked **Checkpoint**, stop and explain the decisions to the author before continuing. The author must be able to defend every one.

---

## Repository layout

```
fena-orders/
  package.json                 npm workspaces: apps/*, packages/*
  docker-compose.yml
  .env.example
  .github/workflows/ci.yml
  packages/shared/src/         error codes, status enums, API DTO types
  apps/api/
    prisma/schema.prisma
    prisma/seed.ts
    src/main.ts                API entrypoint
    src/worker.ts              worker entrypoint (relay, processors, sweep)
    src/config/                env validation
    src/prisma/                PrismaService
    src/catalog/               products + customer lookup (read only)
    src/orders/                pricing, create, quote, list, detail
    src/payments/              simulated payment attempts
    src/refunds/               refund request + processor
    src/expiry/                expiry service, processor, sweep
    src/notifications/         email notification, mailer, processor
    src/outbox/                outbox writer + relay
    src/system/                demo tools (guarded by env flag)
    src/common/                DomainError, exception filter, idempotency helper
    test/                      integration tests (*.int-spec.ts), global setup
  apps/web/
    src/api/                   API client + query hooks
    src/pages/                 Shop, Checkout, Order, Orders, System
    src/components/
    e2e/                       Playwright
  docs/                        ARCHITECTURE, DECISIONS, PRODUCTION, AI_USAGE
```

---

## Phase 0: Foundation

### Task 1: Workspace and tooling

**Files:**
- Create: `package.json`, `.gitignore`, `.nvmrc` (`20`), `.editorconfig`, `tsconfig.base.json`, `.prettierrc`, `eslint.config.mjs`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/index.ts`

**Steps:**
1. Root `package.json`: `"private": true`, `"workspaces": ["apps/*", "packages/*"]`, scripts `lint`, `typecheck`, `test`, `dev` that fan out to workspaces.
2. `packages/shared/src/index.ts` exports:

```ts
export const COUNTRIES = ['GB', 'IE'] as const;
export type Country = (typeof COUNTRIES)[number];
export const CURRENCIES = ['GBP', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];
export type Category = 'furniture' | 'electronics' | null;

export const VAT_RATE_BPS: Record<Country, number> = { GB: 2000, IE: 2300 };

export type OrderStatus = 'open' | 'confirmed' | 'cancelled';
export type PaymentStatus = 'pending' | 'paid' | 'expired' | 'refund_pending' | 'refunded';

export const ERROR_CODES = [
  'CUSTOMER_NOT_FOUND', 'PRODUCT_NOT_FOUND', 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
  'OUT_OF_STOCK', 'COUPON_NOT_FOUND', 'COUPON_EXPIRED', 'COUPON_ALREADY_USED',
  'COUPON_NOT_ELIGIBLE', 'ORDER_NOT_FOUND', 'ORDER_EXPIRED', 'ORDER_NOT_PAYABLE',
  'ORDER_NOT_REFUNDABLE', 'IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_KEY_REUSED',
  'VALIDATION_FAILED',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
```

3. Run `npm install`, `npm run typecheck`. Expected: passes.
4. Commit: `chore(infra): set up npm workspaces and shared package`.

### Task 2: Local infrastructure

**Files:**
- Create: `docker-compose.yml`, `.env.example`

**Steps:**
1. Compose services: `postgres` (postgres:16, port 5432, healthcheck `pg_isready`), `redis` (redis:7, port 6379, `--appendonly yes`), `mailpit` (axllent/mailpit, SMTP 1025, UI 8025). App services (`api`, `worker`, `web`) are added in Task 24.
2. `.env.example`:

```
DATABASE_URL=postgresql://fena:fena@localhost:5432/fena_orders
REDIS_URL=redis://localhost:6379
SMTP_HOST=localhost
SMTP_PORT=1025
MAIL_FROM=orders@example.test
ORDER_EXPIRY_SECONDS=600
EXPIRY_SWEEP_SECONDS=60
OUTBOX_POLL_MS=1000
EMAIL_MAX_ATTEMPTS=5
EMAIL_BACKOFF_MS=2000
REFUND_SIMULATED_DELAY_MS=3000
ENABLE_SYSTEM_TOOLS=true
API_PORT=3000
WEB_ORIGIN=http://localhost:5173
```

3. Run `docker compose up -d postgres redis mailpit` then `docker compose ps`. Expected: three healthy services.
4. Commit: `chore(infra): add Postgres, Redis and Mailpit compose services`.

### Task 3: NestJS API skeleton

**Files:**
- Create: `apps/api/package.json`, `tsconfig.json`, `nest-cli.json`, `jest.config.ts`, `jest.int.config.ts`
- Create: `apps/api/src/main.ts`, `src/app.module.ts`, `src/config/env.ts`, `src/common/domain-error.ts`, `src/common/domain-exception.filter.ts`, `src/health/health.controller.ts`
- Test: `apps/api/src/common/domain-exception.filter.spec.ts`

**Steps:**
1. Failing test: the filter maps `new DomainError('OUT_OF_STOCK', 'msg', 409)` to HTTP 409 with body `{ error: { code: 'OUT_OF_STOCK', message: 'msg' } }`, and a class-validator failure to 422 with code `VALIDATION_FAILED` and a `details` array.
2. Run `npm test -w apps/api -- domain-exception`. Expected: FAIL, module not found.
3. Implement:
   - `DomainError extends Error` with `code: ErrorCode`, `httpStatus: number`, optional `details`.
   - `env.ts`: parse `process.env` with zod, export typed `Env`; fail fast on missing values.
   - `main.ts`: global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`, the filter, CORS for `WEB_ORIGIN`, Swagger at `/docs`, `enableShutdownHooks()`.
   - `GET /health` returns `{ status: 'ok' }`.
4. Run tests. Expected: PASS. Run `npm run start:dev -w apps/api`, `curl localhost:3000/health`. Expected: `{"status":"ok"}`.
5. Commit: `feat(api): add NestJS skeleton with error contract and health check`.

### Task 4: Database schema and seed

**Files:**
- Create: `apps/api/prisma/schema.prisma`, `apps/api/prisma/seed.ts`, `apps/api/src/prisma/prisma.service.ts`, `src/prisma/prisma.module.ts`

**Schema (complete):**

```prisma
generator client { provider = "prisma-client-js" }
datasource db { provider = "postgresql"; url = env("DATABASE_URL") }

enum Country { GB IE }
enum Currency { GBP EUR }
enum Category { furniture electronics }
enum OrderStatus { open confirmed cancelled }
enum PaymentStatus { pending paid expired refund_pending refunded }
enum PaymentOutcome { succeeded failed }
enum RefundStatus { pending completed }
enum EmailStatus { pending sent failed }

model Customer {
  id                    String   @id
  name                  String
  email                 String   @unique
  deliveryCountry       Country
  orderCurrency         Currency
  completedOrdersCount  Int      @default(0)
  abandonedOrdersCount  Int      @default(0)
  discountCoupons       DiscountCoupon[]
  orders                Order[]
}

model DiscountCoupon {
  id                 String    @id @default(uuid())
  customerId         String
  customer           Customer  @relation(fields: [customerId], references: [id])
  code               String
  expired            Boolean   @default(false)
  discountPercentage Decimal   @db.Decimal(5, 2)
  category           Category?
  reservedByOrderId  String?   @unique
  usedAt             DateTime?
  @@unique([customerId, code])
}

model Product {
  id                         String    @id
  name                       String
  shortDescription           String
  inStock                    Int
  allowSellingWhenOutOfStock Boolean   @default(false)
  category                   Category?
  gbpMinor                   Int?
  eurMinor                   Int?
}

model Order {
  id                 String        @id @default(uuid())
  customerId         String
  customer           Customer      @relation(fields: [customerId], references: [id])
  currency           Currency
  deliveryCountry    Country
  vatRateBps         Int
  couponCode         String?
  couponPercentage   Decimal?      @db.Decimal(5, 2)
  couponCategory     Category?
  subtotalMinor      Int
  discountMinor      Int
  vatMinor           Int
  totalMinor         Int
  status             OrderStatus   @default(open)
  paymentStatus      PaymentStatus @default(pending)
  expiresAt          DateTime
  paidAt             DateTime?
  idempotencyKey     String        @unique
  createdAt          DateTime      @default(now())
  updatedAt          DateTime      @updatedAt
  lines              OrderLine[]
  paymentAttempts    PaymentAttempt[]
  refund             Refund?
  emails             EmailNotification[]
  @@index([customerId, createdAt(sort: Desc)])
  @@index([paymentStatus, expiresAt])
}

model OrderLine {
  id             String    @id @default(uuid())
  orderId        String
  order          Order     @relation(fields: [orderId], references: [id])
  productId      String
  productName    String
  category       Category?
  unitPriceMinor Int
  quantity       Int
  subtotalMinor  Int
  discountMinor  Int
  netMinor       Int
  vatMinor       Int
  totalMinor     Int
  @@index([orderId])
}

model PaymentAttempt {
  id             String         @id @default(uuid())
  orderId        String
  order          Order          @relation(fields: [orderId], references: [id])
  outcome        PaymentOutcome
  failureReason  String?
  idempotencyKey String         @unique
  createdAt      DateTime       @default(now())
  @@index([orderId])
}

model Refund {
  id          String       @id @default(uuid())
  orderId     String       @unique
  order       Order        @relation(fields: [orderId], references: [id])
  amountMinor Int
  status      RefundStatus @default(pending)
  requestedAt DateTime     @default(now())
  completedAt DateTime?
}

model EmailNotification {
  id        String      @id @default(uuid())
  orderId   String
  order     Order       @relation(fields: [orderId], references: [id])
  type      String
  status    EmailStatus @default(pending)
  attempts  Int         @default(0)
  lastError String?
  sentAt    DateTime?
  @@unique([orderId, type])
}

model OutboxEvent {
  id          String    @id @default(uuid())
  type        String
  payload     Json
  createdAt   DateTime  @default(now())
  publishedAt DateTime?
  @@index([publishedAt, createdAt])
}

model SystemSetting {
  key   String @id
  value String
}
```

**Seed must cover every edge case** (idempotent upserts):

| Customer | Country | Currency | Coupons |
|---|---|---|---|
| alice@example.test | GB | GBP | `WELCOME10` 10% all; `SOFA20` 20% furniture |
| brian@example.test | IE | EUR | `TECH15` 15% electronics; `OLD50` 50% expired |
| chloe@example.test | GB | EUR | `HALF5` 5.5% all (decimal percentage) |
| dmitri@example.test | IE | GBP | none |
| emma@example.test | GB | GBP | none |

Products (10): furniture and electronics with both prices; one GBP-only; one EUR-only; one `category: null`; one with `inStock: 1`; one `inStock: 0` with backorder off; one `inStock: 0` with backorder on; at least one price that produces a rounding half case (for example `999` at 15%).

**Steps:**
1. Write schema. Run `npx prisma migrate dev --name init -w apps/api`. Expected: migration created and applied.
2. Write `seed.ts`; register it under `prisma.seed` in `apps/api/package.json`. Run `npx prisma db seed`. Expected: 5 customers, 10 products. Run it twice. Expected: still 5 and 10.
3. `PrismaService extends PrismaClient` with `onModuleInit` connect; global `PrismaModule`.
4. Commit: `feat(api): add database schema, migration and edge-case seed data`.

### Task 5: Integration test harness

**Files:**
- Create: `apps/api/test/global-setup.ts`, `test/global-teardown.ts`, `test/helpers/app.ts`, `test/helpers/db.ts`, `test/smoke.int-spec.ts`

**Steps:**
1. Failing test `smoke.int-spec.ts`: boot the app with `createTestApp()`, `GET /health` → 200; `db.customer.count()` → 5 after `resetDb()`.
2. Implement:
   - `global-setup.ts`: start Postgres and Redis with Testcontainers, set `DATABASE_URL` and `REDIS_URL`, run `prisma migrate deploy`.
   - `resetDb()`: `TRUNCATE` all tables `RESTART IDENTITY CASCADE`, then run the seed function (export it from `seed.ts`).
   - `createTestApp(overrides?)`: builds the Nest app from `AppModule` with the same pipes and filter as `main.ts` (extract a shared `configureApp(app)` function and use it in both).
   - `jest.int.config.ts`: `testRegex: '\\.int-spec\\.ts$'`, `maxWorkers: 1`, `testTimeout: 30000`.
3. Run `npm run test:int -w apps/api`. Expected: PASS.
4. Commit: `test(api): add Testcontainers integration harness`.

**Checkpoint 0:** explain to the author: why one codebase with two entrypoints, why integer minor units, why coupons moved to their own table, why tests run against real Postgres and Redis.

---

## Phase 1: Pricing and catalog

### Task 6: Pricing function (pure)

**Files:**
- Create: `apps/api/src/orders/pricing.ts`
- Test: `apps/api/src/orders/pricing.spec.ts`

**Step 1: Failing tests**

```ts
import { priceOrder } from './pricing';

const line = (unitPriceMinor: number, quantity: number, category: any = null) =>
  ({ productId: 'p', unitPriceMinor, quantity, category });

describe('priceOrder', () => {
  it('applies GB VAT with no coupon', () => {
    const r = priceOrder({ lines: [line(1000, 2)], vatRateBps: 2000 });
    expect(r).toMatchObject({ subtotalMinor: 2000, discountMinor: 0, vatMinor: 400, totalMinor: 2400 });
  });

  it('applies IE VAT', () => {
    expect(priceOrder({ lines: [line(1000, 1)], vatRateBps: 2300 }).vatMinor).toBe(230);
  });

  it('discounts before VAT', () => {
    const r = priceOrder({ lines: [line(1000, 1)], vatRateBps: 2000, coupon: { percentage: 10, category: null } });
    expect(r).toMatchObject({ discountMinor: 100, vatMinor: 180, totalMinor: 1080 });
  });

  it('category coupon discounts only matching lines', () => {
    const r = priceOrder({
      lines: [line(1000, 1, 'furniture'), line(1000, 1, 'electronics'), line(1000, 1, null)],
      vatRateBps: 2000, coupon: { percentage: 20, category: 'furniture' },
    });
    expect(r.lines.map((l) => l.discountMinor)).toEqual([200, 0, 0]);
  });

  it('rounds half up per line', () => {
    // 999 * 15% = 149.85 -> 150; net 849; VAT 20% = 169.8 -> 170
    const r = priceOrder({ lines: [line(999, 1)], vatRateBps: 2000, coupon: { percentage: 15, category: null } });
    expect(r.lines[0]).toMatchObject({ discountMinor: 150, netMinor: 849, vatMinor: 170, totalMinor: 1019 });
  });

  it('supports decimal percentages', () => {
    // 1000 * 5.5% = 55
    expect(priceOrder({ lines: [line(1000, 1)], vatRateBps: 2000, coupon: { percentage: 5.5, category: null } }).discountMinor).toBe(55);
  });

  it('order totals always equal the sum of lines', () => {
    const r = priceOrder({
      lines: [line(333, 3), line(1999, 7), line(1, 1)],
      vatRateBps: 2300, coupon: { percentage: 12.5, category: null },
    });
    const sum = (k: 'subtotalMinor' | 'discountMinor' | 'vatMinor' | 'totalMinor') => r.lines.reduce((a, l) => a + l[k], 0);
    expect(r.subtotalMinor).toBe(sum('subtotalMinor'));
    expect(r.discountMinor).toBe(sum('discountMinor'));
    expect(r.vatMinor).toBe(sum('vatMinor'));
    expect(r.totalMinor).toBe(sum('totalMinor'));
    expect(r.totalMinor).toBe(r.subtotalMinor - r.discountMinor + r.vatMinor);
  });

  it('reports whether the coupon matched any line', () => {
    const r = priceOrder({ lines: [line(1000, 1, 'electronics')], vatRateBps: 2000, coupon: { percentage: 20, category: 'furniture' } });
    expect(r.couponApplied).toBe(false);
  });
});
```

**Step 2:** Run `npm test -w apps/api -- pricing`. Expected: FAIL, cannot find module.

**Step 3: Implementation**

```ts
import type { Category } from '@fena/shared';

export interface PricingLineInput { productId: string; unitPriceMinor: number; quantity: number; category: Category }
export interface PricingCoupon { percentage: number; category: Category }
export interface PricedLine extends PricingLineInput {
  subtotalMinor: number; discountMinor: number; netMinor: number; vatMinor: number; totalMinor: number;
}
export interface PricedOrder {
  lines: PricedLine[]; subtotalMinor: number; discountMinor: number; vatMinor: number; totalMinor: number;
  couponApplied: boolean;
}

/** Integer division rounding half up. All operands are non-negative integers. */
const divRoundHalfUp = (numerator: number, denominator: number): number =>
  Math.floor((numerator + Math.floor(denominator / 2)) / denominator);

export function priceOrder(input: { lines: PricingLineInput[]; vatRateBps: number; coupon?: PricingCoupon | null }): PricedOrder {
  const { lines, vatRateBps, coupon } = input;
  // Percentage as basis points so 5.5% stays an integer (550).
  const couponBps = coupon ? Math.round(coupon.percentage * 100) : 0;
  let couponApplied = false;

  const priced = lines.map((l): PricedLine => {
    const subtotalMinor = l.unitPriceMinor * l.quantity;
    const eligible = !!coupon && (coupon.category === null || coupon.category === l.category);
    if (eligible) couponApplied = true;
    const discountMinor = eligible ? divRoundHalfUp(subtotalMinor * couponBps, 10_000) : 0;
    const netMinor = subtotalMinor - discountMinor;
    const vatMinor = divRoundHalfUp(netMinor * vatRateBps, 10_000);
    return { ...l, subtotalMinor, discountMinor, netMinor, vatMinor, totalMinor: netMinor + vatMinor };
  });

  const sum = (k: keyof PricedLine) => priced.reduce((a, l) => a + (l[k] as number), 0);
  return {
    lines: priced,
    subtotalMinor: sum('subtotalMinor'), discountMinor: sum('discountMinor'),
    vatMinor: sum('vatMinor'), totalMinor: sum('totalMinor'), couponApplied,
  };
}
```

**Step 4:** Run tests. Expected: 8 passed.

**Step 5:** Commit: `feat(api): add order pricing with per-line discount and VAT rounding`.

### Task 7: Catalog module (read only)

**Files:**
- Create: `apps/api/src/catalog/catalog.module.ts`, `catalog.controller.ts`, `catalog.service.ts`, `dto/*.ts`
- Test: `apps/api/test/catalog.int-spec.ts`

**Tests first:**
- `GET /customers/lookup?email=alice@example.test` → 200 with `deliveryCountry`, `orderCurrency`, `vatRateBps: 2000`, and coupons `WELCOME10`, `SOFA20`.
- Lookup is case-insensitive and trims spaces.
- Brian's lookup lists `TECH15` as usable and `OLD50` with `usable: false, reason: 'expired'`.
- Unknown email → 404 `CUSTOMER_NOT_FOUND`. Malformed email → 422.
- `GET /products?email=brian@...` returns `priceMinor` in EUR; the GBP-only product has `orderable: false, reason: 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY'`; the zero-stock no-backorder product has `orderable: false, reason: 'OUT_OF_STOCK'`; the zero-stock backorder product has `orderable: true, backorder: true`.

**Implementation notes:** a single `priceFor(product, currency)` helper returns `gbpMinor` or `eurMinor` or `null`; reuse it in Task 8. Select only the fields returned.

Run, pass, commit: `feat(api): add product list and customer lookup`.

---

## Phase 2: Orders

### Task 8: Quote endpoint

**Files:**
- Create: `apps/api/src/orders/orders.module.ts`, `orders.controller.ts`, `order-draft.service.ts`, `dto/create-order.dto.ts`
- Test: `apps/api/test/orders-quote.int-spec.ts`

`OrderDraftService.build(input, db)` is the single place that turns `{ email, items: [{ productId, quantity }], couponCode? }` into a validated, priced draft. Quote and create both call it, so they cannot disagree.

Validation rules (each with its own test):
- `items`: 1 to 50 entries; `quantity` integer 1 to 999; duplicate `productId` entries are merged by summing quantities.
- Unknown customer → 404 `CUSTOMER_NOT_FOUND`.
- Unknown product → 404 `PRODUCT_NOT_FOUND` with the id in `details`.
- No price in the customer's currency → 422 `PRODUCT_NOT_AVAILABLE_IN_CURRENCY`.
- Coupon not owned by the customer → 404 `COUPON_NOT_FOUND`; expired → 422 `COUPON_EXPIRED`; used or reserved → 409 `COUPON_ALREADY_USED`; no eligible line → 422 `COUPON_NOT_ELIGIBLE`.
- Quote also reports stock problems (`OUT_OF_STOCK` when backorder is off and quantity > stock) but reserves nothing.

Happy-path tests: Alice, two products, `SOFA20` → exact expected minor amounts written out by hand in the test; Chloe (GB delivery, EUR currency) → EUR prices with 20% VAT.

Commit: `feat(api): add order quote with coupon and stock validation`.

### Task 9: Create order (transactional, idempotent)

**Files:**
- Create: `apps/api/src/orders/create-order.service.ts`, `src/outbox/outbox.service.ts`, `src/outbox/outbox.module.ts`, `src/common/idempotency.ts`
- Modify: `apps/api/src/orders/orders.controller.ts`
- Test: `apps/api/test/orders-create.int-spec.ts`

**Tests first:**
1. Creates an order: 201, `status: open`, `paymentStatus: pending`, `expiresAt` = now + `ORDER_EXPIRY_SECONDS` (± 2 s), lines and totals equal to the quote for the same input.
2. Stock decreases by the ordered quantity.
3. Coupon row gets `reservedByOrderId`.
4. One `OutboxEvent` of type `order.created` with `{ orderId, expiresAt }` exists.
5. Missing `Idempotency-Key` header → 400 `IDEMPOTENCY_KEY_REQUIRED`.
6. Same key and same body twice → second returns 200 with the same order id; stock decreased once; one outbox row.
7. Same key, different body → 409 `IDEMPOTENCY_KEY_REUSED`.
8. Out of stock with backorder off → 409 `OUT_OF_STOCK`; nothing persisted (no order, stock unchanged, coupon unreserved).
9. Backorder product with stock 0 → 201, stock becomes negative.
10. Failure on the second line rolls back the stock taken for the first line.

**Core implementation (inside `prisma.$transaction(async (tx) => { ... })`):**

```ts
// 1. Build and validate the draft inside the transaction.
const draft = await this.drafts.build(input, tx);

// 2. Reserve stock. Sorted by product id so concurrent orders lock rows in the
//    same order and cannot deadlock. The WHERE clause is the oversell guard.
for (const line of [...draft.lines].sort((a, b) => a.productId.localeCompare(b.productId))) {
  const updated = await tx.$executeRaw`
    UPDATE "Product" SET "inStock" = "inStock" - ${line.quantity}
    WHERE "id" = ${line.productId}
      AND ("allowSellingWhenOutOfStock" = true OR "inStock" >= ${line.quantity})`;
  if (updated === 0) throw new DomainError('OUT_OF_STOCK', `Not enough stock for ${line.productName}`, 409, { productId: line.productId });
}

// 3. Create the order with its lines (snapshot of prices, VAT rate, coupon).
const order = await tx.order.create({ data: { /* ...draft, idempotencyKey, expiresAt */ } });

// 4. Reserve the coupon. Conditional update guards against two orders racing for it.
if (draft.coupon) {
  const { count } = await tx.discountCoupon.updateMany({
    where: { id: draft.coupon.id, expired: false, usedAt: null, reservedByOrderId: null },
    data: { reservedByOrderId: order.id },
  });
  if (count === 0) throw new DomainError('COUPON_ALREADY_USED', 'Coupon is no longer available', 409);
}

// 5. Outbox row in the same transaction: the expiry job cannot be lost.
await this.outbox.add(tx, 'order.created', { orderId: order.id, expiresAt: order.expiresAt.toISOString() });
return order;
```

**Idempotency:** before the transaction, look up `Order` by `idempotencyKey`. If found, compare a SHA-256 hash of the normalised request body stored on the order (add column `requestHash String`; create a migration) and return the existing order or throw `IDEMPOTENCY_KEY_REUSED`. Catch Prisma `P2002` on `idempotencyKey` (two identical requests in flight) and re-read.

Commit: `feat(api): create orders with stock and coupon reservation and outbox event`.

### Task 10: Concurrency tests for creation

**Files:**
- Test: `apps/api/test/orders-concurrency.int-spec.ts`

Tests:
- Product with `inStock: 1`, backorder off: fire 10 `POST /orders` in parallel with different keys and customers → exactly 1 returns 201, 9 return 409 `OUT_OF_STOCK`, final stock is 0.
- Same coupon used by two parallel orders of the same customer → exactly one succeeds; the loser's stock is fully returned.
- The same idempotency key fired 5 times in parallel → one order row; all responses carry the same id.

If any test fails, fix `create-order.service.ts`, not the test. Use @superpowers:systematic-debugging.

Commit: `test(api): prove no oversell and no double coupon under concurrency`.

### Task 11: List and detail

**Files:**
- Create: `apps/api/src/orders/order-query.service.ts`, `dto/order-response.ts`
- Test: `apps/api/test/orders-read.int-spec.ts`

- `GET /orders?email=&page=&pageSize=`: only that customer's orders, newest first, `pageSize` default 20, max 100; unknown email → 404. Response `{ data, meta: { page, pageSize, total } }`. List rows carry id, createdAt, totalMinor, currency, status, paymentStatus, item count; no lines.
- `GET /orders/:id`: lines, amounts, coupon, both statuses, `expiresAt`, `secondsUntilExpiry` (0 once past), payment attempts, refund, confirmation email status, and `availableActions: ('pay' | 'refund')[]` computed on the server (`pay` when pending and not past `expiresAt`; `refund` when paid). Unknown id or non-UUID → 404 `ORDER_NOT_FOUND`.

Commit: `feat(api): add order list and detail with server-computed actions`.

**Checkpoint 1:** explain to the author: the conditional `UPDATE` stock guard and why no `SELECT ... FOR UPDATE` is needed, sorted locking and deadlocks, the idempotency key with request hash, why quote and create share one draft builder, why `availableActions` is computed on the server.

---

## Phase 3: Payments

### Task 12: Simulated payment

**Files:**
- Create: `apps/api/src/payments/payments.module.ts`, `payments.controller.ts`, `payments.service.ts`, `dto/pay.dto.ts`
- Test: `apps/api/test/payments.int-spec.ts`

Request: `POST /orders/:id/payments` with header `Idempotency-Key` and body `{ "outcome": "succeed" | "fail" }`.

**Tests first:**
1. Success: 201; order `paymentStatus: paid`, `status: confirmed`, `paidAt` set; `PaymentAttempt(succeeded)`; coupon `usedAt` set and `reservedByOrderId` kept; `completedOrdersCount` +1; `EmailNotification(order_confirmation, pending)` created; one `order.paid` outbox row.
2. Failure: 201 with `outcome: failed`; order still `pending`; attempt recorded with `failureReason`; no counters changed; no outbox row; a later success still works.
3. Paying a paid order → 409 `ORDER_NOT_PAYABLE`.
4. Paying after `expiresAt` (set it in the past directly in the DB) while status is still `pending` → 409 `ORDER_EXPIRED`. `expiresAt` is the single source of truth; the job only records what is already true.
5. Same idempotency key twice → one attempt, same response, counter +1 only once.
6. Five parallel successful payments with different keys → exactly one succeeds; `completedOrdersCount` +1.
7. The response returns without any email having been sent (Mailpit inbox empty, notification `pending`).

**Core implementation:**

```ts
return this.prisma.$transaction(async (tx) => {
  if (dto.outcome === 'fail') {
    const order = await tx.order.findUnique({ where: { id }, select: { paymentStatus: true, expiresAt: true } });
    this.assertPayable(order); // throws ORDER_NOT_FOUND / ORDER_EXPIRED / ORDER_NOT_PAYABLE
    return tx.paymentAttempt.create({ data: { orderId: id, outcome: 'failed', failureReason: 'Simulated decline', idempotencyKey: key } });
  }

  // The WHERE clause decides the pay-vs-expire race: only one statement can match.
  const { count } = await tx.order.updateMany({
    where: { id, paymentStatus: 'pending', expiresAt: { gt: new Date() } },
    data: { paymentStatus: 'paid', status: 'confirmed', paidAt: new Date() },
  });
  if (count === 0) {
    const order = await tx.order.findUnique({ where: { id }, select: { paymentStatus: true, expiresAt: true } });
    this.assertPayable(order); // always throws here
  }

  const order = await tx.order.findUniqueOrThrow({ where: { id } });
  const attempt = await tx.paymentAttempt.create({ data: { orderId: id, outcome: 'succeeded', idempotencyKey: key } });
  await tx.discountCoupon.updateMany({ where: { reservedByOrderId: id }, data: { usedAt: new Date() } });
  await tx.customer.update({ where: { id: order.customerId }, data: { completedOrdersCount: { increment: 1 } } });
  await tx.emailNotification.create({ data: { orderId: id, type: 'order_confirmation' } });
  await this.outbox.add(tx, 'order.paid', { orderId: id });
  return attempt;
});
```

Commit: `feat(api): add simulated payments with race-safe status transition`.

---

## Phase 4: Background work

### Task 13: Worker entrypoint and queues

**Files:**
- Create: `apps/api/src/worker.ts`, `src/worker.module.ts`, `src/queues/queues.module.ts`, `src/queues/queue-names.ts`
- Modify: `apps/api/package.json` (scripts `start:worker`, `start:worker:dev`)

- Queues: `order-expiry`, `email`, `refund`. Register with `@nestjs/bullmq` from `REDIS_URL`.
- `worker.ts` uses `NestFactory.createApplicationContext(WorkerModule)` (no HTTP) and `enableShutdownHooks()` so in-flight jobs finish on SIGTERM.
- `AppModule` (API) must not register any processor, relay or schedule. Assert this with a unit test that inspects the module's providers.
- Default job options: `removeOnComplete: { age: 86400, count: 1000 }`, `removeOnFail: false`.

Run `npm run start:worker:dev -w apps/api`. Expected: logs "worker ready", no HTTP port opened.

Commit: `feat(api): add worker entrypoint and BullMQ queues`.

### Task 14: Outbox relay

**Files:**
- Create: `apps/api/src/outbox/outbox-relay.service.ts`, `src/outbox/outbox-routes.ts`
- Test: `apps/api/test/outbox-relay.int-spec.ts`

`outbox-routes.ts` maps event type → queue, job name, job id, options:

| Event | Queue | Job id | Options |
|---|---|---|---|
| `order.created` | `order-expiry` | `expire-<orderId>` | `delay = max(0, expiresAt - now)`, attempts 5, exponential backoff 1 s |
| `order.paid` | `email` | `email-<orderId>` | attempts `EMAIL_MAX_ATTEMPTS`, exponential backoff `EMAIL_BACKOFF_MS` |
| `refund.requested` | `refund` | `refund-<orderId>` | attempts 5, exponential backoff 1 s |

Job ids must not contain `:` (BullMQ rejects it). A fixed job id makes a duplicate publish a no-op.

**Tests first:**
1. An unpublished `order.created` row → after `relay.tick()`, a delayed job `expire-<id>` exists and the row has `publishedAt`.
2. `tick()` twice → still one job.
3. Two relays calling `tick()` in parallel on 100 rows → 100 jobs, every row published once (proves `SKIP LOCKED`).
4. If `queue.add` throws for a row, that row stays unpublished and is picked up on the next tick; other rows in the batch still publish.
5. Unknown event type → logged, left unpublished, does not block the batch.

**Implementation:**

```ts
async tick(batchSize = 50): Promise<number> {
  return this.prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<OutboxRow[]>`
      SELECT "id", "type", "payload" FROM "OutboxEvent"
      WHERE "publishedAt" IS NULL
      ORDER BY "createdAt"
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED`;
    const published: string[] = [];
    for (const row of rows) {
      try { await this.publish(row); published.push(row.id); }
      catch (err) { this.logger.error({ err, eventId: row.id }, 'outbox publish failed'); }
    }
    if (published.length) {
      await tx.outboxEvent.updateMany({ where: { id: { in: published } }, data: { publishedAt: new Date() } });
    }
    return published.length;
  }, { timeout: 15_000 });
}
```

Run the tick on an interval of `OUTBOX_POLL_MS` in the worker only; skip a tick while the previous one is running; clear the interval in `onModuleDestroy`.

Commit: `feat(api): add outbox relay with skip-locked batching`.

### Task 15: Order expiry (job + sweep)

**Files:**
- Create: `apps/api/src/expiry/expiry.service.ts`, `expiry.processor.ts`, `expiry.sweep.ts`, `expiry.module.ts`
- Test: `apps/api/test/expiry.int-spec.ts`

**Tests first (drive time by setting `expiresAt` in the DB, never by sleeping 10 minutes):**
1. `expireOrder(id)` on a pending, overdue order → `paymentStatus: expired`, `status: cancelled`; stock returned for every line; coupon `reservedByOrderId` cleared; `abandonedOrdersCount` +1.
2. Called twice → second call is a no-op (stock and counter change once).
3. On a paid order → no-op.
4. On a pending order that is not yet overdue → no-op (job fired early).
5. Pay and expire fired in parallel on an order at its deadline, 20 iterations → every iteration ends in exactly one of `paid` or `expired`, with stock and counters consistent with that outcome.
6. Sweep: 3 overdue pending orders with no jobs → after `sweep()`, all 3 expired. Two sweeps in parallel → each order expired once.
7. End to end with `ORDER_EXPIRY_SECONDS=2`: create via API, start relay and worker, wait up to 10 s → order is `expired` without any further API call.

**Implementation:**

```ts
async expireOrder(orderId: string): Promise<boolean> {
  return this.prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, paymentStatus: 'pending', expiresAt: { lte: new Date() } },
      data: { paymentStatus: 'expired', status: 'cancelled' },
    });
    if (count === 0) return false; // already paid, already expired, or not due

    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
    for (const line of [...order.lines].sort((a, b) => a.productId.localeCompare(b.productId))) {
      await tx.product.update({ where: { id: line.productId }, data: { inStock: { increment: line.quantity } } });
    }
    await tx.discountCoupon.updateMany({ where: { reservedByOrderId: orderId, usedAt: null }, data: { reservedByOrderId: null } });
    await tx.customer.update({ where: { id: order.customerId }, data: { abandonedOrdersCount: { increment: 1 } } });
    return true;
  });
}
```

- Processor: calls `expireOrder(job.data.orderId)`. If the order is still pending and not yet due (clock skew), throw so BullMQ retries with backoff.
- Sweep: `@Interval(EXPIRY_SWEEP_SECONDS * 1000)`; selects up to 100 overdue pending ids ordered by `expiresAt` and calls `expireOrder` on each. Safe on several workers because `expireOrder` is conditional.
- Extract the "return stock for order lines" loop into `StockService.release(tx, lines)`; Task 17 reuses it.

Commit: `feat(api): expire unpaid orders with delayed job and sweep`.

### Task 16: Confirmation email

**Files:**
- Create: `apps/api/src/notifications/mailer.ts` (interface `Mailer` + `SmtpMailer`), `order-confirmation.template.ts`, `email.processor.ts`, `notifications.service.ts`, `notifications.module.ts`
- Test: `apps/api/src/notifications/order-confirmation.template.spec.ts`, `apps/api/test/email.int-spec.ts`

**Tests first:**
- Template (unit): contains order id, each line with quantity and line total, discount, VAT with rate, total, formatted in the order currency (`£12.34`, `€12.34`); HTML-escapes product names; has a plain-text version.
- Integration with a fake `Mailer`:
  1. Paid order → after relay + worker, mailer called once with the customer's email; notification `sent`, `sentAt` set.
  2. Mailer fails twice then succeeds → notification `sent`, `attempts: 3`; order stays `paid` throughout.
  3. Mailer always fails → after `EMAIL_MAX_ATTEMPTS`, notification `failed` with `lastError`; order still `paid`; job is in the queue's failed set.
  4. Job delivered twice for a `sent` notification → mailer not called again.
  5. `retryFailed(orderId)` after the mailer recovers → notification `sent`.
- One test against real Mailpit (compose) is covered by the browser test in Task 23.

**Implementation notes:**
- Processor: load notification; if `sent`, return. Increment `attempts`. If `SystemSetting('email_failure_mode') = 'on'`, throw `Error('Simulated email outage')`. Send. Mark `sent`.
- On error: store `lastError`, rethrow so BullMQ applies backoff. In the worker `failed` event, when `job.attemptsMade >= job.opts.attempts`, mark the notification `failed`.
- Known limit to document: a crash after the SMTP send and before marking `sent` re-sends on retry (at-least-once). A production provider would receive the notification id as an idempotency key.

Commit: `feat(api): send order confirmation email with retries and failure state`.

### Task 17: Refunds

**Files:**
- Create: `apps/api/src/refunds/refunds.module.ts`, `refunds.controller.ts`, `refunds.service.ts`, `refund.processor.ts`
- Test: `apps/api/test/refunds.int-spec.ts`

**Tests first:**
1. `POST /orders/:id/refund` on a paid order → 202; `paymentStatus: refund_pending`; `Refund(pending, amountMinor = totalMinor)`; one `refund.requested` outbox row.
2. Refund on pending, expired, refund_pending or refunded order → 409 `ORDER_NOT_REFUNDABLE`.
3. Two parallel refund requests → one 202, one 409; one refund row.
4. After relay + worker: `paymentStatus: refunded`, `status: cancelled`, refund `completed`, stock returned, coupon still used, counters unchanged.
5. Refund job delivered twice → stock returned once.

**Implementation:** request = conditional `updateMany` (`paid` → `refund_pending`) + create refund + outbox row in one transaction. Processor = wait `REFUND_SIMULATED_DELAY_MS`, then one transaction: conditional `updateMany` on refund (`pending` → `completed`); if it matched, update the order and call `StockService.release`.

Commit: `feat(api): add full refunds processed by the worker`.

### Task 18: System demo tools

**Files:**
- Create: `apps/api/src/system/system.module.ts`, `system.controller.ts`, `system.service.ts`
- Test: `apps/api/test/system.int-spec.ts`

Registered only when `ENABLE_SYSTEM_TOOLS=true`; test that every route returns 404 when it is off.

- `GET /system/overview`: last 50 outbox rows; per queue the counts (waiting, delayed, active, completed, failed) and the 20 most recent jobs with attempts and failure reason; last 50 email notifications; current email failure mode.
- `PUT /system/email-failure` `{ enabled: boolean }`.
- `POST /system/emails/:orderId/retry`.

Commit: `feat(api): add guarded system overview and email failure switch`.

**Checkpoint 2:** explain to the author: the dual-write problem and how the outbox solves it; at-least-once delivery and why every job is idempotent; why both a delayed job and a sweep; what happens on a crash at each step (API after commit, relay mid-batch, worker mid-job, Redis down, SMTP down); what `SKIP LOCKED` does.

---

## Phase 5: Frontend

### Task 19: Web skeleton and API client

**Files:**
- Create: `apps/web/package.json`, `vite.config.ts`, `index.html`, `src/main.tsx`, `src/App.tsx`, `src/api/client.ts`, `src/api/hooks.ts`, `src/lib/money.ts`, `src/lib/session.ts`, `src/styles.css`
- Test: `apps/web/src/lib/money.test.ts`, `src/api/client.test.ts`

- `formatMoney(minor, currency)` via `Intl.NumberFormat`; test `1234, 'GBP'` → `£12.34`, `5, 'EUR'` → `€0.05`.
- `client.ts`: `fetch` wrapper with base URL from `VITE_API_URL`; throws `ApiError { code, message, status, details }` built from the error contract; mutating calls accept an idempotency key. Test error mapping.
- `session.ts`: the customer email lives in `sessionStorage` inside try/catch, exposed through a small context.
- Routes: `/` Shop, `/checkout`, `/orders`, `/orders/:id`, `/system`.
- Query keys from one factory: `['customer', email]`, `['products', email]`, `['orders', email, page]`, `['order', id]`, `['system']`.
- A top-level error boundary plus a per-page error block that shows `ApiError.message`.

Commit: `feat(web): add React skeleton, API client and money formatting`.

### Task 20: Shop and checkout

**Files:**
- Create: `apps/web/src/pages/ShopPage.tsx`, `CheckoutPage.tsx`, `src/components/EmailGate.tsx`, `ProductCard.tsx`, `Basket.tsx`, `PriceBreakdown.tsx`, `CouponPicker.tsx`, `src/hooks/useBasket.ts`
- Test: `apps/web/src/components/PriceBreakdown.test.tsx`, `src/hooks/useBasket.test.ts`, `src/pages/CheckoutPage.test.tsx`

Behaviour:
- Email gate: looks the customer up; an unknown email shows the API message and blocks ordering.
- Product cards show price in the customer's currency ("excl. VAT"), stock or "Available on backorder", and are disabled with a reason when not orderable.
- Basket in `sessionStorage`, keyed by email; quantity steppers; max quantity capped at stock unless backorder.
- Checkout calls `POST /orders/quote` (debounced 300 ms) on every basket or coupon change and renders the server's numbers. The client never calculates money.
- Coupon picker lists the customer's coupons; unusable ones are disabled with the reason.
- "Place order" generates one idempotency key per checkout attempt (`crypto.randomUUID()`, kept in a ref and reused on retry), disables the button while pending, and navigates to `/orders/:id` on success. API errors are shown inline next to the cause.

Tests: breakdown renders subtotal, discount, VAT with rate, total; basket add, change, remove, persistence; checkout sends the same key on a retried submit and shows an `OUT_OF_STOCK` error.

Commit: `feat(web): add shop and checkout with server-side quotes`.

### Task 21: Order page and order list

**Files:**
- Create: `apps/web/src/pages/OrderPage.tsx`, `OrdersPage.tsx`, `src/components/StatusBadge.tsx`, `ExpiryCountdown.tsx`, `OrderActions.tsx`, `PaymentAttempts.tsx`
- Test: `apps/web/src/components/OrderActions.test.tsx`, `ExpiryCountdown.test.tsx`

- Order page polls `GET /orders/:id` every 3 s while the state can still change (`pending`, `refund_pending`, or email `pending`) and stops otherwise (`refetchInterval` as a function).
- Buttons come only from `availableActions`: "Pay (simulate success)", "Pay (simulate failure)", "Request refund" (with a confirm step). Each click uses a fresh idempotency key and disables the buttons while pending.
- Countdown from `expiresAt`; cleans up its timer on unmount; at zero it shows "Expired, updating…" and triggers a refetch.
- Shows payment attempts, refund state and confirmation email state.
- Orders page: paginated list with status badges; empty state with a link to the shop.

Tests: actions render per `availableActions`; countdown reaches zero and calls `onElapsed` once (fake timers).

Commit: `feat(web): add order detail with live status and order list`.

### Task 22: System page and responsive pass

**Files:**
- Create: `apps/web/src/pages/SystemPage.tsx`
- Modify: `apps/web/src/styles.css`

- System page, labelled "Demo tool, not a customer feature": queue counts, recent jobs, outbox rows, email notifications with a retry button, the email failure switch, a link to Mailpit. Polls every 2 s.
- Responsive pass at 375 px, 768 px and 1280 px: no horizontal scroll, tap targets at least 44 px, tables become stacked cards on phones. Check in the browser at each width.
- Accessibility pass: labels on inputs, buttons are real buttons, status is text not only colour, visible focus.

Commit: `feat(web): add system demo page and responsive layout`.

---

## Phase 6: Delivery

### Task 23: Browser test

**Files:**
- Create: `apps/web/playwright.config.ts`, `apps/web/e2e/order-lifecycle.spec.ts`

One test against the running compose stack: enter Alice's email → add two products → apply `SOFA20` → place order → pay (failure) → still payable → pay (success) → status paid → confirmation email present in Mailpit (via its HTTP API, `GET :8025/api/v1/messages`) with the right total → request refund → status becomes refunded.

A second short test with `ORDER_EXPIRY_SECONDS=5`: create an order, do nothing, status becomes expired and the pay buttons disappear.

Commit: `test(web): add browser test for the order lifecycle`.

### Task 24: One-command local run and CI

**Files:**
- Create: `apps/api/Dockerfile`, `apps/web/Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`
- Modify: `docker-compose.yml`

- Compose adds `migrate` (runs `prisma migrate deploy` and the seed, then exits), `api`, `worker` (same image, different command), `web`. `api` and `worker` depend on `migrate` completing.
- From a clean clone: `cp .env.example .env && docker compose up --build`. Expected: web on 5173, API on 3000, docs on 3000/docs, Mailpit on 8025.
- Verify multi-instance behaviour for real: `docker compose up --scale worker=2 --scale api=2` (API behind distinct ports or without host ports), run the lifecycle, confirm one email and one expiry per order in the System page. Record the result in `docs/ARCHITECTURE.md`.
- Verify restart behaviour: create an order, `docker compose stop worker`, pay it, `docker compose start worker` → the email arrives. Stop Redis, pay an order, start Redis → the email arrives. Record both.
- CI: Node 20; `npm ci`; lint; typecheck; unit tests; integration tests (Testcontainers works on GitHub runners); web tests; build.

Commit: `chore(infra): add full compose stack and CI workflow`.

### Task 25: Documentation

**Files:**
- Create: `README.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/PRODUCTION.md`, `docs/AI_USAGE.md`

Each maps to a deliverable in section 8 of the brief. Keep every document short and practical.

- **README (8.2):** what it is; prerequisites; one-command start; URLs; seeded customers and what each demonstrates; a two-minute demo script for every flow, including shortening the expiry window and switching email failure on; how to run tests; links to the other documents.
- **ARCHITECTURE (8.3):** Mermaid diagram of the production architecture (load balancer, API instances, worker instances, Postgres primary with replica, managed Redis, email provider, payment provider with webhooks, metrics and logs); responsibilities per component; data flow for create, pay, expire, email, refund; a table marking each component as implemented, simulated or to introduce.
- **DECISIONS (8.4):** key decisions with the alternative rejected and why (outbox + BullMQ vs Postgres-only queue vs RabbitMQ; NestJS; Prisma; conditional updates vs explicit locks; `expiresAt` as the source of truth; per-line rounding); every business assumption from the design; known limitations (no authentication, at-least-once email, relay polling delay, coupons not restored on refund, single region, no shipping).
- **PRODUCTION (8.6):** authentication and per-customer access; payment provider with signed webhooks and reconciliation; email provider with idempotency keys and bounce handling; outbox relay via change data capture at higher volume; metrics, alerts on queue depth, outbox lag and failed jobs; structured logs with request and order ids; zero-downtime migrations; rate limiting; secrets management; backups and restore tests; load test of the stock guard; data retention for personal data.
- **AI_USAGE (8.7):** how AI was used for requirement analysis, research, implementation, review and fixes; 4 to 6 real excerpts (the hidden-rules analysis, the three queue options, the business rules review, one bug found in review, one place where the author overruled the AI); what was verified by hand. No personal or unrelated information.

Commit: `docs: add README, architecture, decisions, production and AI usage notes`.

### Task 26: Final review

1. Fresh clone into a temp folder → follow the README exactly → every demo step works.
2. Full test run: unit, integration, web, browser. All green; paste the counts into the README.
3. Run @superpowers:requesting-code-review on the whole repository; fix what it finds.
4. Read every document once more against section 8 of the brief; confirm each deliverable is present.
5. Use @superpowers:verification-before-completion before telling the author it is done.
6. Ask the author whether to create the GitHub repository and push. Do not push without that.

**Checkpoint 3 (final):** a mock interview: the author explains the architecture, one race condition, the outbox, and three limitations in their own words. Fix any documentation that the explanation contradicts.

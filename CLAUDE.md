# CLAUDE.md

Guidance for AI coding agents (and people) working in this repository. The README covers how to
run it; `docs/` explains why it is built this way. Read `docs/DECISIONS.md` before changing a
rule.

## Layout

npm workspaces, Node 20 (`.nvmrc`):

- `apps/api`: NestJS 11 + Prisma 6 (Postgres 16). Two entry points from one codebase:
  `main.ts` (HTTP API) and `worker.ts` (outbox relay, BullMQ consumers, sweeps). The worker
  listens on no port; `process-separation.spec.ts` fails if a module ends up in the wrong
  process.
- `apps/web`: React 18 + Vite + TanStack Query v5 + React Router 6. Every API call goes through
  `src/api/client.ts`.
- `packages/shared`: the API contract (`api-contract.ts`) and the constants both sides use
  (statuses, error codes, limits). Build it before typechecking the apps:
  `npm run build -w @fena/shared`.
- `docs/plans/`: the approved design and plan. Do not edit them; they record what was agreed.

## Commands

```bash
npm run lint && npm run typecheck              # eslint + prettier, tsc in every workspace
npm test                                       # API (Jest) and web (Vitest) unit tests
npm run test:int -w @fena/api                  # integration tests, Testcontainers (Docker)
npm run e2e                                    # Playwright against its own Compose stack
npm run load-test                              # k6 against its own Compose stack
```

Run all of them before calling a change done. Integration tests and e2e need Docker running;
each takes a few minutes. If Testcontainers reports a port that was never bound, Docker hiccupped:
rerun.

## Rules that must hold

- **Money is integer minor units** (`*Minor`). VAT in basis points. Rounding is half up per line
  (`orders/pricing.ts`). No floats for amounts.
- **One clock: the database's.** Deadlines, `secondsUntilExpiry`, `availableActions` and business
  timestamps use Postgres `now()` (`prisma/database-clock.ts`, `dbgenerated` defaults). Never
  compare against `new Date()` for a business decision.
- **Check and change in one statement.** Stock, coupon reservation, pay, expire and refund
  transitions are conditional `UPDATE`s or row locks in raw SQL, not read-then-write. Writes use
  `WRITE_TRANSACTION_OPTIONS`.
- **Side effects go through the outbox.** A state change and its event are written in the same
  transaction (`addOutboxEvent`); the relay moves them to BullMQ. Never enqueue from a request.
  Every queue has a sweep that recovers lost jobs.
- **Idempotency.** Order creation and payment need an `Idempotency-Key`; a replay returns the
  stored result.
- **The contract lives in `@fena/shared`.** API DTO classes `implements` the shared interfaces
  (they also carry the Swagger and validation decorators); the web reads them as `Json<T>`.
  Change the contract there first, then both sides.
- **Errors** are `DomainError` with a code from `ERROR_CODES`; the exception filter gives every
  error the body `{ error: { code, message, details? } }`. Never return raw internal errors to
  customers.
- **The order response never contains the customer's email.**
- **Migrations:** two partial indexes are raw SQL that Prisma cannot describe. Create migrations
  with `--create-only` and delete the statements that drop them (see `schema.prisma`).

## Tests

- New behaviour gets a test first. Business rules: unit tests next to the code. Anything with
  SQL, locks, queues or time: an integration test in `apps/api/test`.
- Concurrency tests are deterministic: hold the contended row locked, wait until the database
  reports every request blocked (`waitForBlocked`), then release (`releaseTogether`). Do not
  rely on timing.
- Web tests run against a fake `fetch`; fixtures are in `apps/web/src/test/fixtures.ts`.

## Style

- Comments explain why, in plain English. Keep it simple: no new abstraction or dependency
  without a reason, and disk space is tight, so prefer none.
- Commits: `type(scope): description` (for example `fix(api): ...`, `test(web): ...`). Never
  amend or rewrite published history.
- Do not commit `.env`; settings come from `.env.example` and `docker-compose.yml`.
- Known limitations (no authentication, no rate limits, an unauthenticated System page) are
  deliberate and listed in `docs/DECISIONS.md`. Update that list when you change one.

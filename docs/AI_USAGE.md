# AI-assisted development

Answers section 8.7 (and section 4) of the brief: how AI was used, with real excerpts.

Almost all code in this repository was written by an AI coding agent (Claude Code). The author
approved the business rules and went through every decision at checkpoints. This document says
how the work was organised so that the result can be checked, and where it went wrong.

## Working method

1. **Design and plan first.** A design document and a plan of 26 tasks were written and
   committed before any code (`docs/plans`, commits `b31a2e4` and `20fd1d2`). The business
   rules in the design were approved by the author before implementation started.
2. **One task, one agent, one commit.** Each task was given to a builder agent with a written
   brief. Test first. One commit per task.
3. **Independent review after every group of tasks.** A second agent reviewed the code
   read-only. It did not see the builder's reasoning, only the repository.
4. **Reports are not trusted.** The main session ran lint, typecheck and all tests itself after
   every group, twice for the integration tests, instead of accepting "all green" from an agent.
5. **Checkpoints.** After each phase the AI explained the decisions to the author in plain
   language before the next phase started (the plan lists what each checkpoint must cover).

## 1. Analyse requirements and plan

The AI read the brief and listed the rules the brief does not state (what a coupon applies to,
when stock is taken, what a refund gives back, pay against expire). The answers are the
"Business assumptions" in [DECISIONS.md](DECISIONS.md). It also noticed that the brief mentions
initial data that was not received; the seed is therefore our own.

## 2. Research and explore solutions

Three ways to run background work were compared before choosing: BullMQ with an outbox, a
Postgres-only queue (pg-boss), and RabbitMQ. The reasons are in [DECISIONS.md](DECISIONS.md).
During the build, library behaviour was checked in the library source, not assumed. Two examples
are in the review findings below (ioredis offline queue, nodemailer `socketTimeout`).

## 3. Implement

Instruction given to every builder:

> strict TDD (failing test first, watch it fail, minimal fix, pass)... Report: the failing-test
> evidence before the fix.

Builders sometimes disagreed with their brief. One example, from a builder's report:

> `failed` is written inside the job on its last attempt, in the same statement that stores
> `lastError`, not in the `failed` event handler. An event handler is not awaited, so a shutdown
> could leave a failed job with a `pending` notification.

Other cases where the builder changed the brief and was right: the sweep also stops when a full
batch made no progress (otherwise it spins); only unroutable outbox rows are dead-lettered (a
Redis outage must not throw away healthy rows); only the failure of an email is fenced, a late
success is still recorded (the mail server did accept it).

## 4. Review, validate and improve

Excerpt from the reviewer's prompt:

> READ-ONLY independent code review. Do not edit, create or delete any file in the repo... Do
> not speculate: mark each finding CONFIRMED (you traced it) or PLAUSIBLE (state what is
> unverified).

Three findings, as the reviewer wrote them:

> IMPORTANT, CONFIRMED: `queue.add` hangs when Redis is down, and the worker can then never shut
> down... ioredis defaults `enableOfflineQueue: true` and only flushes queued commands when
> `maxRetriesPerRequest` is a number. So `add` never rejects, and the `catch` never runs.

> IMPORTANT — email result is written without checking the claim is still owned, and the lease
> does not bound the send... In nodemailer, `socketTimeout` is `socket.setTimeout(...)`, an
> inactivity timeout, not a total.

> IMPORTANT, CONFIRMED: a lost create response plus a reload creates a duplicate order... The
> key Map lives in a useRef, while the basket survives in sessionStorage.

## 5. Identify and correct issues

Issues found after the code was written and "green", and the commit that fixed each.

| What was wrong                                                                                      | How it was found               | Fix       |
| --------------------------------------------------------------------------------------------------- | ------------------------------ | --------- |
| A large basket overflowed the 32-bit total; a coupon above 100% gave a negative price               | Review                         | `cc55fe8` |
| Tests that could not fail (a sum compared with itself)                                              | Review                         | `57f12b6` |
| Order detail returned the customer's email, the only credential; isolation level not stated         | Review                         | `bf9a0e2` |
| Concurrency tests fired requests together but did not prove they overlapped                         | Review                         | `c527ece` |
| Deadline fields and job delay used the application clock, the deadline the database clock           | Running it (see below)         | `e929cf1` |
| `queue.add` never rejects while Redis is down: relay tick and SIGTERM hung                          | Review                         | `bf5322c` |
| Unroutable outbox rows were retried for ever and could starve the batch                             | Review                         | `75c87b7` |
| An expiry job that woke early used up its 5 attempts in about 15 seconds                            | Review                         | `e77a410` |
| Deadline SQL depended on the session time zone (`timestamp` against `now()`)                        | Review                         | `f9c62b2` |
| Shutdown waited for the whole backlog; "parallel" tests passed when run one after another           | Review                         | `f6c566c` |
| A slow sender could overwrite another worker's `sent` with `failed`; a send could outlive its lease | Review                         | `d0444a4` |
| A refund whose job was lost from Redis stayed `refund_pending` for ever                             | Review                         | `327dbc5` |
| A `pending` email behind a dead job could not be retried                                            | Review                         | `5e1e34a` |
| A test helper counted its own timer: 1 failure in 10 runs                                           | Repeated full runs             | `9512770` |
| Web: order created, answer lost, reload, "Place order" created a second order                       | Review                         | `baa49b3` |
| An email whose job gave up or was lost from Redis waited for a person: no email sweep               | Writing the docs, final review | `62d09ff` |
| Postgres and Redis published on all interfaces; a NUL character in an id gave a 500                 | Final review                   | `1243fd0` |

Three more fixes followed the frontend tasks: stale polls hiding the order state (`0fc79d8`),
the quantity limit of backorder products (`1788bcc`), status changes not announced to screen
readers (`5900070`).

### Full review (four parallel reviewers)

After the build was finished, four reviewers ran at the same time, each on one dimension and
read-only: security, races and concurrency, performance, and correctness. Their confirmed
findings were then fixed test first, one commit per group (one with a follow-up). Two of the reviewers' methods are
worth noting: the performance reviewer measured with `EXPLAIN` on 1 million synthetic orders,
and the correctness reviewer fuzzed the pricing against an exact reference on 18,909 orders with
0 mismatches (that check is now a seeded unit test, `pricing.property.spec.ts`).

| What was wrong                                                                                                      | Fix                  |
| ------------------------------------------------------------------------------------------------------------------- | -------------------- |
| A send cut off at 30 s gave its claim back but could still be delivered: the retry sent a second copy               | `59ba87f`            |
| "Your order is confirmed" could be sent after the order was refunded                                                | `59ba87f`            |
| Sweep and manual retry on the same finished job: BullMQ's refusal to remove a running job became a 500              | `59ba87f`            |
| `createdAt` and `Refund.requestedAt` came from the instance's clock (Prisma fills `@default(now())` itself)         | `6914efa`, `adc9135` |
| The order list grouped every order line in the table for a page of 20; "Items" counted lines, not units             | `cff2ee0`            |
| The relay sorted the whole backlog on every tick; the email sweep read the whole table every minute                 | `cff2ee0`            |
| Failed jobs were kept in Redis for ever, which runs with `noeviction`                                               | `cff2ee0`            |
| An oversized or malformed body and a lost database connection were 500s; the 503 claimed nothing was committed      | `d629757`            |
| Any number of failed payment attempts per order; a NUL in the email retry route gave a 500; `X-Powered-By`          | `d629757`            |
| Create re-priced the basket and never compared it with the total the customer saw                                   | `3a0a41c`            |
| 100 rows that always fail kept the expiry and refund sweeps from every newer row                                    | `bbeed29`            |
| Two "proven overlap" tests did not contend where they said; four risky pairs had no test                            | `bbeed29`            |
| The list said "Awaiting payment" where the order page said "Expired, updating…"                                     | `bbeed29`            |
| Mailpit, the web app and the API were published on all interfaces; Docker killed the worker in the middle of a send | `7243c60`            |

`adc9135` was found while fixing, not by a reviewer: spelled `now()`, the new column default was
read back by Prisma as its own default and planned again in every later migration.

**The clock incident: wrong in a way only running it showed.** All tests were green. Then the
laptop slept, Docker's clock fell 13 minutes behind the host, and 6 to 8 time-related tests
failed. This was not a test problem. The deadline was set and enforced on the database clock,
but `secondsUntilExpiry`, `availableActions` and the delay of the expiry job were calculated
from the application clock. With the clocks apart, a new order showed 0 seconds and no pay
action. Neither the builder nor the reviewer had seen it by reading. The fix (`e929cf1`) reads
`now()` from the database everywhere; a test now shifts the application clock by an hour in
both directions, and the whole suite passes with the host shifted by 13 minutes either way.

## Where the author decided or overruled

- The business rules (the "Business rules" section of the design document) were reviewed and
  approved by the author before any code was written.
- The work stopped at each checkpoint until the author had read the explanation.

<!-- AUTHOR: add 1-2 examples from the planning conversations (requirement analysis, queue options) -->

## What was verified by hand or by running

- Lint, typecheck, unit and integration tests were re-run by the main session after every task
  group, never taken from an agent's report. Counts over time (unit / integration): 86 / 214,
  87 / 229, 99 / 280, 99 / 304, 99 / 329; after the full review 110 API unit, 364 integration,
  114 web unit.
- Each concurrency test was seen failing with its guard replaced by read-then-write (`c527ece`).
- Manual runs on the Compose stack: two API and two worker instances, worker stopped, Redis
  stopped. Results are in [ARCHITECTURE.md](ARCHITECTURE.md#verified-behaviour).
- For these documents: the Compose commands, demo flows 1 to 3 and every test command in the
  README were run on 2026-12-04; statements about behaviour were checked against the code.

## Limits of this approach

- The reviewer is the same kind of model as the builder. It finds a lot, but it can share blind
  spots. The clock incident is the proof: it took a real fault to show it.
- Every review round found real defects. So there are probably some left that nobody found.
- Two things were seen once and not explained: a Testcontainers start timeout (Docker Desktop
  did not bind a port in time) and a single test failure during a builder's work that did not
  reproduce in 9 later full runs.
- The author did not type most of the code. Understanding comes from the checkpoints, from
  reading the code and comments, and from being able to explain each decision in
  [DECISIONS.md](DECISIONS.md).

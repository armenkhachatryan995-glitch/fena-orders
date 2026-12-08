// k6 load test: `npm run load-test` (runs k6 in Docker against a throwaway stack).
// See scripts/load-test.mjs for how the stack is started, and docs/PRODUCTION.md
// for the latest results.
//
// Two traffic shapes run at the same time, at a fixed arrival rate (requests
// keep coming even when the server slows down, as real customers do):
//   - browse:   look up the customer, list products, price a basket (read-heavy);
//   - checkout: place an order, pay it, read it back (writes, outbox, email).
// Every checkout orders the backorder bookshelf, which can always be ordered:
// it is also one hot row (its stock) that every order updates, the worst case
// for lock contention.
//
// LOAD=steady (default) holds a realistic rate for one minute and checks the
// thresholds. LOAD=stress raises the checkout rate step by step to find where
// latency starts to grow.
/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://web:3000';
const LOAD = __ENV.LOAD || 'steady';

const CUSTOMERS = [
  'alice@example.test',
  'brian@example.test',
  'chloe@example.test',
  'dmitri@example.test',
  'emma@example.test',
];
const BASKET = [{ productId: 'prod_backorder_bookshelf', quantity: 1 }];

const SCENARIOS = {
  steady: {
    browse: {
      executor: 'constant-arrival-rate',
      exec: 'browse',
      rate: 50,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 50,
      maxVUs: 200,
    },
    checkout: {
      executor: 'constant-arrival-rate',
      exec: 'checkout',
      rate: 10,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 20,
      maxVUs: 200,
    },
  },
  stress: {
    checkout: {
      executor: 'ramping-arrival-rate',
      exec: 'checkout',
      startRate: 10,
      timeUnit: '1s',
      stages: [
        { target: 50, duration: '30s' },
        { target: 100, duration: '30s' },
        { target: 200, duration: '30s' },
        { target: 300, duration: '30s' },
      ],
      preAllocatedVUs: 100,
      maxVUs: 1000,
    },
  },
};

export const options = {
  scenarios: SCENARIOS[LOAD],
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  thresholds:
    LOAD === 'steady'
      ? {
          http_req_failed: ['rate<0.01'],
          'http_req_duration{scenario:browse}': ['p(95)<300'],
          'http_req_duration{scenario:checkout}': ['p(95)<500'],
          checks: ['rate>0.99'],
        }
      : {},
};

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** 16 to 128 characters of letters, digits, `-` and `_`, as the API requires. */
function idempotencyKey(kind) {
  return `load-${kind}-${__VU}-${__ITER}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

export function browse() {
  const email = pick(CUSTOMERS);
  const query = `email=${encodeURIComponent(email)}`;
  const lookup = http.get(`${BASE_URL}/customers/lookup?${query}`, {
    tags: { name: 'GET /customers/lookup' },
  });
  check(lookup, { 'lookup 200': (r) => r.status === 200 });
  const products = http.get(`${BASE_URL}/products?${query}`, { tags: { name: 'GET /products' } });
  check(products, { 'products 200': (r) => r.status === 200 });
  const quote = http.post(
    `${BASE_URL}/orders/quote`,
    JSON.stringify({ email, items: BASKET, couponCode: null }),
    { headers: JSON_HEADERS, tags: { name: 'POST /orders/quote' } },
  );
  check(quote, { 'quote 200': (r) => r.status === 200 });
}

export function checkout() {
  const email = pick(CUSTOMERS);
  const created = http.post(
    `${BASE_URL}/orders`,
    JSON.stringify({ email, items: BASKET, couponCode: null }),
    {
      headers: { ...JSON_HEADERS, 'Idempotency-Key': idempotencyKey('order') },
      tags: { name: 'POST /orders' },
    },
  );
  if (!check(created, { 'order 201': (r) => r.status === 201 })) return;
  const orderId = created.json('id');

  const paid = http.post(
    `${BASE_URL}/orders/${orderId}/payments`,
    JSON.stringify({ outcome: 'succeed' }),
    {
      headers: { ...JSON_HEADERS, 'Idempotency-Key': idempotencyKey('pay') },
      tags: { name: 'POST /orders/:id/payments' },
    },
  );
  check(paid, {
    'payment 201': (r) => r.status === 201,
    'order paid': (r) => r.status === 201 && r.json('order.paymentStatus') === 'paid',
  });

  const read = http.get(`${BASE_URL}/orders/${orderId}`, { tags: { name: 'GET /orders/:id' } });
  check(read, { 'order 200': (r) => r.status === 200 });
}

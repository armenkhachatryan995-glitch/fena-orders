import { readSession, removeSession, writeSession } from './storage';

/** [request fingerprint, idempotency key], oldest first. */
export type OrderKeyEntry = [fingerprint: string, key: string];

/**
 * Only the latest few requests are remembered. One would cover "reload and
 * submit again"; a few also cover "change the basket and change it back".
 * More is pointless: a person does not have more unanswered orders than that.
 */
export const MAX_ORDER_KEYS = 5;

// Per email, like the basket it belongs to (see useBasket).
const storageKey = (email: string) => `fena.orderKeys.${email}`;

const isEntry = (value: unknown): value is OrderKeyEntry =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'string' &&
  typeof value[1] === 'string';

/** Stored data is untrusted: anything odd means "no keys", which only costs a fresh key. */
export function loadOrderKeys(email: string): OrderKeyEntry[] {
  const stored = readSession<unknown>(storageKey(email));
  return Array.isArray(stored) && stored.every(isEntry) ? stored.slice(-MAX_ORDER_KEYS) : [];
}

export function saveOrderKeys(email: string, entries: OrderKeyEntry[]): void {
  writeSession(storageKey(email), entries);
}

export function forgetOrderKeys(email: string): void {
  removeSession(storageKey(email));
}

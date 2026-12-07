import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from '@playwright/test';

/**
 * Stopping and starting services of the e2e compose stack, for the
 * resilience demos. Only when `npm run e2e:video` started that stack (it sets
 * E2E_COMPOSE_PROJECT): a test must never stop services of a stack it did not
 * start, such as the one someone is using for a demo.
 */

const PROJECT = process.env.E2E_COMPOSE_PROJECT;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export function skipUnlessComposeControl(): void {
  test.skip(
    !PROJECT,
    'Demo only: stops and starts services of the stack. Runs under `npm run e2e:video`, ' +
      'which starts its own compose project for it.',
  );
}

export function compose(...args: string[]): void {
  if (!PROJECT) throw new Error('E2E_COMPOSE_PROJECT is not set');
  execFileSync('docker', ['compose', '-p', PROJECT, ...args], { cwd: ROOT, stdio: 'inherit' });
}

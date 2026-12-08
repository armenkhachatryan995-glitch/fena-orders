import { defineConfig, devices, type ReporterDescription } from '@playwright/test';

/**
 * Browser tests against a stack that is ALREADY RUNNING; nothing is started
 * from here. The easy way is `npm run e2e` in the repository root: it starts
 * a separate, freshly seeded compose stack with a short payment window, runs
 * these tests against it and removes it again (see scripts/e2e.mjs for why).
 *
 * `npm run test:e2e -w @fena/web` runs them against whatever these point at:
 *   E2E_BASE_URL     the web app  (default http://localhost:5173)
 *   E2E_API_URL      the API      (default http://localhost:3000)
 *   E2E_MAILPIT_URL  the inbox    (default http://localhost:8025)
 *
 * E2E_VIDEO=1 (set by `npm run e2e:video`) records a video of every test at
 * 1280x800, slowed down and captioned (e2e/support/caption.ts) so a person
 * can follow it. Without it nothing below changes.
 */
const VIDEO = process.env.E2E_VIDEO === '1';
const VIDEO_SIZE = { width: 1280, height: 800 };
export default defineConfig({
  testDir: './e2e',
  // The tests change stock and coupons in one shared database: one at a time.
  workers: 1,
  fullyParallel: false,
  // No retries. A run uses up seeded data (a single-use coupon), so a retry
  // would start from a different state than the first try; and a test that
  // only passes the second time is a problem to look at, not to hide.
  retries: 0,
  forbidOnly: !!process.env.CI,
  // Video mode pauses to let captions be read: the same steps take longer.
  timeout: VIDEO ? 240_000 : 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    // Video mode: scripts/e2e.mjs reads which video belongs to which test from here.
    // (A relative outputFile is resolved against this file's folder.)
    ...(VIDEO
      ? [['json', { outputFile: '../../videos/.report.json' }] satisfies ReporterDescription]
      : []),
  ],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    // With no retries there is no "first retry" to record: keep the trace of
    // every failure instead (playwright-report/, open with `npx playwright show-report`).
    trace: 'retain-on-failure',
    ...(VIDEO
      ? {
          video: { mode: 'on', size: VIDEO_SIZE },
          viewport: VIDEO_SIZE,
          launchOptions: { slowMo: 300 },
        }
      : {}),
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], ...(VIDEO ? { viewport: VIDEO_SIZE } : {}) },
    },
  ],
});

/**
 * Configuration for the integration tests. `global-setup.ts` copies it into
 * `process.env` (together with the container URLs), so the tests never depend
 * on a developer's `.env` file and can assert against these exact values.
 */
export const TEST_ENV = {
  SMTP_HOST: 'localhost',
  // Nothing listens on port 1. Tests that send email put a fake mailer in
  // place; a test that forgets to cannot reach a real mail server (the
  // compose Mailpit on 1025), its send just fails.
  SMTP_PORT: '1',
  MAIL_FROM: 'orders@example.test',
  ORDER_EXPIRY_SECONDS: '600',
  EXPIRY_SWEEP_SECONDS: '60',
  OUTBOX_POLL_MS: '100',
  OUTBOX_PUBLISH_TIMEOUT_MS: '1000',
  EMAIL_MAX_ATTEMPTS: '3',
  EMAIL_BACKOFF_MS: '0',
  EMAIL_SWEEP_SECONDS: '60',
  EMAIL_SWEEP_AFTER_SECONDS: '300',
  EMAIL_GIVE_UP_AFTER_SECONDS: '86400',
  REFUND_SIMULATED_DELAY_MS: '0',
  REFUND_SWEEP_SECONDS: '60',
  REFUND_SWEEP_AFTER_SECONDS: '120',
  ENABLE_SYSTEM_TOOLS: 'true',
  // Not the default, so a test can tell the value really comes from here.
  MAILPIT_UI_URL: 'http://localhost:18025',
  API_PORT: '3000',
  WEB_ORIGIN: 'http://localhost:5173',
} as const;

import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

const positiveInt = z.coerce.number().int().positive();
const nonNegativeInt = z.coerce.number().int().nonnegative();

const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: positiveInt,
  MAIL_FROM: z.string().email(),
  ORDER_EXPIRY_SECONDS: positiveInt,
  EXPIRY_SWEEP_SECONDS: positiveInt,
  OUTBOX_POLL_MS: positiveInt,
  /** Longest one relay batch may wait for Redis; see OutboxRelayService. */
  OUTBOX_PUBLISH_TIMEOUT_MS: positiveInt,
  EMAIL_MAX_ATTEMPTS: positiveInt,
  EMAIL_BACKOFF_MS: nonNegativeInt,
  EMAIL_SWEEP_SECONDS: positiveInt,
  /**
   * How long an unsent email must have been left alone before the sweep queues
   * it again. Keep it well above what one email job needs (EMAIL_MAX_ATTEMPTS
   * sends with EMAIL_BACKOFF_MS doubling between them, about 30 s by default),
   * so that the sweep only acts when the job has given up or is lost.
   */
  EMAIL_SWEEP_AFTER_SECONDS: positiveInt,
  /** Age of an unsent email at which the sweep stops retrying it; see EmailSweep. */
  EMAIL_GIVE_UP_AFTER_SECONDS: positiveInt,
  REFUND_SIMULATED_DELAY_MS: nonNegativeInt,
  REFUND_SWEEP_SECONDS: positiveInt,
  /**
   * Age at which the sweep completes a refund that is still pending. Keep it
   * well above what the refund job needs when all is well (5 attempts of
   * REFUND_SIMULATED_DELAY_MS each, plus 1+2+4+8 s of backoff between them),
   * so that the sweep only acts when the job is lost or has given up.
   */
  REFUND_SWEEP_AFTER_SECONDS: positiveInt,
  ENABLE_SYSTEM_TOOLS: z.enum(['true', 'false']).transform((value) => value === 'true'),
  /**
   * Where a browser opens the fake inbox; the System page links to it. Only
   * the deployment knows the published port, so it comes from here and not
   * from a constant in the web bundle.
   */
  MAILPIT_UI_URL: z.string().url().default('http://localhost:8025'),
  API_PORT: positiveInt,
  WEB_ORIGIN: z.string().url(),
});

export type Env = z.infer<typeof envSchema>;

/** Validates the given variables. Throws one error that names every problem. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}

/**
 * Reads `.env` (from the working directory, then from the repository root) and
 * validates the result. Variables that are already set are never overwritten,
 * so real environment variables and test setup always win over the file.
 */
export function loadEnv(): Env {
  loadDotenv({
    path: [resolve(process.cwd(), '.env'), resolve(__dirname, '../../../../.env')],
    quiet: true,
  });
  return parseEnv(process.env);
}

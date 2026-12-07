import { parseEnv } from './env';

const valid = {
  DATABASE_URL: 'postgresql://fena:fena@localhost:5433/fena_orders',
  REDIS_URL: 'redis://localhost:6380',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  MAIL_FROM: 'orders@example.test',
  ORDER_EXPIRY_SECONDS: '600',
  EXPIRY_SWEEP_SECONDS: '60',
  OUTBOX_POLL_MS: '1000',
  OUTBOX_PUBLISH_TIMEOUT_MS: '5000',
  EMAIL_MAX_ATTEMPTS: '5',
  EMAIL_BACKOFF_MS: '2000',
  EMAIL_SWEEP_SECONDS: '60',
  EMAIL_SWEEP_AFTER_SECONDS: '300',
  EMAIL_GIVE_UP_AFTER_SECONDS: '86400',
  REFUND_SIMULATED_DELAY_MS: '3000',
  REFUND_SWEEP_SECONDS: '60',
  REFUND_SWEEP_AFTER_SECONDS: '120',
  ENABLE_SYSTEM_TOOLS: 'true',
  API_PORT: '3000',
  WEB_ORIGIN: 'http://localhost:5173',
};

describe('parseEnv', () => {
  it('returns typed values', () => {
    const env = parseEnv(valid);

    expect(env.ORDER_EXPIRY_SECONDS).toBe(600);
    expect(env.API_PORT).toBe(3000);
    expect(env.ENABLE_SYSTEM_TOOLS).toBe(true);
    expect(env.DATABASE_URL).toBe(valid.DATABASE_URL);
  });

  it('defaults the inbox link and rejects one that is not a URL', () => {
    expect(parseEnv(valid).MAILPIT_UI_URL).toBe('http://localhost:8025');
    expect(parseEnv({ ...valid, MAILPIT_UI_URL: 'http://localhost:8026' }).MAILPIT_UI_URL).toBe(
      'http://localhost:8026',
    );
    expect(() => parseEnv({ ...valid, MAILPIT_UI_URL: 'not a url' })).toThrow(/MAILPIT_UI_URL/);
  });

  it('fails fast and names every missing or invalid variable', () => {
    const { DATABASE_URL: _removed, ...rest } = valid;

    expect(() => parseEnv({ ...rest, API_PORT: 'abc' })).toThrow(/DATABASE_URL[\s\S]*API_PORT/);
  });
});

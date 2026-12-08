// `npm run e2e`: the browser tests, from nothing to a result.
//
// The tests need two things the everyday stack does not give them:
//   - a known database. They use up seeded data (the SOFA20 coupon works once
//     and is not given back by a refund), so a second run on the same
//     database could not pass. There is deliberately no "reset" endpoint in
//     the API for tests; a new, empty database is the honest reset;
//   - a short payment window, so that "the order expires by itself" can be
//     watched in seconds. The window is a server setting, not something a
//     test can or should change at run time.
// So this starts a SECOND compose project from the same docker-compose.yml:
// its own containers, its own (new) volumes, its own host ports and
// ORDER_EXPIRY_SECONDS=20. The stack you may have running for the demo is not
// touched, and the tests are repeatable by construction. Because the stack is
// this script's own, the resilience specs may stop and start its worker and
// Redis (E2E_COMPOSE_PROJECT; without it, as against a stack someone else
// started, those specs skip themselves).
//
// 20 seconds is long enough for the lifecycle test (it pays a few seconds
// after placing the order) and short enough to wait for in the expiry test.
//
// Options (environment): E2E_KEEP_STACK=1 leaves the stack up afterwards for
// inspection (web on http://localhost:5174). Arguments are passed on to
// Playwright: `npm run e2e -- --headed`.
//
// `--video` (`npm run e2e:video`) records the demo videos instead: every test
// is recorded, slowed down and captioned, and the videos are collected into
// `videos/` (NN-flow-name.webm, an .mp4 copy when ffmpeg is installed, and
// videos/index.html to watch them all). In this mode the stack also retries
// emails with a 1 s backoff instead of 2 s, so the email outage video shows
// all five attempts in about 15 seconds instead of 30.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectVideos, prepareVideoDir } from './e2e-videos.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDir = resolve(root, 'apps/web');
const PROJECT = 'fena-orders-e2e';
const video = process.argv.includes('--video');
const playwrightArgs = process.argv.slice(2).filter((arg) => arg !== '--video');

// Host ports next to the defaults (5173, 3000, 8025, ...), so both stacks can run.
const PORTS = {
  web: 5174,
  api: 3100,
  mailpitUi: 8026,
  mailpitSmtp: 1026,
  postgres: 5434,
  redis: 6381,
};

const env = {
  ...process.env,
  // For docker compose: these win over the values in `.env`.
  WEB_HOST_PORT: String(PORTS.web),
  API_HOST_PORT: String(PORTS.api),
  MAILPIT_UI_HOST_PORT: String(PORTS.mailpitUi),
  MAILPIT_SMTP_HOST_PORT: String(PORTS.mailpitSmtp),
  POSTGRES_HOST_PORT: String(PORTS.postgres),
  REDIS_HOST_PORT: String(PORTS.redis),
  ORDER_EXPIRY_SECONDS: '20',
  ENABLE_SYSTEM_TOOLS: 'true',
  // For Playwright: where that stack is.
  E2E_BASE_URL: `http://localhost:${PORTS.web}`,
  E2E_API_URL: `http://localhost:${PORTS.api}`,
  E2E_MAILPIT_URL: `http://localhost:${PORTS.mailpitUi}`,
  E2E_COMPOSE_PROJECT: PROJECT,
  ...(video ? { E2E_VIDEO: '1', EMAIL_BACKOFF_MS: '1000' } : {}),
};

/** Runs a command, shows its output, returns its exit code. */
function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}
const compose = (...args) => run('docker', ['compose', '-p', PROJECT, ...args]);

// Remove what an interrupted earlier run may have left, volumes included.
compose('down', '--volumes', '--remove-orphans');
if (video) prepareVideoDir(root);

let exitCode = 1;
try {
  // --wait returns when every service is healthy and the migrate job has finished.
  exitCode = compose('up', '--build', '--detach', '--wait');
  if (exitCode === 0) {
    const playwright = createRequire(resolve(webDir, 'package.json')).resolve(
      '@playwright/test/cli',
    );
    exitCode = run(process.execPath, [playwright, 'test', ...playwrightArgs], webDir);
  }
  // Collected after a failure too: the video of a failing test shows why.
  if (video) collectVideos(root);
  // What the services logged is the first thing needed to understand a failure.
  if (exitCode !== 0) compose('logs', '--no-color', '--tail', '200');
} finally {
  if (process.env.E2E_KEEP_STACK) {
    console.warn(
      `Stack left running: ${env.E2E_BASE_URL} (remove: docker compose -p fena-orders-e2e down -v)`,
    );
  } else {
    compose('down', '--volumes', '--remove-orphans');
  }
}
process.exit(exitCode);

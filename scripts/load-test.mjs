// `npm run load-test`: the k6 load test (scripts/load-test.js), from nothing to a result.
//
// Like `npm run e2e`, it starts its own compose project with new volumes, so
// the thousands of orders it places never reach the demo database, and
// removes it afterwards. k6 runs in Docker on that project's network and
// calls the API through nginx (`web:3000`), the same path as the browser.
// Nothing is installed on the machine.
//
// Options (environment):
//   LOAD=stress      ramp the checkout rate up instead of the steady run
//   API_REPLICAS=2   run two API instances behind nginx (default 1)
// Results depend on the machine: on a laptop, Docker shares its CPUs between
// the database, Redis, the API, the worker and k6 itself.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = 'fena-orders-load';
const K6_IMAGE = 'grafana/k6:2.4.0';
const apiReplicas = process.env.API_REPLICAS ?? '1';

const env = {
  ...process.env,
  // Host ports away from the demo (5173, ...) and e2e (5174, ...) stacks.
  WEB_HOST_PORT: '5175',
  API_HOST_PORT: '3200',
  MAILPIT_UI_HOST_PORT: '8027',
  MAILPIT_SMTP_HOST_PORT: '1027',
  POSTGRES_HOST_PORT: '5435',
  REDIS_HOST_PORT: '6382',
  ENABLE_SYSTEM_TOOLS: 'false',
};

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}
const compose = (...args) => run('docker', ['compose', '-p', PROJECT, ...args]);

compose('down', '--volumes', '--remove-orphans');
let exitCode = 1;
try {
  exitCode = compose('up', '--build', '--detach', '--wait', '--scale', `api=${apiReplicas}`);
  if (exitCode === 0) {
    exitCode = run('docker', [
      'run',
      '--rm',
      '--network',
      `${PROJECT}_default`,
      '-v',
      `${resolve(root, 'scripts')}:/scripts:ro`,
      '-e',
      `LOAD=${process.env.LOAD ?? 'steady'}`,
      K6_IMAGE,
      'run',
      '/scripts/load-test.js',
    ]);
  }
} finally {
  compose('down', '--volumes', '--remove-orphans');
}
process.exit(exitCode);

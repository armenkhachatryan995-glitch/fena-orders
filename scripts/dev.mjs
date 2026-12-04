// `npm run dev`: the API, the worker and the web app together, on this machine.
//
// Why a script and not `npm run dev --workspaces`: npm runs workspaces one
// after another, so the first watcher (which never exits) blocks the rest.
// Starting four processes and stopping them together is small enough that a
// dependency such as `concurrently` is not worth adding.
//
// What runs:
//   build   nest build --watch     ONE TypeScript compiler for apps/api
//   api     node --watch dist/main.js
//   worker  node --watch dist/worker.js
//   web     vite
// The API and the worker share the compiler on purpose. Two `nest start --watch`
// in the same folder would both write (and at start both delete) `dist`.
// `node --watch` restarts a process when a compiled file it has loaded changes.
//
// Needs Postgres, Redis and Mailpit: `docker compose up -d postgres redis mailpit`.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const apiDir = resolve(root, 'apps/api');
const webDir = resolve(root, 'apps/web');
const sharedDir = resolve(root, 'packages/shared');
const require = createRequire(import.meta.url);

// The tools are started as `node <their script>`, not through `npm run` or
// node_modules/.bin: no shell is involved, so signals reach the real process
// and the same line works on Windows.
const tsc = require.resolve('typescript/bin/tsc');
const nest = require.resolve('@nestjs/cli/bin/nest.js', { paths: [apiDir] });
const vite = resolve(
  dirname(require.resolve('vite/package.json', { paths: [webDir] })),
  'bin/vite.js',
);

const COLOURS = { build: 90, api: 36, worker: 35, web: 32 };
const children = [];
let stopping = false;

/**
 * Starts one process and prints each of its lines with a coloured name in
 * front. `onLine` also receives every line.
 */
function start(name, args, cwd, onLine) {
  const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = `\x1b[${COLOURS[name]}m${name.padEnd(6)}|\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => {
      process.stdout.write(`${prefix}${line}\n`);
      onLine?.(line);
    });
  }
  // The four belong together: if one stops by itself, stop the others too
  // instead of leaving a half-running system behind.
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`${prefix}exited with code ${code}; stopping the others`);
    stop(code ?? 1);
  });
  children.push(child);
}

function stop(exitCode) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  // Leave only when every child is gone, so no watcher survives in the background.
  const timer = setInterval(() => {
    if (children.every((child) => child.exitCode !== null || child.signalCode !== null)) {
      clearInterval(timer);
      process.exit(exitCode);
    }
  }, 100);
}

// Ctrl-C reaches the children as well (same terminal); this makes the script
// wait for them and covers a plain `kill` of the script.
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// The API loads the shared package from its compiled output: build it once.
// (After a change in packages/shared, restart `npm run dev`.)
const shared = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.json'], {
  cwd: sharedDir,
  stdio: 'inherit',
});
if (shared.status !== 0) process.exit(shared.status ?? 1);

start('web', [vite], webDir);
// The compiler prints this line after every compilation. After the first one
// `dist` is complete and the API and worker can start.
start('build', [nest, 'build', '--watch', '--preserveWatchOutput'], apiDir, (line) => {
  if (children.length > 2 || !line.includes('Watching for file changes')) return;
  start('api', ['--watch', 'dist/main.js'], apiDir);
  start('worker', ['--watch', 'dist/worker.js'], apiDir);
});

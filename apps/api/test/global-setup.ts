import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { TEST_ENV } from './helpers/test-env';

declare global {
  var __TEST_CONTAINERS__: StartedTestContainer[] | undefined;
}

const API_ROOT = resolve(__dirname, '..');

/**
 * Testcontainers looks for Docker at /var/run/docker.sock. Docker Desktop for
 * Mac can be installed without that symlink; its socket is then only at
 * ~/.docker/run/docker.sock. An explicit DOCKER_HOST always wins.
 */
function pointTestcontainersAtDocker(): void {
  if (process.env.DOCKER_HOST || existsSync('/var/run/docker.sock')) return;

  const desktopSocket = join(homedir(), '.docker', 'run', 'docker.sock');
  if (existsSync(desktopSocket)) {
    process.env.DOCKER_HOST = `unix://${desktopSocket}`;
    // The path the cleanup container (Ryuk) mounts from inside the Docker VM.
    process.env.TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE ??= '/var/run/docker.sock';
  }
}

/**
 * Starts a throwaway Postgres and Redis for the integration tests and applies
 * the migrations. Independent of docker-compose: random host ports, no volumes.
 */
export default async function globalSetup(): Promise<void> {
  pointTestcontainersAtDocker();

  const [postgres, redis] = await Promise.all([
    new PostgreSqlContainer('postgres:16-alpine')
      .withDatabase('fena_orders_test')
      .withUsername('fena')
      .withPassword('fena')
      .start(),
    new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  ]);
  globalThis.__TEST_CONTAINERS__ = [postgres, redis];

  Object.assign(process.env, TEST_ENV);
  process.env.DATABASE_URL = postgres.getConnectionUri();
  process.env.REDIS_URL = `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`;

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: API_ROOT,
    env: process.env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

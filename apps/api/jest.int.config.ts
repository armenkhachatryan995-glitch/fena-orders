import type { Config } from 'jest';

/** Integration tests against real Postgres and Redis (see test/global-setup.ts). */
const config: Config = {
  rootDir: '.',
  testEnvironment: 'node',
  testRegex: '\\.int-spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  moduleNameMapper: {
    '^@fena/shared$': '<rootDir>/../../packages/shared/src/index.ts',
  },
  globalSetup: '<rootDir>/test/global-setup.ts',
  globalTeardown: '<rootDir>/test/global-teardown.ts',
  maxWorkers: 1,
  testTimeout: 30000,
};

export default config;

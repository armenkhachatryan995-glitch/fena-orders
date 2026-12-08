import type { Config } from 'jest';

/** Unit tests: fast, no containers. Integration tests live in jest.int.config.ts. */
const config: Config = {
  rootDir: '.',
  testEnvironment: 'node',
  testRegex: 'src/.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  moduleNameMapper: {
    '^@fena/shared$': '<rootDir>/../../packages/shared/src/index.ts',
  },
};

export default config;

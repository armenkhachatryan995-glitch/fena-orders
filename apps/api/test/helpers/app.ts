import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/configure-app';

export interface TestAppOptions {
  /**
   * What `ENABLE_SYSTEM_TOOLS=true` does in `main.ts`: adds the `/system`
   * demo routes and, with them, the API's only connection to Redis. Off by
   * default, so API tests run as the API does in production: without Redis.
   */
  systemTools?: boolean;
}

/**
 * Boots the real `AppModule` with the same pipes and filter as `main.ts`.
 * `customize` can replace providers, for example the configuration:
 * `createTestApp((builder) => builder.overrideProvider(ENV).useValue(env))`.
 */
export async function createTestApp(
  customize: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
  { systemTools = false }: TestAppOptions = {},
): Promise<INestApplication> {
  const moduleRef = await customize(
    Test.createTestingModule({ imports: [AppModule.register({ systemTools })] }),
  ).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return app;
}

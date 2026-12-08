import { Global, Module } from '@nestjs/common';
import { type Env, loadEnv } from './env';

/** Injection token for the validated environment: `@Inject(ENV) env: Env`. */
export const ENV = Symbol('ENV');
export type { Env };

/** Validates the environment once at start-up; the app does not boot when it is invalid. */
@Global()
@Module({
  providers: [{ provide: ENV, useFactory: loadEnv }],
  exports: [ENV],
})
export class ConfigModule {}

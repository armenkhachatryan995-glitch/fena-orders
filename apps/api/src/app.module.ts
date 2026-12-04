import { type DynamicModule, Module } from '@nestjs/common';
import { CatalogModule } from './catalog/catalog.module';
import { ConfigModule } from './config/config.module';
import { HealthController } from './health/health.controller';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { RefundsModule } from './refunds/refunds.module';
import { SystemModule } from './system/system.module';

export interface AppOptions {
  /** `ENABLE_SYSTEM_TOOLS`: adds the `/system` demo routes. */
  systemTools: boolean;
}

/**
 * The API process. It handles requests and writes to the database; work for
 * the worker leaves through the outbox table, never through Redis.
 *
 * `register` instead of a fixed list of imports because of one conditional
 * module. `SystemModule` (demo tooling) needs the queues, so importing it
 * gives the API a Redis connection. With the flag off the module is not
 * imported at all: its routes do not exist (404) and the API has no Redis
 * connection. A guard that answers 404 on registered routes would leave the
 * connection in place. See process-separation.spec.ts.
 */
@Module({})
export class AppModule {
  static register({ systemTools }: AppOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule,
        PrismaModule,
        CatalogModule,
        OrdersModule,
        PaymentsModule,
        RefundsModule,
        ...(systemTools ? [SystemModule] : []),
      ],
      controllers: [HealthController],
    };
  }
}

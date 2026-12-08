import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { ExpiryModule } from './expiry/expiry.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OutboxRelayModule } from './outbox/outbox-relay.module';
import { PrismaModule } from './prisma/prisma.module';
import { QueuesModule } from './queues/queues.module';
import { RefundWorkerModule } from './refunds/refund-worker.module';

/**
 * The worker process: everything that happens outside an API request. It has
 * no controllers and opens no HTTP port. `AppModule` must never import the
 * modules listed here that do background work (see process-separation.spec.ts).
 */
@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    QueuesModule,
    OutboxRelayModule,
    ExpiryModule,
    NotificationsModule,
    RefundWorkerModule,
  ],
})
export class WorkerModule {}

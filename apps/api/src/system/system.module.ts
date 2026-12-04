import { Module } from '@nestjs/common';
import { EmailRetryModule } from '../notifications/email-retry.module';
import { QueuesModule } from '../queues/queues.module';
import { SystemController } from './system.controller';
import { SystemService } from './system.service';

/**
 * The demo tools behind `/system`. Imported by `AppModule` only when
 * `ENABLE_SYSTEM_TOOLS=true`, because it brings the queues, and with them a
 * Redis connection, into the API process. It runs no processor, relay or
 * schedule: it looks at jobs and can put one failed email back in its queue.
 */
@Module({
  imports: [QueuesModule, EmailRetryModule],
  controllers: [SystemController],
  providers: [SystemService],
})
export class SystemModule {}

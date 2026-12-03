import { Module } from '@nestjs/common';
import { QueuesModule } from '../queues/queues.module';
import { OutboxRelayService } from './outbox-relay.service';

/**
 * The delivering half of the outbox, for the worker process. The writing half
 * (`OutboxModule`) is what the API imports; it has no queue and no Redis.
 */
@Module({
  imports: [QueuesModule],
  providers: [OutboxRelayService],
  exports: [OutboxRelayService],
})
export class OutboxRelayModule {}

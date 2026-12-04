import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ENV, type Env } from '../config/config.module';
import { QUEUE } from './queue-names';

/**
 * The Redis connection and the queues. Imported by the worker process. The
 * API writes outbox rows and never talks to Redis, with one exception: the
 * system demo tools (`ENABLE_SYSTEM_TOOLS=true`) import it to show the jobs
 * and to requeue an email. See process-separation.spec.ts.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        connection: {
          url: env.REDIS_URL,
          // Required by BullMQ workers: their blocking commands must wait for
          // Redis to come back instead of failing after a number of retries.
          maxRetriesPerRequest: null,
        },
        defaultJobOptions: {
          // Finished jobs stay a day for inspection; failed jobs stay until
          // someone looks at them or retries them.
          removeOnComplete: { age: 86_400, count: 1_000 },
          removeOnFail: false,
        },
      }),
    }),
    BullModule.registerQueue(...Object.values(QUEUE).map((name) => ({ name }))),
  ],
  exports: [BullModule],
})
export class QueuesModule {}

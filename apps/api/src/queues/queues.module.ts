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
          // Finished jobs stay a day for inspection, failed jobs a week (and
          // at most 10,000 per queue). Not for ever: Redis runs with
          // noeviction, and a full Redis stops every queue. Nothing needs an
          // old failed job: Postgres holds the state of every email, refund
          // and expiry, the sweeps work from it, and the manual email retry
          // adds a new job when the failed one is gone.
          removeOnComplete: { age: 86_400, count: 1_000 },
          removeOnFail: { age: 7 * 86_400, count: 10_000 },
        },
      }),
    }),
    BullModule.registerQueue(...Object.values(QUEUE).map((name) => ({ name }))),
  ],
  exports: [BullModule],
})
export class QueuesModule {}

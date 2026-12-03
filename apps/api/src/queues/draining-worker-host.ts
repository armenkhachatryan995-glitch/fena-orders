import { WorkerHost } from '@nestjs/bullmq';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';

const READY_WAIT_MS = 5_000;

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds).unref());
}

/**
 * Base class for every job processor. On shutdown it closes its BullMQ worker
 * in the first phase (`onModuleDestroy`): the worker takes no new job and the
 * jobs in flight run to the end while the database and Redis connections,
 * which close in the last phase (`onApplicationShutdown`), are still open.
 */
export abstract class DrainingWorkerHost
  extends WorkerHost
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private workerStarted = false;

  onApplicationBootstrap(): void {
    // @nestjs/bullmq creates the worker in `onModuleInit`, so it exists now.
    this.workerStarted = true;
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.workerStarted) return;
    // BullMQ: a worker closed while it is still connecting leaves a timer
    // behind that keeps the process alive, so let it connect first. Bounded:
    // with Redis down there is nothing to wait for.
    await Promise.race([this.worker.waitUntilReady(), sleep(READY_WAIT_MS)]);
    await this.worker.close();
  }
}

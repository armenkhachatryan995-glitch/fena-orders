import { Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { asStack } from './as-stack';
import { PollingLoop } from './polling-loop';

/**
 * Base class for the background loops of the worker (outbox relay, expiry,
 * refund and email sweeps): runs `drain` on a PollingLoop from bootstrap. On
 * shutdown it stops in the first phase (`onModuleDestroy`) and waits for the
 * run in flight, while the database and Redis connections, which close in
 * the last phase, are still open.
 */
export abstract class PollingHost implements OnApplicationBootstrap, OnModuleDestroy {
  protected readonly logger: Logger;
  private readonly loop: PollingLoop;

  constructor(name: string, intervalMs: number, failureMessage: string) {
    this.logger = new Logger(name);
    this.loop = new PollingLoop(
      () => this.drain(),
      intervalMs,
      (error) => this.logger.error(failureMessage, asStack(error)),
    );
  }

  /** One poll. A run that works in batches checks `stopping` between them. */
  protected abstract drain(): Promise<void>;

  /** True once shutdown has begun. */
  protected get stopping(): boolean {
    return this.loop.stopping;
  }

  onApplicationBootstrap(): void {
    this.loop.start();
  }

  /** First shutdown phase: stop polling and let the run in flight finish. */
  async onModuleDestroy(): Promise<void> {
    await this.loop.stop();
  }
}

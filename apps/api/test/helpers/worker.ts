import { Test, type TestingModule, type TestingModuleBuilder } from '@nestjs/testing';
import { WorkerModule } from '../../src/worker.module';

export interface TestWorkerOptions {
  /**
   * True boots the worker as `worker.ts` does: the relay and the sweep poll
   * and the BullMQ workers take jobs. False (the default) only wires the
   * services, so a test can call `tick()`, `expireOrder()` or `sweep()` by
   * hand and nothing happens in the background.
   */
  start?: boolean;
  /** Replaces providers, like the `customize` of `createTestApp`. */
  customize?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}

/** Builds the real `WorkerModule`. Always `close()` it: it holds Redis connections. */
export async function createTestWorker({
  start = false,
  customize = (builder) => builder,
}: TestWorkerOptions = {}): Promise<TestingModule> {
  const worker = await customize(Test.createTestingModule({ imports: [WorkerModule] })).compile();
  if (start) await worker.init();
  return worker;
}

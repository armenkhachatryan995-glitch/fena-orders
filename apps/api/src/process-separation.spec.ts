import 'reflect-metadata';
import { BullModule } from '@nestjs/bullmq';
import { AppModule } from './app.module';
import { QueuesModule } from './queues/queues.module';
import { SystemModule } from './system/system.module';
import { WorkerModule } from './worker.module';

/** `@Processor()` of @nestjs/bullmq marks a class with this metadata key. */
const PROCESSOR_METADATA = 'bullmq:processor_metadata';

type ModuleRef = object;
interface ModuleGraph {
  modules: Set<ModuleRef>;
  providers: Set<unknown>;
}

/**
 * Every module reachable from `root` through `imports`, and every provider
 * those modules declare. Reads the `@Module()` metadata only: nothing is
 * instantiated, so no database or Redis is needed.
 */
function moduleGraph(root: ModuleRef): ModuleGraph {
  const graph: ModuleGraph = { modules: new Set(), providers: new Set() };
  const visit = (entry: ModuleRef | { module: ModuleRef }): void => {
    const dynamic = 'module' in entry ? (entry as Record<string, unknown>) : undefined;
    const moduleClass = dynamic ? (dynamic.module as ModuleRef) : entry;

    const fromDynamic = <T>(key: string): T[] => (dynamic?.[key] as T[] | undefined) ?? [];
    const fromMetadata = <T>(key: string): T[] =>
      (Reflect.getMetadata(key, moduleClass) as T[] | undefined) ?? [];

    for (const provider of [...fromDynamic('providers'), ...fromMetadata('providers')]) {
      graph.providers.add(provider);
    }
    const imports = [...fromDynamic<ModuleRef>('imports'), ...fromMetadata<ModuleRef>('imports')];
    if (graph.modules.has(moduleClass) && !dynamic) return;
    graph.modules.add(moduleClass);
    imports.forEach(visit);
  };
  visit(root);
  return graph;
}

const providerNames = (graph: ModuleGraph): string[] =>
  [...graph.providers].map((provider) =>
    typeof provider === 'function'
      ? provider.name
      : String((provider as { provide: unknown }).provide),
  );
const processors = (graph: ModuleGraph): unknown[] =>
  [...graph.providers].filter(
    (provider) =>
      typeof provider === 'function' && Reflect.hasMetadata(PROCESSOR_METADATA, provider),
  );

/** Background work: these run in the worker process and nowhere else. */
const WORKER_ONLY_PROVIDERS: string[] = [
  'OutboxRelayService',
  'ExpiryService',
  'ExpiryProcessor',
  'ExpirySweep',
  'NotificationsService',
  'EmailProcessor',
  'EmailSweep',
  'RefundProcessingService',
  'RefundProcessor',
  'RefundSweep',
  // The mailer: the API never sends email.
  'Symbol(MAILER)',
];

describe('process separation', () => {
  const api = moduleGraph(AppModule.register({ systemTools: false }));
  const apiWithSystemTools = moduleGraph(AppModule.register({ systemTools: true }));
  const worker = moduleGraph(WorkerModule);

  it('keeps queues and Redis out of the API process', () => {
    expect(api.modules.has(QueuesModule)).toBe(false);
    expect(api.modules.has(BullModule)).toBe(false);
    expect(api.modules.has(SystemModule)).toBe(false);
  });

  it('registers no job processor, relay or sweep in the API process', () => {
    expect(processors(api)).toEqual([]);
    expect(processors(worker)).not.toEqual([]);
    for (const name of WORKER_ONLY_PROVIDERS) {
      expect(providerNames(api)).not.toContain(name);
    }
  });

  it('gives the API the queues only with the system demo tools, and still no background work', () => {
    expect(apiWithSystemTools.modules.has(SystemModule)).toBe(true);
    // To show the jobs and to retry a failed email: the sanctioned exception.
    expect(apiWithSystemTools.modules.has(QueuesModule)).toBe(true);

    expect(processors(apiWithSystemTools)).toEqual([]);
    for (const name of WORKER_ONLY_PROVIDERS) {
      expect(providerNames(apiWithSystemTools)).not.toContain(name);
    }
  });

  it('gives the worker process the queues and all background work', () => {
    expect(worker.modules.has(QueuesModule)).toBe(true);
    expect(worker.modules.has(BullModule)).toBe(true);
    for (const name of WORKER_ONLY_PROVIDERS) {
      expect(providerNames(worker)).toContain(name);
    }
  });

  it('opens no HTTP controller in the worker process', () => {
    const controllers = [...worker.modules].flatMap(
      (moduleClass) => (Reflect.getMetadata('controllers', moduleClass) as unknown[]) ?? [],
    );
    expect(controllers).toEqual([]);
  });
});

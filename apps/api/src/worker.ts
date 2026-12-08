import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  // An application context has no HTTP server: the worker listens on no port.
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // On SIGTERM and SIGINT the shutdown hooks stop the polling loops and close
  // the BullMQ workers, which lets the jobs in flight finish first.
  app.enableShutdownHooks();
  new Logger('Worker').log('worker ready');
}

void bootstrap();

import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  /**
   * The last shutdown phase, on purpose. Everything that uses the database
   * stops in an earlier phase (polling loops and job workers in
   * `onModuleDestroy`, the HTTP server before this hook), so work in flight
   * finishes on an open connection.
   */
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}

import { Module } from '@nestjs/common';
import { CatalogModule } from './catalog/catalog.module';
import { ConfigModule } from './config/config.module';
import { HealthController } from './health/health.controller';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { RefundsModule } from './refunds/refunds.module';

@Module({
  imports: [ConfigModule, PrismaModule, CatalogModule, OrdersModule, PaymentsModule, RefundsModule],
  controllers: [HealthController],
})
export class AppModule {}

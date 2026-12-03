import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { StockModule } from '../catalog/stock.module';
import { OutboxModule } from '../outbox/outbox.module';
import { CreateOrderService } from './create-order.service';
import { OrderDraftService } from './order-draft.service';
import { OrderQueryService } from './order-query.service';
import { OrdersController } from './orders.controller';

@Module({
  imports: [CatalogModule, StockModule, OutboxModule],
  controllers: [OrdersController],
  providers: [OrderDraftService, CreateOrderService, OrderQueryService],
  exports: [OrderQueryService],
})
export class OrdersModule {}

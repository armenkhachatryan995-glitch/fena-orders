import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { OrderDraftService } from './order-draft.service';
import { OrdersController } from './orders.controller';

@Module({
  imports: [CatalogModule],
  controllers: [OrdersController],
  providers: [OrderDraftService],
})
export class OrdersModule {}

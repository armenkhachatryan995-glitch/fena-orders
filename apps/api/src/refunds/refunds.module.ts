import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';

/** The API half of refunds: the endpoint that accepts a request. */
@Module({
  imports: [OrdersModule, OutboxModule],
  controllers: [RefundsController],
  providers: [RefundsService],
})
export class RefundsModule {}

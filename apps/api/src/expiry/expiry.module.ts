import { Module } from '@nestjs/common';
import { StockModule } from '../catalog/stock.module';
import { QueuesModule } from '../queues/queues.module';
import { ExpiryProcessor } from './expiry.processor';
import { ExpiryService } from './expiry.service';
import { ExpirySweep } from './expiry.sweep';

/** Expiry of unpaid orders: the delayed job and the sweep. Worker process only. */
@Module({
  imports: [StockModule, QueuesModule],
  providers: [ExpiryService, ExpiryProcessor, ExpirySweep],
  exports: [ExpiryService],
})
export class ExpiryModule {}

import { Module } from '@nestjs/common';
import { StockModule } from '../catalog/stock.module';
import { QueuesModule } from '../queues/queues.module';
import { RefundProcessingService } from './refund-processing.service';
import { RefundProcessor } from './refund.processor';

/**
 * The worker half of refunds: the job that completes them. Separate from
 * `RefundsModule`, which has the HTTP controller and belongs to the API.
 */
@Module({
  imports: [StockModule, QueuesModule],
  providers: [RefundProcessingService, RefundProcessor],
  exports: [RefundProcessingService],
})
export class RefundWorkerModule {}

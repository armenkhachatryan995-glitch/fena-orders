import { Module } from '@nestjs/common';
import { StockModule } from '../catalog/stock.module';
import { QueuesModule } from '../queues/queues.module';
import { RefundProcessingService } from './refund-processing.service';
import { RefundProcessor } from './refund.processor';
import { RefundSweep } from './refund.sweep';

/**
 * The worker half of refunds: the job that completes them and the sweep
 * that catches the ones whose job was lost. Separate from
 * `RefundsModule`, which has the HTTP controller and belongs to the API.
 */
@Module({
  imports: [StockModule, QueuesModule],
  providers: [RefundProcessingService, RefundProcessor, RefundSweep],
  exports: [RefundProcessingService],
})
export class RefundWorkerModule {}

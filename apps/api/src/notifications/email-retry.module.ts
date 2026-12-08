import { Module } from '@nestjs/common';
import { QueuesModule } from '../queues/queues.module';
import { EmailRetryService } from './email-retry.service';

/**
 * Manual email retry, with the queues and without any processor, so that the
 * API's system tools can import it and still run no background work.
 */
@Module({
  imports: [QueuesModule],
  providers: [EmailRetryService],
  exports: [EmailRetryService],
})
export class EmailRetryModule {}

import { Module } from '@nestjs/common';
import { StockService } from './stock.service';

/** Stock changes without the catalog's HTTP controller, so the worker can import it. */
@Module({
  providers: [StockService],
  exports: [StockService],
})
export class StockModule {}

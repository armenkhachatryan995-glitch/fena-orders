import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { CatalogService } from './catalog.service';
import { CustomerLookupDto } from './dto/customer-lookup.dto';
import { EmailQueryDto } from './dto/email-query.dto';
import { ProductListDto } from './dto/product-list.dto';

@ApiTags('catalog')
@Controller()
@ApiNotFoundResponse({ description: 'CUSTOMER_NOT_FOUND: no customer with this email.' })
@ApiUnprocessableEntityResponse({ description: 'VALIDATION_FAILED: missing or malformed email.' })
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('customers/lookup')
  @ApiOperation({ summary: 'Customer country, currency, VAT rate and coupons' })
  @ApiOkResponse({ type: CustomerLookupDto })
  lookupCustomer(@Query() query: EmailQueryDto): Promise<CustomerLookupDto> {
    return this.catalog.lookupCustomer(query.email);
  }

  @Get('products')
  @ApiOperation({ summary: 'Products with price in the customer currency and stock state' })
  @ApiOkResponse({ type: ProductListDto })
  listProducts(@Query() query: EmailQueryDto): Promise<ProductListDto> {
    return this.catalog.listProducts(query.email);
  }
}

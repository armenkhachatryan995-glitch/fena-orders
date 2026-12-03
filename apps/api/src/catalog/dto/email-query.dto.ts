import { ApiProperty } from '@nestjs/swagger';
import { IsEmail } from 'class-validator';
import { NormalizeEmail } from '../../common/normalize-email';

export class EmailQueryDto {
  @ApiProperty({
    example: 'alice@example.test',
    description: 'Customer email. Letter case and surrounding spaces are ignored.',
  })
  @NormalizeEmail()
  @IsEmail()
  email!: string;
}

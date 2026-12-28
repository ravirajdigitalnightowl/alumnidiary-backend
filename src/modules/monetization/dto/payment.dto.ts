import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import {
  PaymentPurpose,
  PaymentStatus,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class ListPaymentOrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: PaymentPurpose })
  @IsOptional()
  @IsEnum(PaymentPurpose)
  purpose?: PaymentPurpose;

  @ApiPropertyOptional({ enum: PaymentStatus })
  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;
}

export class MockCompletePaymentDto {
  @ApiPropertyOptional({
    enum: ['PAID', 'FAILED'],
    default: 'PAID',
    description: 'Dev-only mock payment outcome (disabled in production)',
  })
  @IsOptional()
  @IsIn(['PAID', 'FAILED'])
  outcome?: 'PAID' | 'FAILED';

  @ApiPropertyOptional({ example: 'Simulated bank decline' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  failureReason?: string;
}

export class RefundPaymentOrderDto {
  @ApiPropertyOptional({
    description: 'Refund amount in minor units (paise/cents). Omit for full remaining refund.',
    example: 49900,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amountMinor?: number;

  @ApiProperty({ example: 'Event cancelled by organizer.' })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

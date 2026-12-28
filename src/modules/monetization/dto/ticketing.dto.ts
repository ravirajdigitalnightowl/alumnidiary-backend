import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { TicketStatus } from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreateTicketTierDto {
  @ApiProperty({ example: 'Early Bird Alumni Pass' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Includes keynote, lunch, and networking dinner.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiProperty({
    example: 49900,
    description: 'Price in minor units (paise for INR; 49900 = Rs 499. Use 0 for free tier).',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  priceMinor!: number;

  @ApiPropertyOptional({ example: 'INR', default: 'INR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiPropertyOptional({ example: 100, description: 'Omit for unlimited (bounded by event capacity)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  quantity?: number;

  @ApiPropertyOptional({ example: 4, default: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  maxPerUser?: number;

  @ApiPropertyOptional({ example: '2026-12-25T00:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  salesStartAt?: string;

  @ApiPropertyOptional({ example: '2027-02-14T23:59:59.000Z' })
  @IsOptional()
  @IsDateString()
  salesEndAt?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;
}

export class UpdateTicketTierDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  priceMinor?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  quantity?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  maxPerUser?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  salesStartAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  salesEndAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;
}

export class PurchaseTicketsDto {
  @ApiProperty({ description: 'EventTicketTier UUID' })
  @IsUUID()
  tierId!: string;

  @ApiPropertyOptional({ example: 1, default: 1, minimum: 1, maximum: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  quantity?: number;
}

export class CheckInTicketDto {
  @ApiPropertyOptional({ description: 'Signed QR payload scanned from attendee pass' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  qrToken?: string;

  @ApiPropertyOptional({ description: 'Manual fallback ticket code (e.g. AD-9F4K2M8P)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  ticketCode?: string;
}

export class ListMyTicketsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: TicketStatus })
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;
}

export class ListEventTicketsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: TicketStatus })
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;
}

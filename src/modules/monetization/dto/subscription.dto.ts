import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  BillingInterval,
  PlanAudience,
  SubscriptionStatus,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

const parseOptionalBoolean = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  if (raw === 'true' || raw === true) return true;
  if (raw === 'false' || raw === false) return false;
  return undefined;
};

export class CreateSubscriptionPlanDto {
  @ApiProperty({ example: 'ALUMNI_PRO_MONTHLY' })
  @IsString()
  @Matches(/^[A-Z0-9_]{3,50}$/, {
    message: 'Plan code must be uppercase letters, digits, or underscores (3-50 chars).',
  })
  code!: string;

  @ApiProperty({ example: 'Alumni Pro Monthly' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Priority networking badge, profile insights, and event perks.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiProperty({ enum: PlanAudience, example: PlanAudience.INDIVIDUAL })
  @IsEnum(PlanAudience)
  audience!: PlanAudience;

  @ApiPropertyOptional({ enum: BillingInterval, default: BillingInterval.MONTHLY })
  @IsOptional()
  @IsEnum(BillingInterval)
  billingInterval?: BillingInterval;

  @ApiProperty({
    example: 29900,
    description: 'Price in minor units (paise for INR; 0 for free tier).',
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

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(90)
  trialDays?: number;

  @ApiPropertyOptional({
    example: { verifiedBadge: true, maxActiveJobs: 10, analyticsExport: true },
  })
  @IsOptional()
  @IsObject()
  features?: Record<string, unknown>;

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

export class UpdateSubscriptionPlanDto {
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
  @Min(0)
  @Max(90)
  trialDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  features?: Record<string, unknown>;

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

export class ListPlansQueryDto {
  @ApiPropertyOptional({ enum: PlanAudience })
  @IsOptional()
  @IsEnum(PlanAudience)
  audience?: PlanAudience;

  @ApiPropertyOptional({ description: 'Admin-only: include inactive plans' })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  includeInactive?: boolean;
}

export class CheckoutSubscriptionDto {
  @ApiProperty({ description: 'SubscriptionPlan UUID' })
  @IsUUID()
  planId!: string;

  @ApiPropertyOptional({ description: 'Required for ORGANIZATION audience plans' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ description: 'Required for COLLEGE audience plans' })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ description: 'Required for RECRUITER audience plans' })
  @IsOptional()
  @IsUUID()
  companyId?: string;
}

export class CancelSubscriptionDto {
  @ApiPropertyOptional({
    default: true,
    description: 'true = keep active until period end; false = cancel immediately',
  })
  @IsOptional()
  @IsBoolean()
  cancelAtPeriodEnd?: boolean;
}

export class ListMySubscriptionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: SubscriptionStatus })
  @IsOptional()
  @IsEnum(SubscriptionStatus)
  status?: SubscriptionStatus;
}

export class EntitlementsQueryDto {
  @ApiPropertyOptional({ description: 'Check organization-level entitlements' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ description: 'Check college-level entitlements' })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ description: 'Check company/recruiter-level entitlements' })
  @IsOptional()
  @IsUUID()
  companyId?: string;
}

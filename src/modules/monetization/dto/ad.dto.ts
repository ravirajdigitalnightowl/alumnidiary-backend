import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  AdCampaignStatus,
  AdPlacement,
  VisibilityScope,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreateAdCampaignDto {
  @ApiPropertyOptional({ description: 'Optional verified Company UUID running this ad' })
  @IsOptional()
  @IsUUID()
  companyId?: string;

  @ApiProperty({ example: 'Alumni Tech Summit 2027 Sponsorship' })
  @IsString()
  @MinLength(3)
  @MaxLength(150)
  title!: string;

  @ApiProperty({ example: 'Hire top B.Tech alumni engineers directly.' })
  @IsString()
  @MinLength(5)
  @MaxLength(160)
  headline!: string;

  @ApiPropertyOptional({ example: 'Post unlimited campus drives across verified colleges.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ description: 'Cloudinary image URL (use POST_MEDIA upload category)' })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  mediaUrl?: string;

  @ApiProperty({ example: 'https://acme.example.com/campus-hiring' })
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  targetUrl!: string;

  @ApiPropertyOptional({ example: 'Explore Roles', default: 'Learn More' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  ctaText?: string;

  @ApiPropertyOptional({ enum: AdPlacement, default: AdPlacement.FEED_SPONSORED })
  @IsOptional()
  @IsEnum(AdPlacement)
  placement?: AdPlacement;

  @ApiPropertyOptional({
    enum: [
      VisibilityScope.GLOBAL,
      VisibilityScope.ORGANIZATION,
      VisibilityScope.SELECTED_COLLEGES,
    ],
    default: VisibilityScope.GLOBAL,
  })
  @IsOptional()
  @IsIn([
    VisibilityScope.GLOBAL,
    VisibilityScope.ORGANIZATION,
    VisibilityScope.SELECTED_COLLEGES,
  ])
  visibilityScope?: VisibilityScope;

  @ApiPropertyOptional({ description: 'Required when visibilityScope is ORGANIZATION' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Required when visibilityScope is SELECTED_COLLEGES',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  targetCollegeIds?: string[];

  @ApiProperty({
    example: 500000,
    description: 'Total campaign budget in minor units (paise for INR; 500000 = Rs 5,000).',
  })
  @Type(() => Number)
  @IsInt()
  @Min(10_000)
  @Max(100_000_000)
  budgetMinor!: number;

  @ApiPropertyOptional({ example: 'INR', default: 'INR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiProperty({ example: '2026-12-25T00:00:00.000Z' })
  @IsDateString()
  startDate!: string;

  @ApiProperty({ example: '2027-01-25T23:59:59.000Z' })
  @IsDateString()
  endDate!: string;
}

export class UpdateAdCampaignDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(150)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(160)
  headline?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  mediaUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  targetUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  ctaText?: string;

  @ApiPropertyOptional({ enum: AdPlacement })
  @IsOptional()
  @IsEnum(AdPlacement)
  placement?: AdPlacement;

  @ApiPropertyOptional({
    enum: [
      VisibilityScope.GLOBAL,
      VisibilityScope.ORGANIZATION,
      VisibilityScope.SELECTED_COLLEGES,
    ],
  })
  @IsOptional()
  @IsIn([
    VisibilityScope.GLOBAL,
    VisibilityScope.ORGANIZATION,
    VisibilityScope.SELECTED_COLLEGES,
  ])
  visibilityScope?: VisibilityScope;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  targetCollegeIds?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10_000)
  @Max(100_000_000)
  budgetMinor?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDate?: string;
}

export class ToggleAdStatusDto {
  @ApiProperty({ enum: [AdCampaignStatus.ACTIVE, AdCampaignStatus.PAUSED] })
  @IsIn([AdCampaignStatus.ACTIVE, AdCampaignStatus.PAUSED])
  status!: AdCampaignStatus;
}

export class ReviewAdCampaignDto {
  @ApiProperty({
    enum: [AdCampaignStatus.ACTIVE, AdCampaignStatus.REJECTED],
    example: AdCampaignStatus.ACTIVE,
  })
  @IsIn([AdCampaignStatus.ACTIVE, AdCampaignStatus.REJECTED])
  status!: AdCampaignStatus;

  @ApiPropertyOptional({ example: 'Destination URL violates advertising policy.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  rejectionReason?: string;
}

export class ListMyAdsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: AdCampaignStatus })
  @IsOptional()
  @IsEnum(AdCampaignStatus)
  status?: AdCampaignStatus;

  @ApiPropertyOptional({ enum: AdPlacement })
  @IsOptional()
  @IsEnum(AdPlacement)
  placement?: AdPlacement;
}

export class AdReviewQueueQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: [AdCampaignStatus.PENDING_REVIEW, AdCampaignStatus.ACTIVE, AdCampaignStatus.REJECTED],
    default: AdCampaignStatus.PENDING_REVIEW,
  })
  @IsOptional()
  @IsIn([AdCampaignStatus.PENDING_REVIEW, AdCampaignStatus.ACTIVE, AdCampaignStatus.REJECTED])
  status?: AdCampaignStatus;
}

export class ServeAdsQueryDto {
  @ApiPropertyOptional({ enum: AdPlacement, default: AdPlacement.FEED_SPONSORED })
  @IsOptional()
  @IsEnum(AdPlacement)
  placement?: AdPlacement;

  @ApiPropertyOptional({ description: 'Optional college context filter' })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ example: 3, default: 2, minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  limit?: number;
}

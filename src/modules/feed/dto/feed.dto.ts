import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  ModerationStatus,
  PostType,
  VisibilityScope,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export enum FeedTab {
  ALL = 'ALL',
  MY_NETWORK = 'MY_NETWORK',
  MY_COLLEGE = 'MY_COLLEGE',
  FOLLOWING = 'FOLLOWING',
  TRENDING = 'TRENDING',
}

export enum PostReactionType {
  LIKE = 'LIKE',
  LOVE = 'LOVE',
  HAHA = 'HAHA',
  WOW = 'WOW',
  SAD = 'SAD',
  ANGRY = 'ANGRY',
  // Legacy reaction types retained for backward compatibility
  CELEBRATE = 'CELEBRATE',
  SUPPORT = 'SUPPORT',
  INSIGHTFUL = 'INSIGHTFUL',
}

export enum PostReportReason {
  SPAM = 'SPAM',
  HARASSMENT = 'HARASSMENT',
  MISINFORMATION = 'MISINFORMATION',
  INAPPROPRIATE = 'INAPPROPRIATE',
  OTHER = 'OTHER',
}

export class PostTargetInputDto {
  @ApiProperty({ description: 'Target College UUID' })
  @IsUUID()
  collegeId!: string;

  @ApiPropertyOptional({ description: 'Optional Department UUID within that college' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Optional Batch UUID within that college' })
  @IsOptional()
  @IsUUID()
  batchId?: string;
}

export class CreatePostDto {
  @ApiProperty({ example: 'Excited to share that our 2022 batch reunion is confirmed!' })
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  content!: string;

  @ApiPropertyOptional({ enum: PostType, default: PostType.TEXT })
  @IsOptional()
  @IsEnum(PostType)
  postType?: PostType;

  @ApiPropertyOptional({ type: [String], description: 'Media URLs (max 10)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUrl({}, { each: true })
  mediaUrls?: string[];

  @ApiPropertyOptional({ enum: VisibilityScope, default: VisibilityScope.GLOBAL })
  @IsOptional()
  @IsEnum(VisibilityScope)
  visibilityScope?: VisibilityScope;

  @ApiPropertyOptional({
    description: 'Required when visibilityScope is ORGANIZATION',
  })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({
    type: [PostTargetInputDto],
    description: 'Required when visibilityScope is SELECTED_COLLEGES',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PostTargetInputDto)
  targets?: PostTargetInputDto[];

  @ApiPropertyOptional({ description: 'Super Admin only sponsored content flag' })
  @IsOptional()
  @IsBoolean()
  isSponsored?: boolean;

  @ApiPropertyOptional({ description: 'Optional scheduled publish ISO timestamp' })
  @IsOptional()
  @IsDateString()
  publishedAt?: string;
}

export class UpdatePostDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  content?: string;

  @ApiPropertyOptional({ enum: PostType })
  @IsOptional()
  @IsEnum(PostType)
  postType?: PostType;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUrl({}, { each: true })
  mediaUrls?: string[];

  @ApiPropertyOptional({ enum: VisibilityScope })
  @IsOptional()
  @IsEnum(VisibilityScope)
  visibilityScope?: VisibilityScope;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ type: [PostTargetInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PostTargetInputDto)
  targets?: PostTargetInputDto[];

  @ApiPropertyOptional({ description: 'Super Admin only sponsored flag' })
  @IsOptional()
  @IsBoolean()
  isSponsored?: boolean;
}

export class FeedQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: FeedTab, default: FeedTab.ALL })
  @IsOptional()
  @IsEnum(FeedTab)
  tab?: FeedTab;

  @ApiPropertyOptional({ enum: PostType })
  @IsOptional()
  @IsEnum(PostType)
  postType?: PostType;

  @ApiPropertyOptional({
    description: 'Filter MY_COLLEGE feed to a specific college the viewer belongs to/manages',
  })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ description: 'Filter posts authored by a specific user UUID' })
  @IsOptional()
  @IsUUID()
  authorId?: string;
}

export class CreateCommentDto {
  @ApiProperty({ example: 'Congratulations! Looking forward to joining.' })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;

  @ApiPropertyOptional({ description: 'Parent comment UUID for nested replies' })
  @IsOptional()
  @IsUUID()
  parentId?: string;
}

export class ReactPostDto {
  @ApiPropertyOptional({ enum: PostReactionType, default: PostReactionType.LIKE })
  @IsOptional()
  @IsEnum(PostReactionType)
  type?: PostReactionType;
}

export class ReportPostDto {
  @ApiProperty({ enum: PostReportReason })
  @IsEnum(PostReportReason)
  reason!: PostReportReason;

  @ApiPropertyOptional({ example: 'Contains promotional spam links.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  details?: string;
}

export class ModeratePostDto {
  @ApiProperty({ enum: ModerationStatus, example: ModerationStatus.REMOVED })
  @IsEnum(ModerationStatus)
  status!: ModerationStatus;

  @ApiPropertyOptional({ example: 'Violates community guidelines.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class ListReactionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: PostReactionType, description: 'Filter by reaction type' })
  @IsOptional()
  @IsEnum(PostReactionType)
  type?: PostReactionType;
}

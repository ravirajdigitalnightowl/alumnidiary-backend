import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  ArticleCategory,
  ArticleStatus,
  VisibilityScope,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

const parseOptionalBoolean = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  if (raw === 'true' || raw === true) return true;
  if (raw === 'false' || raw === false) return false;
  return undefined;
};

export class CreateArticleDto {
  @ApiProperty({ example: 'How Our 2022 Alumni Built a FinTech Startup from Noida' })
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ example: 'Key lessons from MVP launch to first 10k users.' })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  excerpt?: string;

  @ApiProperty({ example: 'Full article body in markdown or sanitized HTML...' })
  @IsString()
  @MinLength(30)
  @MaxLength(50000)
  content!: string;

  @ApiPropertyOptional({ description: 'Cloudinary cover image URL' })
  @IsOptional()
  @IsUrl()
  coverImageUrl?: string;

  @ApiPropertyOptional({ enum: ArticleCategory, default: ArticleCategory.GENERAL })
  @IsOptional()
  @IsEnum(ArticleCategory)
  category?: ArticleCategory;

  @ApiPropertyOptional({ type: [String], example: ['startup', 'fintech', 'alumni'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  tags?: string[];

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

  @ApiPropertyOptional({
    enum: [ArticleStatus.DRAFT, ArticleStatus.PENDING_REVIEW, ArticleStatus.PUBLISHED],
    default: ArticleStatus.DRAFT,
    description: 'PUBLISHED allowed only for authorized admins within their scope',
  })
  @IsOptional()
  @IsIn([ArticleStatus.DRAFT, ArticleStatus.PENDING_REVIEW, ArticleStatus.PUBLISHED])
  status?: ArticleStatus;

  @ApiPropertyOptional({ description: 'Super Admin only featured spotlight flag' })
  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;

  @ApiPropertyOptional({ example: 'Alumni FinTech Startup Story | AlumniDiary' })
  @IsOptional()
  @IsString()
  @MaxLength(70)
  seoTitle?: string;

  @ApiPropertyOptional({ example: 'Read how two B.Tech alumni scaled a FinTech SaaS from Noida.' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  seoDescription?: string;
}

export class UpdateArticleDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(400)
  excerpt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(30)
  @MaxLength(50000)
  content?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  coverImageUrl?: string;

  @ApiPropertyOptional({ enum: ArticleCategory })
  @IsOptional()
  @IsEnum(ArticleCategory)
  category?: ArticleCategory;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  tags?: string[];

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

  @ApiPropertyOptional({ description: 'Super Admin only featured flag' })
  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(70)
  seoTitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  seoDescription?: string;
}

export class ListArticlesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ArticleCategory })
  @IsOptional()
  @IsEnum(ArticleCategory)
  category?: ArticleCategory;

  @ApiPropertyOptional({ example: 'startup' })
  @IsOptional()
  @IsString()
  tag?: string;

  @ApiPropertyOptional({ description: 'Filter featured spotlight articles' })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  featured?: boolean;

  @ApiPropertyOptional({ description: 'Filter by college UUID' })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ description: 'Filter by organization UUID' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ description: 'Filter by author UUID' })
  @IsOptional()
  @IsUUID()
  authorId?: string;
}

export class ListMyArticlesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ArticleStatus })
  @IsOptional()
  @IsEnum(ArticleStatus)
  status?: ArticleStatus;
}

export class ReviewQueueQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: [ArticleStatus.PENDING_REVIEW, ArticleStatus.REJECTED, ArticleStatus.PUBLISHED],
    default: ArticleStatus.PENDING_REVIEW,
  })
  @IsOptional()
  @IsIn([ArticleStatus.PENDING_REVIEW, ArticleStatus.REJECTED, ArticleStatus.PUBLISHED])
  status?: ArticleStatus;

  @ApiPropertyOptional({ enum: ArticleCategory })
  @IsOptional()
  @IsEnum(ArticleCategory)
  category?: ArticleCategory;
}

export class ReviewArticleDto {
  @ApiProperty({
    enum: [ArticleStatus.PUBLISHED, ArticleStatus.REJECTED],
    example: ArticleStatus.PUBLISHED,
  })
  @IsIn([ArticleStatus.PUBLISHED, ArticleStatus.REJECTED])
  status!: ArticleStatus;

  @ApiPropertyOptional({ example: 'Needs verified source links before publishing.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  rejectionReason?: string;

  @ApiPropertyOptional({ description: 'Super Admin only featured flag on publish' })
  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;
}

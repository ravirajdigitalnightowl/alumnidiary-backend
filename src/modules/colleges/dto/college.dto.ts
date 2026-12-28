import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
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
import { VerificationStatus } from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export enum AssignableCollegeRole {
  COLLEGE_ADMIN = 'COLLEGE_ADMIN',
  MODERATOR = 'MODERATOR',
}

export class CreateCollegeDto {
  @ApiProperty({ example: 'Noida Institute of Engineering' })
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  name!: string;

  @ApiPropertyOptional({ description: 'Optional parent University / Organization UUID' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ example: 'Engineering' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  institutionType?: string;

  @ApiPropertyOptional({ example: 2001 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1800)
  @Max(2100)
  establishmentYear?: number;

  @ApiPropertyOptional({ example: 'https://nie.edu.in' })
  @IsOptional()
  @IsUrl()
  website?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  logoUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  coverImageUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  description?: string;

  @ApiPropertyOptional({ example: 'Sector 62' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @ApiPropertyOptional({ example: 'Noida' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ example: 'Uttar Pradesh' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string;

  @ApiPropertyOptional({ example: 'India', default: 'India' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;
}

export class UpdateCollegeDto extends PartialType(CreateCollegeDto) {}

export class ListCollegesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Filter by parent Organization UUID' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ example: 'Noida' })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ example: 'Uttar Pradesh' })
  @IsOptional()
  @IsString()
  state?: string;
}

export class VerifyCollegeDto {
  @ApiProperty({ enum: VerificationStatus, example: VerificationStatus.APPROVED })
  @IsEnum(VerificationStatus)
  status!: VerificationStatus;

  @ApiPropertyOptional({ description: 'Primary COLLEGE_ADMIN user UUID to assign on approval' })
  @IsOptional()
  @IsUUID()
  primaryAdminUserId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class AssignCollegeAdminDto {
  @ApiProperty({ description: 'User UUID' })
  @IsUUID()
  userId!: string;

  @ApiProperty({ enum: AssignableCollegeRole, default: AssignableCollegeRole.COLLEGE_ADMIN })
  @IsEnum(AssignableCollegeRole)
  role!: AssignableCollegeRole;
}

export class UpdateCollegeSettingsDto {
  @ApiPropertyOptional({
    description: 'Allow MODERATOR to verify student/alumni education claims',
  })
  @IsOptional()
  @IsBoolean()
  canModeratorVerifyEducation?: boolean;

  @ApiPropertyOptional({
    description: 'Allow MODERATOR to publish college events',
  })
  @IsOptional()
  @IsBoolean()
  canModeratorPublishEvents?: boolean;

  @ApiPropertyOptional({
    description: 'Allow MODERATOR to publish official college announcements',
  })
  @IsOptional()
  @IsBoolean()
  canModeratorPublishOfficial?: boolean;

  @ApiPropertyOptional({
    description: 'Require pre-moderation approval for student/alumni posts',
  })
  @IsOptional()
  @IsBoolean()
  requirePreModerationPosts?: boolean;

  @ApiPropertyOptional({
    description: 'Allow external recruiter job submissions targeting this college',
  })
  @IsOptional()
  @IsBoolean()
  allowExternalJobs?: boolean;

  @ApiPropertyOptional({
    description: 'Allow external advertiser campaigns targeting this college',
  })
  @IsOptional()
  @IsBoolean()
  allowExternalAds?: boolean;
}

export class CreateDepartmentDto {
  @ApiProperty({ example: 'Computer Science and Engineering' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'CSE' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  code?: string;
}

export class CreateCourseDto {
  @ApiProperty({ example: 'B.Tech Computer Science' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ description: 'Optional Department UUID belonging to this college' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  durationYrs?: number;
}

export class CreateBatchDto {
  @ApiProperty({ example: 2022 })
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2100)
  graduationYear!: number;

  @ApiPropertyOptional({ example: 'Class of 2022' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  label?: string;
}

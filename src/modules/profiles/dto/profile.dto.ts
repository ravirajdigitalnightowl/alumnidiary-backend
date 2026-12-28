import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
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
  ProfileVisibility,
  VerificationStatus,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Full Stack Developer | MERN & NestJS' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  headline?: string;

  @ApiPropertyOptional({ example: 'Building scalable web and mobile ecosystems.' })
  @IsOptional()
  @IsString()
  @MaxLength(2500)
  biography?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  profileImageUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  coverImageUrl?: string;

  @ApiPropertyOptional({ example: 'Noida, Uttar Pradesh' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  currentLocation?: string;

  @ApiPropertyOptional({ example: 'Acme Tech' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  currentCompany?: string;

  @ApiPropertyOptional({ example: 'Senior Software Engineer' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  currentDesignation?: string;

  @ApiPropertyOptional({ example: 'https://portfolio.example.com' })
  @IsOptional()
  @IsUrl()
  websiteUrl?: string;

  @ApiPropertyOptional({ example: 'https://linkedin.com/in/example' })
  @IsOptional()
  @IsUrl()
  linkedinUrl?: string;

  @ApiPropertyOptional({ enum: ProfileVisibility, default: ProfileVisibility.PUBLIC })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  profileVisibility?: ProfileVisibility;
}

export class UpdatePrivacySettingsDto {
  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  emailVisibility?: ProfileVisibility;

  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  mobileVisibility?: ProfileVisibility;

  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  employmentVisibility?: ProfileVisibility;

  @ApiPropertyOptional({
    description: 'Allow verified college admins to view private contact/employment fields',
  })
  @IsOptional()
  @IsBoolean()
  allowCollegeDataAccess?: boolean;

  @ApiPropertyOptional({ description: 'Allow recruiters to discover profile' })
  @IsOptional()
  @IsBoolean()
  allowRecruiterSearch?: boolean;
}

export class CreateEducationDto {
  @ApiPropertyOptional({
    description: 'College UUID (auto-filled with default college in SINGLE_COLLEGE mode)',
  })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ description: 'Department UUID belonging to this college' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Course UUID belonging to this college' })
  @IsOptional()
  @IsUUID()
  courseId?: string;

  @ApiPropertyOptional({ description: 'Batch UUID belonging to this college' })
  @IsOptional()
  @IsUUID()
  batchId?: string;

  @ApiPropertyOptional({ example: '2018CSE042' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  enrollmentNumber?: string;

  @ApiPropertyOptional({ example: 2018 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2100)
  startYear?: number;

  @ApiPropertyOptional({ example: 2022 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2100)
  endYear?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isCurrentStudent?: boolean;
}

export class UpdateEducationDto extends PartialType(CreateEducationDto) {}

export class ListPendingEducationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Optional college UUID filter' })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({
    enum: VerificationStatus,
    default: VerificationStatus.PENDING,
  })
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;
}

export class VerifyEducationDto {
  @ApiProperty({
    enum: [
      VerificationStatus.APPROVED,
      VerificationStatus.REJECTED,
      VerificationStatus.CLARIFICATION_REQUIRED,
    ],
    example: VerificationStatus.APPROVED,
  })
  @IsIn([
    VerificationStatus.APPROVED,
    VerificationStatus.REJECTED,
    VerificationStatus.CLARIFICATION_REQUIRED,
  ])
  status!: VerificationStatus;

  @ApiPropertyOptional({ example: 'Verified against 2022 batch register.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class CreateExperienceDto {
  @ApiProperty({ example: 'Infosys' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  companyName!: string;

  @ApiProperty({ example: 'Software Engineer' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  designation!: string;

  @ApiPropertyOptional({ example: 'Bengaluru, India' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @ApiProperty({ example: '2022-07-01' })
  @IsDateString()
  startDate!: string;

  @ApiPropertyOptional({ example: '2024-06-30' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isCurrent?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

export class UpdateExperienceDto extends PartialType(CreateExperienceDto) {}

export class CreateSkillDto {
  @ApiProperty({ example: 'TypeScript' })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  skillName!: string;
}

export class CreateJourneyEntryDto {
  @ApiProperty({ example: 'Graduated with B.Tech in CSE' })
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  title!: string;

  @ApiPropertyOptional({ example: 'Completed final year project on distributed systems.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ example: 'EDUCATION', description: 'e.g. EDUCATION, JOB, PROMOTION, STARTUP, AWARD' })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  category!: string;

  @ApiPropertyOptional({ example: 'Delhi Technical Institute' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  organizationName?: string;

  @ApiPropertyOptional({ example: 'Noida, India' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @ApiProperty({ example: '2022-05-15' })
  @IsDateString()
  startDate!: string;

  @ApiPropertyOptional({ example: '2022-05-30' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  mediaUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  externalLink?: string;

  @ApiPropertyOptional({ enum: ProfileVisibility, default: ProfileVisibility.PUBLIC })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  visibility?: ProfileVisibility;
}

export class UpdateJourneyEntryDto extends PartialType(CreateJourneyEntryDto) {}

export class ReorderJourneyEntriesDto {
  @ApiProperty({
    type: [String],
    description: 'Complete list of journey entry UUIDs in the desired display order',
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  orderedIds!: string[];
}
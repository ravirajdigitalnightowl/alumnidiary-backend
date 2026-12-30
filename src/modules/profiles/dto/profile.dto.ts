import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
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
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  CompanySize,
  OrganizationType,
  ProfileVisibility,
  VerificationStatus,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

const emptyToUndefined = ({ value }: { value: unknown }) => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value === null ? undefined : value;
};

const emptyToNull = ({ value }: { value: unknown }) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  return value;
};

const emptyNumberToUndefined = ({ value }: { value: unknown }) => {
  if (value === '' || value === null || value === undefined) return undefined;
  const num = Number(value);
  return Number.isNaN(num) ? value : num;
};

const emptyNumberToNull = ({ value }: { value: unknown }) => {
  if (value === undefined) return undefined;
  if (value === '' || value === null) return null;
  const num = Number(value);
  return Number.isNaN(num) ? value : num;
};

export class RoleDetailsInputDto {
  // Campus Staff (PROFESSIONAL)
  @ApiPropertyOptional({ enum: ['CAMPUS_STAFF', 'EXTERNAL'] })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsIn(['CAMPUS_STAFF', 'EXTERNAL'])
  affiliation?: 'CAMPUS_STAFF' | 'EXTERNAL';

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUUID()
  collegeId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUUID()
  departmentId?: string | null;

  @ApiPropertyOptional({ example: 'FAC-CSE-014', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(80)
  employeeId?: string | null;

  @ApiPropertyOptional({ example: 2019, nullable: true })
  @Transform(emptyNumberToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2035)
  joiningYear?: number | null;

  // Recruiter (syncs live with `companies` table)
  @ApiPropertyOptional({ example: 'Acme Technologies Pvt. Ltd.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  companyName?: string;

  @ApiPropertyOptional({ example: 'https://acme.example.com', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  companyWebsite?: string | null;

  @ApiPropertyOptional({ example: 'Information Technology', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(120)
  industry?: string | null;

  @ApiPropertyOptional({ enum: CompanySize, nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsEnum(CompanySize)
  companySize?: CompanySize | null;

  @ApiPropertyOptional({ example: 'Bengaluru, India', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(150)
  headquarters?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(3000)
  companyDescription?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(500)
  companyLogoUrl?: string | null;

  // Advertiser
  @ApiPropertyOptional({ example: 'BrightSkills Academy', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(150)
  businessName?: string | null;

  @ApiPropertyOptional({ example: 'EdTech / Training', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(120)
  businessCategory?: string | null;

  @ApiPropertyOptional({ example: 'https://brightskills.example.com', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  businessWebsite?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(600)
  campaignPurpose?: string | null;

  // College Admin (syncs live with `colleges` table)
  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  collegeName?: string;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(100)
  institutionType?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyNumberToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1800)
  @Max(2100)
  establishmentYear?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(300)
  collegeAddress?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(100)
  collegeCity?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(100)
  collegeState?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  collegeWebsite?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(3000)
  collegeDescription?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(500)
  collegeLogoUrl?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(500)
  collegeCoverUrl?: string | null;

  // Organization Admin (syncs live with `organizations` table)
  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  orgName?: string;

  @ApiPropertyOptional({ enum: OrganizationType })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsEnum(OrganizationType)
  orgType?: OrganizationType;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  orgWebsite?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(2000)
  orgDescription?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(500)
  orgLogoUrl?: string | null;

  // Always-private verification proof doc
  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(500)
  documentUrl?: string | null;
}

export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Ravi Raj' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  fullName?: string;

  @ApiPropertyOptional({ example: '+919876543210', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @Matches(/^\+?[1-9]\d{7,14}$/, { message: 'Invalid mobile number format' })
  mobileNumber?: string | null;

  @ApiPropertyOptional({ example: 'Full Stack Developer | MERN & NestJS', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(160)
  headline?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(2500)
  biography?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  profileImageUrl?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  coverImageUrl?: string | null;

  @ApiPropertyOptional({ example: 'Noida, Uttar Pradesh', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(120)
  currentLocation?: string | null;

  @ApiPropertyOptional({ example: 'Acme Tech', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(150)
  currentCompany?: string | null;

  @ApiPropertyOptional({ example: 'Senior Software Engineer', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(150)
  currentDesignation?: string | null;

  @ApiPropertyOptional({ example: 'https://portfolio.example.com', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  websiteUrl?: string | null;

  @ApiPropertyOptional({ example: 'https://linkedin.com/in/example', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  linkedinUrl?: string | null;

  @ApiPropertyOptional({ enum: ProfileVisibility, default: ProfileVisibility.PUBLIC })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  profileVisibility?: ProfileVisibility;

  @ApiPropertyOptional({ type: RoleDetailsInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoleDetailsInputDto)
  roleDetails?: RoleDetailsInputDto;
}

export class UpdatePrivacySettingsDto {
  // Tier 3: Default Private -> Opt-in
  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  emailVisibility?: ProfileVisibility;

  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  mobileVisibility?: ProfileVisibility;

  @ApiPropertyOptional({
    description: 'Allow verified college admins to view private contact/employment fields',
  })
  @IsOptional()
  @IsBoolean()
  allowCollegeDataAccess?: boolean;

  // Tier 4: Default Public / Members-Only -> Opt-out
  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  employmentVisibility?: ProfileVisibility;

  @ApiPropertyOptional({ description: 'Allow recruiters to discover profile' })
  @IsOptional()
  @IsBoolean()
  allowRecruiterSearch?: boolean;

  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  biographyVisibility?: ProfileVisibility;

  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  locationVisibility?: ProfileVisibility;

  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  skillsVisibility?: ProfileVisibility;

  @ApiPropertyOptional({ enum: ProfileVisibility })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  linksVisibility?: ProfileVisibility;
}

export class CreateEducationDto {
  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUUID()
  departmentId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUUID()
  courseId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUUID()
  batchId?: string | null;

  @ApiPropertyOptional({ example: '2018CSE042', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(80)
  enrollmentNumber?: string | null;

  @ApiPropertyOptional({ example: 2018 })
  @Transform(emptyNumberToUndefined)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2100)
  startYear?: number;

  @ApiPropertyOptional({ example: 2022 })
  @Transform(emptyNumberToUndefined)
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

  @ApiPropertyOptional({ nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(500)
  documentUrl?: string | null;
}

export class UpdateEducationDto extends PartialType(CreateEducationDto) {}

export class ListPendingEducationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ enum: VerificationStatus, default: VerificationStatus.PENDING })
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
  })
  @IsIn([
    VerificationStatus.APPROVED,
    VerificationStatus.REJECTED,
    VerificationStatus.CLARIFICATION_REQUIRED,
  ])
  status!: VerificationStatus;

  @ApiPropertyOptional()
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
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @ApiProperty({ example: '2022-07-01' })
  @IsDateString()
  startDate!: string;

  @ApiPropertyOptional({ example: '2024-06-30' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isCurrent?: boolean;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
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

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ example: 'EDUCATION' })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  category!: string;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  organizationName?: string;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @ApiProperty({ example: '2022-05-15' })
  @IsDateString()
  startDate!: string;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  mediaUrl?: string;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  externalLink?: string;

  @ApiPropertyOptional({ enum: ProfileVisibility, default: ProfileVisibility.PUBLIC })
  @IsOptional()
  @IsEnum(ProfileVisibility)
  visibility?: ProfileVisibility;
}

export class UpdateJourneyEntryDto extends PartialType(CreateJourneyEntryDto) {}

export class ReorderJourneyEntriesDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  orderedIds!: string[];
}

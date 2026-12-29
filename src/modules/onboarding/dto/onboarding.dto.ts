import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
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
} from 'class-validator';
import {
  AccountStatus,
  CompanySize,
  OrganizationType,
  RoleType,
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

const emptyNumberToUndefined = ({ value }: { value: unknown }) => {
  if (value === '' || value === null || value === undefined) return undefined;
  const num = Number(value);
  return Number.isNaN(num) ? value : num;
};

export const ALLOWED_VERIFICATION_FIELD_KEYS = [
  // Shared
  'mobileNumber',
  'documentUrl',
  // Student & Alumni
  'collegeId',
  'departmentId',
  'courseId',
  'batchId',
  'enrollmentNumber',
  'startYear',
  'endYear',
  'isCurrentStudent',
  // Professional Affiliation (CAMPUS_STAFF vs EXTERNAL)
  'affiliation',
  'employeeId',
  'joiningYear',
  // Alumni & Professional
  'currentCompany',
  'currentDesignation',
  'currentLocation',
  'headline',
  'linkedinUrl',
  // Recruiter
  'companyName',
  'companyWebsite',
  'industry',
  'companySize',
  'headquarters',
  // Advertiser
  'businessName',
  'businessCategory',
  'businessWebsite',
  'campaignPurpose',
  // College Admin (created on approval)
  'collegeName',
  'organizationId',
  'institutionType',
  'establishmentYear',
  'collegeAddress',
  'collegeCity',
  'collegeState',
  'collegeWebsite',
  'collegeDescription',
  // Organization Admin (created on approval)
  'orgName',
  'orgType',
  'orgWebsite',
  'orgDescription',
] as const;

export type VerificationFieldKey = (typeof ALLOWED_VERIFICATION_FIELD_KEYS)[number];

export class OnboardingDetailsDto {
  @ApiPropertyOptional({ description: 'Optional mobile number update' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(20)
  mobileNumber?: string;

  // Student & Alumni
  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  courseId?: string;

  @ApiPropertyOptional()
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  batchId?: string;

  @ApiPropertyOptional({ example: '2021CSE042' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(80)
  enrollmentNumber?: string;

  @ApiPropertyOptional({ example: 2021 })
  @Transform(emptyNumberToUndefined)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2035)
  startYear?: number;

  @ApiPropertyOptional({ example: 2025 })
  @Transform(emptyNumberToUndefined)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2040)
  endYear?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isCurrentStudent?: boolean;

  // Professional Affiliation (Faculty / Staff vs External Professional)
  @ApiPropertyOptional({
    enum: ['CAMPUS_STAFF', 'EXTERNAL'],
    description:
      'For PROFESSIONAL role: CAMPUS_STAFF (college faculty/staff) or EXTERNAL (industry member)',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsIn(['CAMPUS_STAFF', 'EXTERNAL'])
  affiliation?: 'CAMPUS_STAFF' | 'EXTERNAL';

  @ApiPropertyOptional({ example: 'FAC-CSE-014' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(80)
  employeeId?: string;

  @ApiPropertyOptional({ example: 2019 })
  @Transform(emptyNumberToUndefined)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2035)
  joiningYear?: number;

  // Alumni & Professional
  @ApiPropertyOptional({ example: 'Infosys' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  currentCompany?: string;

  @ApiPropertyOptional({ example: 'Software Engineer' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  currentDesignation?: string;

  @ApiPropertyOptional({ example: 'Noida, Uttar Pradesh' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  currentLocation?: string;

  @ApiPropertyOptional({ example: 'Full-Stack Developer | Alumni 2025' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  headline?: string;

  @ApiPropertyOptional({ example: 'https://linkedin.com/in/your-profile' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  linkedinUrl?: string;

  // Recruiter
  @ApiPropertyOptional({ example: 'Acme Technologies Pvt. Ltd.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  companyName?: string;

  @ApiPropertyOptional({ example: 'https://acme.example.com' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  companyWebsite?: string;

  @ApiPropertyOptional({ example: 'Information Technology' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(120)
  industry?: string;

  @ApiPropertyOptional({ enum: CompanySize })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsEnum(CompanySize)
  companySize?: CompanySize;

  @ApiPropertyOptional({ example: 'Bengaluru, India' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  headquarters?: string;

  // Advertiser
  @ApiPropertyOptional({ example: 'BrightSkills Academy' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  businessName?: string;

  @ApiPropertyOptional({ example: 'EdTech / Training' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(120)
  businessCategory?: string;

  @ApiPropertyOptional({ example: 'https://brightskills.example.com' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  businessWebsite?: string;

  @ApiPropertyOptional({ example: 'Promoting campus hackathons and certifications.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(600)
  campaignPurpose?: string;

  // College Admin (college is created ONLY after Super Admin approval)
  @ApiPropertyOptional({ example: 'Noida Institute of Engineering & Technology' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(180)
  collegeName?: string;

  @ApiPropertyOptional({ description: 'Optional parent verified Organization UUID' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ example: 'Engineering / Management' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  institutionType?: string;

  @ApiPropertyOptional({ example: 2001 })
  @Transform(emptyNumberToUndefined)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1800)
  @Max(2100)
  establishmentYear?: number;

  @ApiPropertyOptional({ example: 'Knowledge Park II, Greater Noida' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(300)
  collegeAddress?: string;

  @ApiPropertyOptional({ example: 'Noida' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  collegeCity?: string;

  @ApiPropertyOptional({ example: 'Uttar Pradesh' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  collegeState?: string;

  @ApiPropertyOptional({ example: 'https://college.edu.in' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  collegeWebsite?: string;

  @ApiPropertyOptional({ example: 'Autonomous engineering & management college.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  collegeDescription?: string;

  // Organization Admin (organization is created ONLY after Super Admin approval)
  @ApiPropertyOptional({ example: 'Delhi Technical University Group' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  orgName?: string;

  @ApiPropertyOptional({ enum: OrganizationType, example: OrganizationType.UNIVERSITY })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsEnum(OrganizationType)
  orgType?: OrganizationType;

  @ApiPropertyOptional({ example: 'https://universitygroup.edu.in' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  orgWebsite?: string;

  @ApiPropertyOptional({ example: 'Multi-campus technical university trust.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  orgDescription?: string;

  // Proof document URL (Cloudinary upload)
  @ApiPropertyOptional({
    description: 'Optional verification proof URL (ID card / degree / work card / authorization letter)',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(500)
  documentUrl?: string;
}

export class ListOnboardingSignupsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: VerificationStatus })
  @IsOptional()
  @IsEnum(VerificationStatus)
  verificationStatus?: VerificationStatus;

  @ApiPropertyOptional({ enum: AccountStatus })
  @IsOptional()
  @IsEnum(AccountStatus)
  accountStatus?: AccountStatus;

  @ApiPropertyOptional({ enum: RoleType })
  @IsOptional()
  @IsEnum(RoleType)
  role?: RoleType;

  @ApiPropertyOptional({ description: 'Optional college UUID filter within admin scope' })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({
    enum: ['PLATFORM', 'CAMPUS'],
    description:
      'For Super Admin in MULTI_TENANT mode: PLATFORM (College Admin, Org Admin, Recruiter, Advertiser, External Pro) or CAMPUS (Student, Alumni, Campus Staff of colleges with no separate active College Admin)',
  })
  @IsOptional()
  @IsIn(['PLATFORM', 'CAMPUS'])
  queueScope?: 'PLATFORM' | 'CAMPUS';
}

export class ReviewOnboardingDto {
  @ApiProperty({
    enum: [
      VerificationStatus.APPROVED,
      VerificationStatus.CLARIFICATION_REQUIRED,
      VerificationStatus.REJECTED,
    ],
  })
  @IsIn([
    VerificationStatus.APPROVED,
    VerificationStatus.CLARIFICATION_REQUIRED,
    VerificationStatus.REJECTED,
  ])
  status!: VerificationStatus;

  @ApiPropertyOptional({
    type: [String],
    description: 'Specific optional field keys the admin wants the user to fill or correct',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  flaggedFields?: string[];

  @ApiPropertyOptional({
    example: 'Please upload a clear Student ID photo and enter your enrollment number.',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

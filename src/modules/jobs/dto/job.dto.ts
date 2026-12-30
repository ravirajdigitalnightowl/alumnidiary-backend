import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
  ValidateNested,
} from 'class-validator';
import {
  EmploymentType,
  JobApplicationStatus,
  JobStatus,
  VisibilityScope,
  WorkMode,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

const parseOptionalBoolean = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  if (raw === 'true' || raw === true) return true;
  if (raw === 'false' || raw === false) return false;
  return undefined;
};

export class JobTargetInputDto {
  @ApiProperty({ description: 'Target College UUID' })
  @IsUUID()
  collegeId!: string;

  @ApiPropertyOptional({ description: 'Optional Department UUID belonging to this college' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Optional Batch UUID belonging to this college' })
  @IsOptional()
  @IsUUID()
  batchId?: string;
}

export class CreateJobDto {
  @ApiPropertyOptional({ description: 'Approved Company UUID (required for external recruiters)' })
  @IsOptional()
  @IsUUID()
  companyId?: string;

  @ApiPropertyOptional({
    example: 'Zomato',
    description: 'Admin-only fallback company name when posting without a registered Company UUID',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  externalCompanyName?: string;

  @ApiProperty({ example: 'Full Stack Engineer (Node.js / React)' })
  @IsString()
  @MinLength(3)
  @MaxLength(180)
  title!: string;

  @ApiProperty({ example: 'Build scalable APIs and web dashboards with NestJS and Next.js.' })
  @IsString()
  @MinLength(20)
  @MaxLength(15000)
  description!: string;

  @ApiPropertyOptional({ example: '2+ years TypeScript, PostgreSQL, React.' })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  requirements?: string;

  @ApiPropertyOptional({ enum: EmploymentType, default: EmploymentType.FULL_TIME })
  @IsOptional()
  @IsEnum(EmploymentType)
  employmentType?: EmploymentType;

  @ApiPropertyOptional({ enum: WorkMode, default: WorkMode.HYBRID })
  @IsOptional()
  @IsEnum(WorkMode)
  workMode?: WorkMode;

  @ApiPropertyOptional({ example: 'Noida, Uttar Pradesh' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  location?: string;

  @ApiPropertyOptional({ example: 800000, description: 'Annual compensation min' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  salaryMin?: number;

  @ApiPropertyOptional({ example: 1600000, description: 'Annual compensation max' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  salaryMax?: number;

  @ApiPropertyOptional({ example: 'INR', default: 'INR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  salaryCurrency?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  experienceMinYrs?: number;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  experienceMaxYrs?: number;

  @ApiPropertyOptional({ type: [String], example: ['TypeScript', 'NestJS', 'PostgreSQL'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  skills?: string[];

  @ApiPropertyOptional({ example: 2, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  openings?: number;

  @ApiPropertyOptional({ example: '2027-03-31T23:59:59.000Z' })
  @IsOptional()
  @IsDateString()
  applicationDeadline?: string;

  @ApiPropertyOptional({ example: 'https://careers.acme.example.com/jobs/123' })
  @IsOptional()
  @IsUrl()
  externalApplyUrl?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  allowInternalApply?: boolean;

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
    type: [JobTargetInputDto],
    description: 'Required when visibilityScope is SELECTED_COLLEGES',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => JobTargetInputDto)
  targets?: JobTargetInputDto[];

  @ApiPropertyOptional({
    enum: [JobStatus.DRAFT, JobStatus.PENDING_REVIEW, JobStatus.OPEN],
    default: JobStatus.DRAFT,
  })
  @IsOptional()
  @IsIn([JobStatus.DRAFT, JobStatus.PENDING_REVIEW, JobStatus.OPEN])
  status?: JobStatus;
}

export class UpdateJobDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(180)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(20)
  @MaxLength(15000)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  requirements?: string;

  @ApiPropertyOptional({ enum: EmploymentType })
  @IsOptional()
  @IsEnum(EmploymentType)
  employmentType?: EmploymentType;

  @ApiPropertyOptional({ enum: WorkMode })
  @IsOptional()
  @IsEnum(WorkMode)
  workMode?: WorkMode;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  location?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  salaryMin?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  salaryMax?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(10)
  salaryCurrency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  experienceMinYrs?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  experienceMaxYrs?: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  skills?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  openings?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  applicationDeadline?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  externalApplyUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowInternalApply?: boolean;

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

  @ApiPropertyOptional({ type: [JobTargetInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => JobTargetInputDto)
  targets?: JobTargetInputDto[];

  @ApiPropertyOptional({
    enum: [JobStatus.DRAFT, JobStatus.PENDING_REVIEW, JobStatus.OPEN, JobStatus.PAUSED, JobStatus.CLOSED],
  })
  @IsOptional()
  @IsIn([JobStatus.DRAFT, JobStatus.PENDING_REVIEW, JobStatus.OPEN, JobStatus.PAUSED, JobStatus.CLOSED])
  status?: JobStatus;
}

export class ListJobsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: EmploymentType })
  @IsOptional()
  @IsEnum(EmploymentType)
  employmentType?: EmploymentType;

  @ApiPropertyOptional({ enum: WorkMode })
  @IsOptional()
  @IsEnum(WorkMode)
  workMode?: WorkMode;

  @ApiPropertyOptional({ description: 'Filter by Company UUID' })
  @IsOptional()
  @IsUUID()
  companyId?: string;

  @ApiPropertyOptional({ description: 'Filter by Organization UUID' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ description: 'Filter by College UUID' })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ example: 'Noida' })
  @IsOptional()
  @IsString()
  location?: string;

  @ApiPropertyOptional({ example: 'TypeScript' })
  @IsOptional()
  @IsString()
  skill?: string;

  @ApiPropertyOptional({ example: 600000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  salaryMin?: number;

  @ApiPropertyOptional({ example: 3, description: 'Match jobs requiring <= this many years experience' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  experienceYrs?: number;

  @ApiPropertyOptional({ default: false, description: 'Include expired OPEN jobs' })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  includeExpired?: boolean;
}

export class ListMyPostedJobsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: JobStatus })
  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  companyId?: string;
}

export class JobReviewQueueQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: [JobStatus.PENDING_REVIEW, JobStatus.REJECTED, JobStatus.OPEN],
    default: JobStatus.PENDING_REVIEW,
  })
  @IsOptional()
  @IsIn([JobStatus.PENDING_REVIEW, JobStatus.REJECTED, JobStatus.OPEN])
  status?: JobStatus;
}

export class ReviewJobDto {
  @ApiProperty({ enum: [JobStatus.OPEN, JobStatus.REJECTED], example: JobStatus.OPEN })
  @IsIn([JobStatus.OPEN, JobStatus.REJECTED])
  status!: JobStatus;

  @ApiPropertyOptional({ example: 'Compensation range missing for campus drive.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  rejectionReason?: string;
}

export class ApplyJobDto {
  @ApiPropertyOptional({
    description: 'Confirmed Cloudinary private DOCUMENT MediaFile UUID for resume',
  })
  @IsOptional()
  @IsUUID()
  resumeMediaId?: string;

  @ApiPropertyOptional({ example: 'https://example.com/resume.pdf' })
  @IsOptional()
  @IsUrl()
  resumeUrl?: string;

  @ApiPropertyOptional({ example: 'https://portfolio.example.com' })
  @IsOptional()
  @IsUrl()
  portfolioUrl?: string;

  @ApiPropertyOptional({ example: 'I have 2.5 years building NestJS + React apps.' })
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  coverLetter?: string;

  @ApiPropertyOptional({ example: 1200000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedSalary?: number;

  @ApiPropertyOptional({ example: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  noticePeriodDays?: number;
}

export class ListApplicationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: JobApplicationStatus })
  @IsOptional()
  @IsEnum(JobApplicationStatus)
  status?: JobApplicationStatus;
}

export class UpdateApplicationStatusDto {
  @ApiProperty({
    enum: [
      JobApplicationStatus.SUBMITTED,
      JobApplicationStatus.VIEWED,
      JobApplicationStatus.SHORTLISTED,
      JobApplicationStatus.INTERVIEWING,
      JobApplicationStatus.OFFERED,
      JobApplicationStatus.REJECTED,
    ],
    example: JobApplicationStatus.SHORTLISTED,
  })
  @IsIn([
    JobApplicationStatus.SUBMITTED,
    JobApplicationStatus.VIEWED,
    JobApplicationStatus.SHORTLISTED,
    JobApplicationStatus.INTERVIEWING,
    JobApplicationStatus.OFFERED,
    JobApplicationStatus.REJECTED,
  ])
  status!: JobApplicationStatus;

  @ApiPropertyOptional({ example: 'Strong TypeScript/Prisma background. Schedule round 1.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  recruiterNotes?: string;
}

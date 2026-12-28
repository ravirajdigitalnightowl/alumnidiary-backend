import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
  EventMode,
  EventStatus,
  RegistrationStatus,
  VisibilityScope,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

const parseOptionalBoolean = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  if (raw === 'true' || raw === true) return true;
  if (raw === 'false' || raw === false) return false;
  return undefined;
};

export class CreateEventDto {
  @ApiProperty({ example: 'Annual Alumni Reunion 2027' })
  @IsString()
  @MinLength(3)
  @MaxLength(180)
  title!: string;

  @ApiProperty({ example: 'Reconnect with seniors, faculty, and batchmates.' })
  @IsString()
  @MinLength(10)
  @MaxLength(5000)
  description!: string;

  @ApiPropertyOptional({ enum: EventMode, default: EventMode.OFFLINE })
  @IsOptional()
  @IsEnum(EventMode)
  eventMode?: EventMode;

  @ApiPropertyOptional({ example: 'Main Auditorium, Campus Block A' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  venue?: string;

  @ApiPropertyOptional({ example: 'https://meet.example.com/reunion-2027' })
  @IsOptional()
  @IsUrl()
  meetingUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  bannerUrl?: string;

  @ApiProperty({ example: '2027-02-15T10:00:00.000Z' })
  @IsDateString()
  startDatetime!: string;

  @ApiProperty({ example: '2027-02-15T16:00:00.000Z' })
  @IsDateString()
  endDatetime!: string;

  @ApiPropertyOptional({ example: '2027-02-10T23:59:59.000Z' })
  @IsOptional()
  @IsDateString()
  registrationDeadline?: string;

  @ApiPropertyOptional({ example: 200, description: 'Omit or null for unlimited capacity' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  capacity?: number;

  @ApiPropertyOptional({
    enum: [
      VisibilityScope.GLOBAL,
      VisibilityScope.ORGANIZATION,
      VisibilityScope.SELECTED_COLLEGES,
    ],
    default: VisibilityScope.SELECTED_COLLEGES,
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
    enum: [EventStatus.DRAFT, EventStatus.PUBLISHED],
    default: EventStatus.DRAFT,
  })
  @IsOptional()
  @IsIn([EventStatus.DRAFT, EventStatus.PUBLISHED])
  status?: EventStatus;
}

export class UpdateEventDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(180)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(10)
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ enum: EventMode })
  @IsOptional()
  @IsEnum(EventMode)
  eventMode?: EventMode;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  venue?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  meetingUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  bannerUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDatetime?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDatetime?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  registrationDeadline?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  capacity?: number;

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

  @ApiPropertyOptional({ enum: EventStatus })
  @IsOptional()
  @IsEnum(EventStatus)
  status?: EventStatus;
}

export class ListEventsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: EventMode })
  @IsOptional()
  @IsEnum(EventMode)
  eventMode?: EventMode;

  @ApiPropertyOptional({ enum: EventStatus })
  @IsOptional()
  @IsEnum(EventStatus)
  status?: EventStatus;

  @ApiPropertyOptional({ description: 'Filter events targeting a specific college' })
  @IsOptional()
  @IsUUID()
  collegeId?: string;

  @ApiPropertyOptional({ description: 'Filter events belonging to a specific organization' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ description: 'true = upcoming only, false = past only' })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  upcoming?: boolean;

  @ApiPropertyOptional({ description: 'Admin-only: include DRAFT and CANCELLED events in scope' })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  includeDrafts?: boolean;
}

export class ListMyRegistrationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RegistrationStatus })
  @IsOptional()
  @IsEnum(RegistrationStatus)
  status?: RegistrationStatus;
}

export class ListAttendeesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RegistrationStatus })
  @IsOptional()
  @IsEnum(RegistrationStatus)
  status?: RegistrationStatus;
}

export class UpdateAttendeeStatusDto {
  @ApiProperty({ enum: RegistrationStatus, example: RegistrationStatus.ATTENDED })
  @IsEnum(RegistrationStatus)
  status!: RegistrationStatus;
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
} from 'class-validator';
import {
  RoleType,
  ScopeType,
  VerificationStatus,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export const REQUESTABLE_ROLES = [
  RoleType.MODERATOR,
  RoleType.COLLEGE_ADMIN,
  RoleType.ORG_ADMIN,
  RoleType.RECRUITER,
  RoleType.ADVERTISER,
] as const;

export type RequestableRoleType = (typeof REQUESTABLE_ROLES)[number];

export class CreateRoleRequestDto {
  @ApiProperty({
    enum: REQUESTABLE_ROLES,
    example: RoleType.MODERATOR,
    description: 'Higher or partner role requested in the upward approval hierarchy',
  })
  @IsIn(REQUESTABLE_ROLES)
  requestedRole!: RequestableRoleType;

  @ApiPropertyOptional({
    enum: [ScopeType.COLLEGE, ScopeType.ORGANIZATION, ScopeType.PLATFORM],
    description:
      'Defaults automatically based on requestedRole (COLLEGE, ORGANIZATION, or PLATFORM)',
  })
  @IsOptional()
  @IsIn([ScopeType.COLLEGE, ScopeType.ORGANIZATION, ScopeType.PLATFORM])
  scopeType?: ScopeType;

  @ApiPropertyOptional({
    description:
      'Target College/Organization UUID. Optional for PLATFORM roles (RECRUITER/ADVERTISER) and defaults automatically in SINGLE_COLLEGE mode.',
  })
  @IsOptional()
  @IsUUID()
  scopeId?: string;

  @ApiPropertyOptional({
    example: 'Faculty coordinator for CSE department alumni events.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @ApiPropertyOptional({
    description: 'Optional proof/authorization letter URL (Cloudinary upload)',
  })
  @IsOptional()
  @IsUrl()
  documentUrl?: string;
}

export class ResubmitRoleRequestDto {
  @ApiPropertyOptional({ example: 'Attached signed authorization letter from Principal.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @ApiPropertyOptional({ description: 'Updated proof document URL' })
  @IsOptional()
  @IsUrl()
  documentUrl?: string;
}

export class ListMyRoleRequestsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: VerificationStatus })
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;
}

export class RoleRequestQueueQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: VerificationStatus,
    default: VerificationStatus.PENDING,
  })
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  @ApiPropertyOptional({ enum: REQUESTABLE_ROLES })
  @IsOptional()
  @IsIn(REQUESTABLE_ROLES)
  requestedRole?: RequestableRoleType;

  @ApiPropertyOptional({
    enum: [ScopeType.COLLEGE, ScopeType.ORGANIZATION, ScopeType.PLATFORM],
  })
  @IsOptional()
  @IsIn([ScopeType.COLLEGE, ScopeType.ORGANIZATION, ScopeType.PLATFORM])
  scopeType?: ScopeType;

  @ApiPropertyOptional({ description: 'Filter by College or Organization UUID' })
  @IsOptional()
  @IsUUID()
  scopeId?: string;
}

export class ReviewRoleRequestDto {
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

  @ApiPropertyOptional({
    example: 'Please attach department head approval letter.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

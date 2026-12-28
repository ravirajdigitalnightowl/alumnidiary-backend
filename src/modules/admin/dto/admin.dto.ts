import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
  AccountStatus,
  ModerationStatus,
  RoleType,
  VerificationStatus,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class AdminListUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: AccountStatus })
  @IsOptional()
  @IsEnum(AccountStatus)
  accountStatus?: AccountStatus;

  @ApiPropertyOptional({ enum: RoleType })
  @IsOptional()
  @IsEnum(RoleType)
  role?: RoleType;
}

export class UpdateUserStatusDto {
  @ApiProperty({
    enum: [AccountStatus.ACTIVE, AccountStatus.SUSPENDED, AccountStatus.DELETED],
    example: AccountStatus.SUSPENDED,
  })
  @IsIn([AccountStatus.ACTIVE, AccountStatus.SUSPENDED, AccountStatus.DELETED])
  status!: AccountStatus;

  @ApiPropertyOptional({ example: 'Repeated spam reports.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class AdminListInstitutionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: VerificationStatus,
    default: VerificationStatus.PENDING,
  })
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;
}

export class AdminListReportsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ModerationStatus,
    description: 'Defaults to FLAGGED and PENDING posts when omitted',
  })
  @IsOptional()
  @IsEnum(ModerationStatus)
  status?: ModerationStatus;
}

export class ActOnReportDto {
  @ApiProperty({
    enum: [ModerationStatus.APPROVED, ModerationStatus.REMOVED, ModerationStatus.FLAGGED],
    example: ModerationStatus.REMOVED,
  })
  @IsIn([ModerationStatus.APPROVED, ModerationStatus.REMOVED, ModerationStatus.FLAGGED])
  status!: ModerationStatus;

  @ApiPropertyOptional({ example: 'Confirmed spam content; removed from feed.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class AdminAuditLogsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: 'COLLEGE_APPROVED' })
  @IsOptional()
  @IsString()
  action?: string;

  @ApiPropertyOptional({ example: 'College' })
  @IsOptional()
  @IsString()
  entityType?: string;

  @ApiPropertyOptional({ description: 'Entity UUID' })
  @IsOptional()
  @IsUUID()
  entityId?: string;

  @ApiPropertyOptional({ description: 'Actor User UUID' })
  @IsOptional()
  @IsUUID()
  actorUserId?: string;
}

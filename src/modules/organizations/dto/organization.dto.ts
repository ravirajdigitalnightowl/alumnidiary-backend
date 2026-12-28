import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { OrganizationType, VerificationStatus } from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreateOrganizationDto {
  @ApiProperty({ example: 'Delhi Technical University Group' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name!: string;

  @ApiProperty({ enum: OrganizationType, example: OrganizationType.UNIVERSITY })
  @IsEnum(OrganizationType)
  type!: OrganizationType;

  @ApiPropertyOptional({ example: 'https://dtugroup.edu.in' })
  @IsOptional()
  @IsUrl()
  website?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl()
  logoUrl?: string;

  @ApiPropertyOptional({ example: 'Group of engineering and management colleges.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

export class UpdateOrganizationDto extends PartialType(CreateOrganizationDto) {}

export class VerifyOrganizationDto {
  @ApiProperty({ enum: VerificationStatus, example: VerificationStatus.APPROVED })
  @IsEnum(VerificationStatus)
  status!: VerificationStatus;

  @ApiPropertyOptional({ description: 'Optional reason/note for audit log' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class AssignOrgAdminDto {
  @ApiProperty({ description: 'User UUID to grant ORG_ADMIN role' })
  @IsUUID()
  userId!: string;
}

export class ListOrganizationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: OrganizationType })
  @IsOptional()
  @IsEnum(OrganizationType)
  type?: OrganizationType;
}

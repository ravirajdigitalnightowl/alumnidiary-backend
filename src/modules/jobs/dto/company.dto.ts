import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsEmail,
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
  CompanyRecruiterRole,
  CompanySize,
  VerificationStatus,
} from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreateCompanyDto {
  @ApiProperty({ example: 'Acme Software Pvt. Ltd.' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name!: string;

  @ApiPropertyOptional({ example: 'FinTech' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  industry?: string;

  @ApiPropertyOptional({ enum: CompanySize })
  @IsOptional()
  @IsEnum(CompanySize)
  companySize?: CompanySize;

  @ApiPropertyOptional({ example: 'https://acme.example.com' })
  @IsOptional()
  @IsUrl()
  website?: string;

  @ApiPropertyOptional({ description: 'Cloudinary image URL (use INSTITUTION_LOGO upload category)' })
  @IsOptional()
  @IsUrl()
  logoUrl?: string;

  @ApiPropertyOptional({ example: 'Building developer-first payment infrastructure.' })
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  description?: string;

  @ApiPropertyOptional({ example: 'Noida, Uttar Pradesh' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  headquarters?: string;
}

export class UpdateCompanyDto extends PartialType(CreateCompanyDto) {}

export class ListCompaniesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: 'FinTech' })
  @IsOptional()
  @IsString()
  industry?: string;

  @ApiPropertyOptional({ enum: CompanySize })
  @IsOptional()
  @IsEnum(CompanySize)
  companySize?: CompanySize;
}

export class ListPendingCompaniesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: VerificationStatus, default: VerificationStatus.PENDING })
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;
}

export class VerifyCompanyDto {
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

  @ApiPropertyOptional({ example: 'Verified official domain and company registration.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  rejectionReason?: string;
}

export class AddRecruiterDto {
  @ApiPropertyOptional({ description: 'User UUID to add to the company hiring team' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    example: 'hr@company.com',
    description: 'Registered user email address to add to the company hiring team',
  })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ enum: CompanyRecruiterRole, default: CompanyRecruiterRole.RECRUITER })
  @IsOptional()
  @IsEnum(CompanyRecruiterRole)
  role?: CompanyRecruiterRole;

  @ApiPropertyOptional({ example: 'Technical Recruiter' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;
}

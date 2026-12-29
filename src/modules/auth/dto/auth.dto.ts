import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export enum SelfSignupRole {
  STUDENT = 'STUDENT',
  ALUMNI = 'ALUMNI',
  PROFESSIONAL = 'PROFESSIONAL',
  RECRUITER = 'RECRUITER',
  ADVERTISER = 'ADVERTISER',
  COLLEGE_ADMIN = 'COLLEGE_ADMIN',
  ORG_ADMIN = 'ORG_ADMIN',
}

export class RegisterDto {
  @ApiProperty({ example: 'Ravi Raj' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  fullName!: string;

  @ApiProperty({ example: 'ravi@example.com' })
  @IsEmail()
  email!: string;

  @ApiPropertyOptional({ example: '+919876543210' })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[1-9]\d{7,14}$/, { message: 'Invalid mobile number format' })
  mobileNumber?: string;

  @ApiProperty({ example: 'StrongPass@123' })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  password!: string;

  @ApiPropertyOptional({
    enum: SelfSignupRole,
    default: SelfSignupRole.ALUMNI,
    description:
      'Supports direct signup for STUDENT, ALUMNI, PROFESSIONAL, RECRUITER, ADVERTISER, plus COLLEGE_ADMIN and ORG_ADMIN in MULTI_TENANT mode (all start in PENDING_VERIFICATION until approved; institution records & admin roles are created only after Super Admin approval).',
  })
  @IsOptional()
  @IsEnum(SelfSignupRole)
  role?: SelfSignupRole;
}

export class LoginDto {
  @ApiProperty({ example: 'ravi@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'StrongPass@123' })
  @IsString()
  password!: string;
}

export class RefreshTokenDto {
  @ApiPropertyOptional({
    description: 'Optional if refresh_token HttpOnly cookie is sent',
  })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

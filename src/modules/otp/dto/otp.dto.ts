import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { OtpPurpose } from '../../../generated/prisma/client.js';

export class RequestOtpDto {
  @ApiProperty({
    enum: [OtpPurpose.EMAIL_VERIFY, OtpPurpose.MOBILE_VERIFY],
    example: OtpPurpose.EMAIL_VERIFY,
  })
  @IsIn([OtpPurpose.EMAIL_VERIFY, OtpPurpose.MOBILE_VERIFY])
  purpose!: OtpPurpose;

  @ApiPropertyOptional({
    example: '+919876543210',
    description: 'Optional mobile number to save/verify if not already on account',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[1-9]\d{7,14}$/, { message: 'Invalid mobile number format' })
  mobileNumber?: string;
}

export class VerifyOtpDto {
  @ApiProperty({
    enum: [OtpPurpose.EMAIL_VERIFY, OtpPurpose.MOBILE_VERIFY],
    example: OtpPurpose.EMAIL_VERIFY,
  })
  @IsIn([OtpPurpose.EMAIL_VERIFY, OtpPurpose.MOBILE_VERIFY])
  purpose!: OtpPurpose;

  @ApiProperty({ example: '482910' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 digits.' })
  code!: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'ravi@example.com' })
  @IsEmail()
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ example: 'ravi@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: '482910' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 digits.' })
  code!: string;

  @ApiProperty({ example: 'NewStrongPass@123' })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword!: string;
}

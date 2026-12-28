import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { OtpService } from './otp.service.js';
import {
  ForgotPasswordDto,
  RequestOtpDto,
  ResetPasswordDto,
  VerifyOtpDto,
} from './dto/otp.dto.js';

@ApiTags('Authentication — OTP & Password Reset')
@Controller('auth')
export class OtpController {
  constructor(private readonly otpService: OtpService) {}

  @Post('otp/request')
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send 6-digit OTP to verify email or mobile number' })
  requestOtp(@Body() dto: RequestOtpDto, @CurrentUser() user: AuthUser) {
    return this.otpService.requestVerificationOtp(dto, user);
  }

  @Post('otp/verify')
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify email or mobile OTP code' })
  verifyOtp(@Body() dto: VerifyOtpDto, @CurrentUser() user: AuthUser) {
    return this.otpService.verifyContactOtp(dto, user);
  }

  @Public()
  @Post('password/forgot')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request password reset OTP via email' })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.otpService.forgotPassword(dto);
  }

  @Public()
  @Post('password/reset')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reset password with OTP and revoke all active sessions' })
  resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.otpService.resetPassword(dto, req.ip);
  }
}

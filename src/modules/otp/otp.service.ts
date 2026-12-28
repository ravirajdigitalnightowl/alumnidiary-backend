import crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import argon2 from 'argon2';
import { AccountStatus, OtpPurpose } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  ForgotPasswordDto,
  RequestOtpDto,
  ResetPasswordDto,
  VerifyOtpDto,
} from './dto/otp.dto.js';

const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_COOLDOWN_MS = 60 * 1000; // 60 seconds

@Injectable()
export class OtpService {
  private readonly hmacSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
  ) {
    this.hmacSecret =
      this.configService.get<string>('OTP_HMAC_SECRET') ||
      this.configService.getOrThrow<string>('JWT_ACCESS_SECRET');
  }

  async requestVerificationOtp(dto: RequestOtpDto, actor: AuthUser) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: actor.id },
      select: {
        id: true,
        email: true,
        mobileNumber: true,
        emailVerifiedAt: true,
        mobileVerifiedAt: true,
      },
    });

    let destination: string;
    if (dto.purpose === OtpPurpose.EMAIL_VERIFY) {
      if (user.emailVerifiedAt) {
        return { sent: false, message: 'Email address is already verified.' };
      }
      destination = user.email;
    } else {
      const targetMobile = dto.mobileNumber ?? user.mobileNumber;
      if (!targetMobile) {
        throw new BadRequestException('Please provide a mobile number to verify.');
      }

      if (dto.mobileNumber && dto.mobileNumber !== user.mobileNumber) {
        const taken = await this.prisma.user.findFirst({
          where: { mobileNumber: dto.mobileNumber, id: { not: user.id } },
          select: { id: true },
        });
        if (taken) {
          throw new ConflictException('Mobile number is already associated with another account.');
        }
        await this.prisma.user.update({
          where: { id: user.id },
          data: { mobileNumber: dto.mobileNumber, mobileVerifiedAt: null },
        });
      } else if (user.mobileVerifiedAt) {
        return { sent: false, message: 'Mobile number is already verified.' };
      }

      destination = targetMobile;
    }

    await this.assertCooldownElapsed(user.id, dto.purpose);
    const code = await this.issueOtp(user.id, dto.purpose, destination);

    if (dto.purpose === OtpPurpose.EMAIL_VERIFY) {
      await this.notificationsService.enqueueEmail({
        to: destination,
        subject: 'Verify your AlumniDiary email address',
        text: `Your AlumniDiary verification code is ${code}. It expires in 10 minutes.`,
      });
    } else {
      await this.notificationsService.enqueueSms({
        to: destination,
        message: `AlumniDiary verification code: ${code}. Valid for 10 minutes.`,
      });
    }

    return {
      sent: true,
      purpose: dto.purpose,
      expiresInSeconds: OTP_TTL_MS / 1000,
    };
  }

  async verifyContactOtp(dto: VerifyOtpDto, actor: AuthUser) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: actor.id },
      select: { id: true, email: true, mobileNumber: true },
    });

    const destination =
      dto.purpose === OtpPurpose.EMAIL_VERIFY ? user.email : user.mobileNumber;

    if (!destination) {
      throw new BadRequestException('No contact destination found to verify.');
    }

    const otpRecord = await this.validateAndMatchOtp(user.id, dto.purpose, destination, dto.code);

    await this.prisma.$transaction(async (tx) => {
      await tx.otpVerification.update({
        where: { id: otpRecord.id },
        data: { consumedAt: new Date() },
      });

      await tx.user.update({
        where: { id: user.id },
        data:
          dto.purpose === OtpPurpose.EMAIL_VERIFY
            ? { emailVerifiedAt: new Date() }
            : { mobileVerifiedAt: new Date() },
      });
    });

    return {
      verified: true,
      purpose: dto.purpose,
      verifiedAt: new Date().toISOString(),
    };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const genericResponse = {
      message: 'If an account with that email exists, a password reset code has been sent.',
    };

    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, accountStatus: true },
    });

    if (
      !user ||
      user.accountStatus === AccountStatus.SUSPENDED ||
      user.accountStatus === AccountStatus.DELETED
    ) {
      return genericResponse;
    }

    const recent = await this.prisma.otpVerification.findFirst({
      where: {
        userId: user.id,
        purpose: OtpPurpose.PASSWORD_RESET,
        createdAt: { gte: new Date(Date.now() - OTP_COOLDOWN_MS) },
      },
      select: { id: true },
    });
    if (recent) {
      return genericResponse;
    }

    const code = await this.issueOtp(user.id, OtpPurpose.PASSWORD_RESET, user.email);

    await this.notificationsService.enqueueEmail({
      to: user.email,
      subject: 'Reset your AlumniDiary password',
      text: `Your AlumniDiary password reset code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
    });

    return genericResponse;
  }

  async resetPassword(dto: ResetPasswordDto, ipAddress?: string) {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, accountStatus: true },
    });

    if (
      !user ||
      user.accountStatus === AccountStatus.SUSPENDED ||
      user.accountStatus === AccountStatus.DELETED
    ) {
      throw new BadRequestException('Invalid email or reset code.');
    }

    const otpRecord = await this.validateAndMatchOtp(
      user.id,
      OtpPurpose.PASSWORD_RESET,
      user.email,
      dto.code,
    );

    const passwordHash = await argon2.hash(dto.newPassword, { type: argon2.argon2id });

    await this.prisma.$transaction(async (tx) => {
      await tx.otpVerification.update({
        where: { id: otpRecord.id },
        data: { consumedAt: new Date() },
      });

      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash },
      });

      await tx.userSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });

    await this.auditService.log({
      actorUserId: user.id,
      action: 'PASSWORD_RESET',
      entityType: 'User',
      entityId: user.id,
      ipAddress,
    });

    return { reset: true, message: 'Password updated successfully. Please log in again.' };
  }

  // ==================== HELPERS ====================

  private async assertCooldownElapsed(userId: string, purpose: OtpPurpose) {
    const recent = await this.prisma.otpVerification.findFirst({
      where: {
        userId,
        purpose,
        createdAt: { gte: new Date(Date.now() - OTP_COOLDOWN_MS) },
      },
      select: { id: true },
    });

    if (recent) {
      throw new BadRequestException('Please wait 60 seconds before requesting another OTP.');
    }
  }

  private async issueOtp(userId: string, purpose: OtpPurpose, destination: string): Promise<string> {
    const code = crypto.randomInt(100_000, 1_000_000).toString();
    const codeHash = this.hashOtp(userId, purpose, destination, code);
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.otpVerification.updateMany({
        where: { userId, purpose, consumedAt: null },
        data: { consumedAt: now },
      });

      await tx.otpVerification.create({
        data: {
          userId,
          purpose,
          destination,
          codeHash,
          expiresAt: new Date(now.getTime() + OTP_TTL_MS),
        },
      });
    });

    return code;
  }

  private async validateAndMatchOtp(
    userId: string,
    purpose: OtpPurpose,
    destination: string,
    rawCode: string,
  ) {
    const record = await this.prisma.otpVerification.findFirst({
      where: {
        userId,
        purpose,
        destination,
        consumedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record || record.expiresAt < new Date()) {
      throw new BadRequestException('OTP is invalid or has expired.');
    }

    if (record.attempts >= record.maxAttempts) {
      throw new BadRequestException('Maximum OTP attempts exceeded. Request a new code.');
    }

    const expectedHash = this.hashOtp(userId, purpose, destination, rawCode);
    const bufA = Buffer.from(record.codeHash, 'hex');
    const bufB = Buffer.from(expectedHash, 'hex');
    const matches = bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);

    if (!matches) {
      const nextAttempts = record.attempts + 1;
      await this.prisma.otpVerification.update({
        where: { id: record.id },
        data: {
          attempts: nextAttempts,
          ...(nextAttempts >= record.maxAttempts ? { consumedAt: new Date() } : {}),
        },
      });
      throw new BadRequestException('Invalid OTP code.');
    }

    return record;
  }

  private hashOtp(userId: string, purpose: OtpPurpose, destination: string, code: string): string {
    return crypto
      .createHmac('sha256', this.hmacSecret)
      .update(`${userId}:${purpose}:${destination}:${code}`)
      .digest('hex');
  }
}

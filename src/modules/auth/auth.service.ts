import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import {
  AccountStatus,
  RoleType,
  ScopeType,
  VerificationStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { LoginDto, RegisterDto, SelfSignupRole } from './dto/auth.dto.js';

interface SessionMeta {
  ipAddress?: string;
  userAgent?: string;
}

interface RefreshTokenPayload {
  sub: string;
  sid: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async register(dto: RegisterDto, meta: SessionMeta) {
    const normalizedEmail = dto.email.trim().toLowerCase();

    const initialRole = (dto.role ?? SelfSignupRole.ALUMNI) as unknown as RoleType;
    const isInstitutionAdminSignup =
      initialRole === RoleType.COLLEGE_ADMIN ||
      initialRole === RoleType.ORG_ADMIN;

    if (isInstitutionAdminSignup && this.systemConfig.isSingleCollegeMode()) {
      throw new ForbiddenException(
        'College Admin and Organization Admin self-registration is disabled in SINGLE_COLLEGE mode.',
      );
    }

    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [
          { email: normalizedEmail },
          ...(dto.mobileNumber ? [{ mobileNumber: dto.mobileNumber }] : []),
        ],
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('Email or mobile number is already registered.');
    }

    const passwordHash = await argon2.hash(dto.password, {
      type: argon2.argon2id,
    });

    // In SINGLE_COLLEGE mode, auto-create a PENDING education claim for STUDENT/ALUMNI
    // so the College Admin immediately sees the request in the approvals queue.
    const defaultCollegeId =
      this.systemConfig.isSingleCollegeMode() &&
      (initialRole === RoleType.STUDENT || initialRole === RoleType.ALUMNI)
        ? await this.systemConfig.getDefaultCollegeId()
        : null;

    // Security rule: COLLEGE_ADMIN / ORG_ADMIN roles AND their College / Organization
    // entities are NOT created at signup — they are created atomically only after
    // Super Admin approves the AccountVerification record.
    const user = await this.prisma.user.create({
      data: {
        fullName: dto.fullName.trim(),
        email: normalizedEmail,
        mobileNumber: dto.mobileNumber ?? null,
        passwordHash,
        accountStatus: AccountStatus.PENDING_VERIFICATION,
        ...(isInstitutionAdminSignup
          ? {
              accountVerification: {
                create: {
                  primaryRole: initialRole,
                  status: VerificationStatus.PENDING,
                  flaggedFields: [],
                  attemptCount: 1,
                },
              },
            }
          : {
              roles: {
                create: {
                  role: initialRole,
                  scopeType: ScopeType.PLATFORM,
                },
              },
            }),
        profile: { create: {} },
        privacySettings: { create: {} },
        ...(defaultCollegeId
          ? {
              educationRecords: {
                create: {
                  collegeId: defaultCollegeId,
                  isCurrentStudent: initialRole === RoleType.STUDENT,
                  verificationStatus: VerificationStatus.PENDING,
                },
              },
            }
          : {}),
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        mobileNumber: true,
        accountStatus: true,
        roles: { select: { role: true, scopeType: true, scopeId: true } },
        accountVerification: {
          select: { primaryRole: true, status: true, remarks: true },
        },
      },
    });

    const tokens = await this.createSessionAndTokens(user.id, user.email, meta);
    return { user, ...tokens };
  }

  async login(dto: LoginDto, meta: SessionMeta) {
    const normalizedEmail = dto.email.trim().toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        fullName: true,
        email: true,
        mobileNumber: true,
        passwordHash: true,
        accountStatus: true,
        roles: { select: { role: true, scopeType: true, scopeId: true } },
        accountVerification: {
          select: { primaryRole: true, status: true, remarks: true },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    if (
      user.accountStatus === AccountStatus.SUSPENDED ||
      user.accountStatus === AccountStatus.DELETED
    ) {
      throw new UnauthorizedException('Your account is not active.');
    }

    const isValid = await argon2.verify(user.passwordHash, dto.password);
    if (!isValid) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const tokens = await this.createSessionAndTokens(user.id, user.email, meta);
    const { passwordHash: _removed, ...safeUser } = user;
    return { user: safeUser, ...tokens };
  }

  async refreshTokens(rawRefreshToken: string, meta: SessionMeta) {
    let payload: RefreshTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(rawRefreshToken, {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }

    const session = await this.prisma.userSession.findUnique({
      where: { id: payload.sid },
      include: {
        user: { select: { id: true, email: true, accountStatus: true } },
      },
    });

    if (!session || session.revokedAt || session.expiresAt < new Date()) {
      if (payload.sub) {
        await this.prisma.userSession.updateMany({
          where: { userId: payload.sub, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      throw new UnauthorizedException('Session expired or revoked. Please log in again.');
    }

    const tokenMatches = await argon2.verify(session.refreshTokenHash, rawRefreshToken);
    if (!tokenMatches) {
      await this.prisma.userSession.updateMany({
        where: { userId: session.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token reuse detected.');
    }

    if (
      session.user.accountStatus === AccountStatus.SUSPENDED ||
      session.user.accountStatus === AccountStatus.DELETED
    ) {
      throw new UnauthorizedException('Account is suspended.');
    }

    await this.prisma.userSession.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });

    return this.createSessionAndTokens(session.user.id, session.user.email, meta);
  }

  async logout(rawRefreshToken?: string) {
    if (!rawRefreshToken) {
      return { message: 'Logged out successfully.' };
    }

    try {
      const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(rawRefreshToken, {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });

      await this.prisma.userSession.updateMany({
        where: { id: payload.sid, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    } catch {
      // Ignore invalid token on logout
    }

    return { message: 'Logged out successfully.' };
  }

  async getMe(userId: string) {
    const [user, defaultCollege] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true,
          fullName: true,
          email: true,
          mobileNumber: true,
          accountStatus: true,
          emailVerifiedAt: true,
          mobileVerifiedAt: true,
          createdAt: true,
          roles: { select: { id: true, role: true, scopeType: true, scopeId: true } },
          profile: true,
          privacySettings: true,
          accountVerification: {
            select: { primaryRole: true, status: true, remarks: true },
          },
          educationRecords: {
            orderBy: [{ endYear: 'desc' }, { createdAt: 'desc' }],
            select: {
              id: true,
              collegeId: true,
              departmentId: true,
              courseId: true,
              batchId: true,
              enrollmentNumber: true,
              startYear: true,
              endYear: true,
              isCurrentStudent: true,
              verificationStatus: true,
              remarks: true,
              college: { select: { id: true, name: true, slug: true, logoUrl: true } },
            },
          },
        },
      }),
      this.systemConfig.getDefaultCollege(),
    ]);

    return {
      ...user,
      system: {
        appMode: this.systemConfig.getAppMode(),
        isSingleCollegeMode: this.systemConfig.isSingleCollegeMode(),
        defaultCollegeId: defaultCollege?.id ?? null,
      },
    };
  }

  private async createSessionAndTokens(userId: string, email: string, meta: SessionMeta) {
    const refreshExpiresIn = this.configService.get<string>('JWT_REFRESH_EXPIRES_IN', '7d');
    const accessExpiresIn = this.configService.get<string>('JWT_ACCESS_EXPIRES_IN', '15m');
    const expiresAt = this.computeExpiryDate(refreshExpiresIn);

    const session = await this.prisma.userSession.create({
      data: {
        userId,
        refreshTokenHash: 'pending',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        expiresAt,
      },
    });

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { sub: userId, email, sid: session.id },
        {
          secret: this.configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
          expiresIn: accessExpiresIn as never,
        },
      ),
      this.jwtService.signAsync(
        { sub: userId, sid: session.id },
        {
          secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
          expiresIn: refreshExpiresIn as never,
        },
      ),
    ]);

    const refreshTokenHash = await argon2.hash(refreshToken, {
      type: argon2.argon2id,
    });

    await this.prisma.userSession.update({
      where: { id: session.id },
      data: { refreshTokenHash },
    });

    return { accessToken, refreshToken };
  }

  private computeExpiryDate(duration: string): Date {
    const match = /^(\d+)([smhd])$/.exec(duration.trim());
    const msMap: Record<string, number> = {
      s: 1_000,
      m: 60_000,
      h: 3_600_000,
      d: 86_400_000,
    };
    const ms = match ? Number(match[1]) * msMap[match[2]] : 7 * 86_400_000;
    return new Date(Date.now() + ms);
  }
}

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AccountStatus, RoleType } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../decorators/current-user.decorator.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';

type GuardAuthUser = AuthUser & {
  accountStatus?: AccountStatus;
};

const STAFF_ROLES = new Set<RoleType>([
  RoleType.SUPER_ADMIN,
  RoleType.ORG_ADMIN,
  RoleType.COLLEGE_ADMIN,
  RoleType.MODERATOR,
]);

// Routes allowed while a user is still in PENDING_VERIFICATION (onboarding & status)
const ALLOWED_PATH_PREFIXES = [
  '/auth/me',
  '/auth/logout',
  '/auth/refresh-token',
  '/auth/otp',
  '/system/config',
  '/onboarding',
  '/role-requests',
  '/notifications',
  '/uploads',
  '/colleges',
  '/organizations',
];

@Injectable()
export class ApprovalGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: GuardAuthUser;
      url?: string;
      originalUrl?: string;
    }>();

    const user = request.user;
    if (!user) {
      return true;
    }

    let accountStatus = user.accountStatus;
    if (!accountStatus) {
      const dbUser = await this.prisma.user.findUnique({
        where: { id: user.id },
        select: { accountStatus: true },
      });
      accountStatus = dbUser?.accountStatus;
    }

    if (
      accountStatus === AccountStatus.SUSPENDED ||
      accountStatus === AccountStatus.DELETED
    ) {
      throw new ForbiddenException('Your account is not active.');
    }

    const hasStaffRole = (user.roles ?? []).some((r) => STAFF_ROLES.has(r.role));
    if (hasStaffRole || accountStatus === AccountStatus.ACTIVE) {
      return true;
    }

    // Strip query string and NestJS global prefix (/api/v1) before matching
    const rawUrl = request.originalUrl || request.url || '';
    const pathOnly = rawUrl
      .split('?')[0]
      .replace(/^\/api\/v\d+(?=\/|$)/i, '');

    // Allow own profile read/update/education onboarding while pending approval
    if (
      pathOnly === `/profiles/${user.id}` ||
      pathOnly.startsWith(`/profiles/${user.id}/`)
    ) {
      return true;
    }

    const isAllowed = ALLOWED_PATH_PREFIXES.some(
      (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`),
    );

    if (isAllowed) {
      return true;
    }

    throw new ForbiddenException(
      'Your account is pending admin approval. Complete your verification and wait for approval to access internal workspace data.',
    );
  }
}

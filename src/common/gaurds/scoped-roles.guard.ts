 import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RoleType, ScopeType } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuthUser } from '../decorators/current-user.decorator.js';
import { ROLES_METADATA_KEY, RoleRequirement } from '../decorators/roles.decorator.js';

@Injectable()
export class ScopedRolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const requirement = this.reflector.getAllAndOverride<RoleRequirement | undefined>(
      ROLES_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requirement) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: AuthUser;
      params?: Record<string, string>;
      body?: Record<string, unknown>;
    }>();

    const user = request.user;
    if (!user) {
      throw new ForbiddenException('Authentication required.');
    }

    // SUPER_ADMIN has platform-wide access
    const isSuperAdmin = user.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
    if (isSuperAdmin) {
      return true;
    }

    // No scope restriction -> only check role presence
    if (!requirement.scopeType || requirement.scopeType === ScopeType.PLATFORM) {
      const hasRole = user.roles.some((r) => requirement.roles.includes(r.role));
      if (!hasRole) {
        throw new ForbiddenException('Insufficient permissions.');
      }
      return true;
    }

    const paramKey = requirement.scopeParam ?? 'id';
    const targetScopeId =
      request.params?.[paramKey] ??
      (typeof request.body?.[paramKey] === 'string' ? (request.body[paramKey] as string) : undefined);

    if (!targetScopeId) {
      throw new ForbiddenException(`Missing scope identifier: ${paramKey}`);
    }

    // Direct scope match (e.g. ORG_ADMIN for orgId, COLLEGE_ADMIN for collegeId)
    const hasDirectAccess = user.roles.some(
      (r) =>
        requirement.roles.includes(r.role) &&
        r.scopeType === requirement.scopeType &&
        r.scopeId === targetScopeId,
    );
    if (hasDirectAccess) {
      return true;
    }

    // Hierarchical fallback: ORG_ADMIN can manage colleges belonging to their organization
    if (requirement.scopeType === ScopeType.COLLEGE) {
      const orgAdminIds = user.roles
        .filter((r) => r.role === RoleType.ORG_ADMIN && r.scopeType === ScopeType.ORGANIZATION && r.scopeId)
        .map((r) => r.scopeId as string);

      if (orgAdminIds.length > 0) {
        const college = await this.prisma.college.findFirst({
          where: { id: targetScopeId, organizationId: { in: orgAdminIds } },
          select: { id: true },
        });
        if (college) {
          return true;
        }
      }
    }

    throw new ForbiddenException('You do not have permission for this institution.');
  }
}

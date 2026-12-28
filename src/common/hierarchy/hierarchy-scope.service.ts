import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  RoleType,
  ScopeType,
  VerificationStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../decorators/current-user.decorator.js';
import { SystemConfigService } from './system-config.service.js';

export interface ApprovedEduScope {
  collegeId: string;
  organizationId: string | null;
  departmentId: string | null;
  batchId: string | null;
}

export interface HierarchyViewerContext {
  userId: string | null;
  isSuperAdmin: boolean;
  /** Organizations where the actor holds ORG_ADMIN */
  adminOrgIds: Set<string>;
  /** Colleges where the actor directly holds COLLEGE_ADMIN */
  directCollegeAdminIds: Set<string>;
  /** Colleges belonging to organizations where the actor holds ORG_ADMIN */
  orgManagedCollegeIds: Set<string>;
  /** directCollegeAdminIds U orgManagedCollegeIds (excludes MODERATOR) */
  adminCollegeIds: Set<string>;
  /** Colleges where the actor holds MODERATOR */
  moderatorCollegeIds: Set<string>;
  /** adminCollegeIds U moderatorCollegeIds */
  staffCollegeIds: Set<string>;
  /** Organizations the actor administers or belongs to via staff/approved education */
  memberOrgIds: Set<string>;
  /** Colleges the actor administers, moderates, or belongs to via approved education */
  memberCollegeIds: Set<string>;
  /** Verified education records with college/department/batch context */
  approvedEduRecords: ApprovedEduScope[];
}

export interface EffectiveCollegeSettings {
  canModeratorVerifyEducation: boolean;
  canModeratorPublishEvents: boolean;
  canModeratorPublishOfficial: boolean;
  requirePreModerationPosts: boolean;
  allowExternalJobs: boolean;
  allowExternalAds: boolean;
}

export const DEFAULT_COLLEGE_SETTINGS: EffectiveCollegeSettings = {
  canModeratorVerifyEducation: false,
  canModeratorPublishEvents: true,
  canModeratorPublishOfficial: false,
  requirePreModerationPosts: false,
  allowExternalJobs: true,
  allowExternalAds: true,
};

@Injectable()
export class HierarchyScopeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async buildViewerContext(viewer: AuthUser | null): Promise<HierarchyViewerContext> {
    if (!viewer) {
      return {
        userId: null,
        isSuperAdmin: false,
        adminOrgIds: new Set(),
        directCollegeAdminIds: new Set(),
        orgManagedCollegeIds: new Set(),
        adminCollegeIds: new Set(),
        moderatorCollegeIds: new Set(),
        staffCollegeIds: new Set(),
        memberOrgIds: new Set(),
        memberCollegeIds: new Set(),
        approvedEduRecords: [],
      };
    }

    const isSuperAdmin = viewer.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );

    const adminOrgIds = new Set(
      viewer.roles
        .filter(
          (r) =>
            r.role === RoleType.ORG_ADMIN &&
            r.scopeType === ScopeType.ORGANIZATION &&
            r.scopeId,
        )
        .map((r) => r.scopeId as string),
    );

    const directCollegeAdminIds = new Set(
      viewer.roles
        .filter(
          (r) =>
            r.role === RoleType.COLLEGE_ADMIN &&
            r.scopeType === ScopeType.COLLEGE &&
            r.scopeId,
        )
        .map((r) => r.scopeId as string),
    );

    const moderatorCollegeIds = new Set(
      viewer.roles
        .filter(
          (r) =>
            r.role === RoleType.MODERATOR &&
            r.scopeType === ScopeType.COLLEGE &&
            r.scopeId,
        )
        .map((r) => r.scopeId as string),
    );

    const directStaffIds = [
      ...new Set([...directCollegeAdminIds, ...moderatorCollegeIds]),
    ];

    const [eduRows, orgColleges, directStaffColleges] = await Promise.all([
      this.prisma.educationRecord.findMany({
        where: { userId: viewer.id, verificationStatus: VerificationStatus.APPROVED },
        select: {
          collegeId: true,
          departmentId: true,
          batchId: true,
          college: { select: { organizationId: true } },
        },
      }),
      adminOrgIds.size > 0
        ? this.prisma.college.findMany({
            where: { organizationId: { in: [...adminOrgIds] } },
            select: { id: true },
          })
        : Promise.resolve([] as { id: string }[]),
      directStaffIds.length > 0
        ? this.prisma.college.findMany({
            where: { id: { in: directStaffIds } },
            select: { organizationId: true },
          })
        : Promise.resolve([] as { organizationId: string | null }[]),
    ]);

    const orgManagedCollegeIds = new Set(orgColleges.map((c) => c.id));
    const adminCollegeIds = new Set([
      ...directCollegeAdminIds,
      ...orgManagedCollegeIds,
    ]);
    const staffCollegeIds = new Set([
      ...adminCollegeIds,
      ...moderatorCollegeIds,
    ]);

    const memberOrgIds = new Set<string>(adminOrgIds);
    const memberCollegeIds = new Set<string>(staffCollegeIds);

    for (const c of directStaffColleges) {
      if (c.organizationId) {
        memberOrgIds.add(c.organizationId);
      }
    }

    const approvedEduRecords: ApprovedEduScope[] = eduRows.map((row) => {
      memberCollegeIds.add(row.collegeId);
      if (row.college.organizationId) {
        memberOrgIds.add(row.college.organizationId);
      }
      return {
        collegeId: row.collegeId,
        organizationId: row.college.organizationId,
        departmentId: row.departmentId,
        batchId: row.batchId,
      };
    });

    return {
      userId: viewer.id,
      isSuperAdmin,
      adminOrgIds,
      directCollegeAdminIds,
      orgManagedCollegeIds,
      adminCollegeIds,
      moderatorCollegeIds,
      staffCollegeIds,
      memberOrgIds,
      memberCollegeIds,
      approvedEduRecords,
    };
  }

  async getCollegeSettings(collegeId: string): Promise<EffectiveCollegeSettings> {
    const row = await this.prisma.collegeSettings.findUnique({
      where: { collegeId },
      select: {
        canModeratorVerifyEducation: true,
        canModeratorPublishEvents: true,
        canModeratorPublishOfficial: true,
        requirePreModerationPosts: true,
        allowExternalJobs: true,
        allowExternalAds: true,
      },
    });
    return row ?? { ...DEFAULT_COLLEGE_SETTINGS };
  }

  async getCollegeSettingsMap(
    collegeIds: string[],
  ): Promise<Map<string, EffectiveCollegeSettings>> {
    const map = new Map<string, EffectiveCollegeSettings>();
    if (collegeIds.length === 0) return map;

    const rows = await this.prisma.collegeSettings.findMany({
      where: { collegeId: { in: collegeIds } },
    });
    const rowMap = new Map(rows.map((r) => [r.collegeId, r] as const));

    for (const id of collegeIds) {
      const r = rowMap.get(id);
      map.set(
        id,
        r
          ? {
              canModeratorVerifyEducation: r.canModeratorVerifyEducation,
              canModeratorPublishEvents: r.canModeratorPublishEvents,
              canModeratorPublishOfficial: r.canModeratorPublishOfficial,
              requirePreModerationPosts: r.requirePreModerationPosts,
              allowExternalJobs: r.allowExternalJobs,
              allowExternalAds: r.allowExternalAds,
            }
          : { ...DEFAULT_COLLEGE_SETTINGS },
      );
    }
    return map;
  }

  /**
   * True when SINGLE_COLLEGE mode is active and actor is COLLEGE_ADMIN of the default college
   * (or SUPER_ADMIN). Unblocks single-college deployments without SUPER_ADMIN intervention.
   */
  async isSingleCollegeTopAdmin(ctx: HierarchyViewerContext): Promise<boolean> {
    if (ctx.isSuperAdmin) return true;
    if (!this.systemConfig.isSingleCollegeMode()) return false;
    const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
    return Boolean(defaultCollegeId && ctx.adminCollegeIds.has(defaultCollegeId));
  }

  canManageOrg(ctx: HierarchyViewerContext, organizationId: string): boolean {
    return ctx.isSuperAdmin || ctx.adminOrgIds.has(organizationId);
  }

  async canManageCollege(actor: AuthUser, collegeId: string): Promise<boolean> {
    const ctx = await this.buildViewerContext(actor);
    return ctx.isSuperAdmin || ctx.adminCollegeIds.has(collegeId);
  }

  async assertCanManageCollege(actor: AuthUser, collegeId: string): Promise<void> {
    const college = await this.prisma.college.findUnique({
      where: { id: collegeId },
      select: { id: true },
    });
    if (!college) {
      throw new NotFoundException('College not found.');
    }
    const allowed = await this.canManageCollege(actor, collegeId);
    if (!allowed) {
      throw new ForbiddenException(
        'Only College Admin, parent Organization Admin, or Super Admin can perform this action.',
      );
    }
  }

  async canStaffCollege(actor: AuthUser, collegeId: string): Promise<boolean> {
    const ctx = await this.buildViewerContext(actor);
    return ctx.isSuperAdmin || ctx.staffCollegeIds.has(collegeId);
  }

  async canVerifyCollege(actor: AuthUser, collegeId: string): Promise<boolean> {
    const ctx = await this.buildViewerContext(actor);
    if (ctx.isSuperAdmin) return true;

    const college = await this.prisma.college.findUnique({
      where: { id: collegeId },
      select: { organizationId: true },
    });
    if (!college || !college.organizationId) {
      return false;
    }
    return ctx.adminOrgIds.has(college.organizationId);
  }

  /**
   * Returns all collegeIds where the actor is allowed to verify STUDENT/ALUMNI education records.
   * Respects CollegeSettings.canModeratorVerifyEducation for MODERATOR role.
   */
  async getEducationVerifiableCollegeIds(
    ctx: HierarchyViewerContext,
  ): Promise<Set<string>> {
    const allowed = new Set<string>(ctx.adminCollegeIds);
    const modOnlyIds = [...ctx.moderatorCollegeIds].filter(
      (id) => !allowed.has(id),
    );
    if (modOnlyIds.length > 0) {
      const settingsMap = await this.getCollegeSettingsMap(modOnlyIds);
      for (const id of modOnlyIds) {
        if (settingsMap.get(id)?.canModeratorVerifyEducation) {
          allowed.add(id);
        }
      }
    }
    return allowed;
  }

  async canVerifyEducation(actor: AuthUser, collegeId: string): Promise<boolean> {
    const ctx = await this.buildViewerContext(actor);
    if (ctx.isSuperAdmin || ctx.adminCollegeIds.has(collegeId)) {
      return true;
    }
    if (ctx.moderatorCollegeIds.has(collegeId)) {
      const settings = await this.getCollegeSettings(collegeId);
      return settings.canModeratorVerifyEducation;
    }
    return false;
  }

  async canPublishEventsForColleges(
    ctx: HierarchyViewerContext,
    collegeIds: string[],
  ): Promise<boolean> {
    if (ctx.isSuperAdmin) return true;
    if (collegeIds.length === 0) return false;

    const settingsMap = await this.getCollegeSettingsMap(collegeIds);
    for (const collegeId of collegeIds) {
      if (ctx.adminCollegeIds.has(collegeId)) continue;
      if (
        ctx.moderatorCollegeIds.has(collegeId) &&
        settingsMap.get(collegeId)?.canModeratorPublishEvents
      ) {
        continue;
      }
      return false;
    }
    return true;
  }

  async canPublishOfficialPostForColleges(
    ctx: HierarchyViewerContext,
    collegeIds: string[],
  ): Promise<boolean> {
    if (ctx.isSuperAdmin) return true;
    if (collegeIds.length === 0) return false;

    const settingsMap = await this.getCollegeSettingsMap(collegeIds);
    for (const collegeId of collegeIds) {
      if (ctx.adminCollegeIds.has(collegeId)) continue;
      if (
        ctx.moderatorCollegeIds.has(collegeId) &&
        settingsMap.get(collegeId)?.canModeratorPublishOfficial
      ) {
        continue;
      }
      return false;
    }
    return true;
  }

  async canApproveRole(
    ctx: HierarchyViewerContext,
    requestedRole: RoleType,
    scopeType: ScopeType,
    scopeId: string | null,
  ): Promise<{ allowed: boolean; reason?: string }> {
    if (requestedRole === RoleType.SUPER_ADMIN) {
      return {
        allowed: false,
        reason: 'SUPER_ADMIN cannot be granted through role requests.',
      };
    }

    if (requestedRole === RoleType.ORG_ADMIN) {
      if (scopeType !== ScopeType.ORGANIZATION || !scopeId) {
        return {
          allowed: false,
          reason: 'ORG_ADMIN must be scoped to an ORGANIZATION.',
        };
      }
      return ctx.isSuperAdmin
        ? { allowed: true }
        : {
            allowed: false,
            reason: 'Only Super Admin can approve ORG_ADMIN requests.',
          };
    }

    if (requestedRole === RoleType.COLLEGE_ADMIN) {
      if (scopeType !== ScopeType.COLLEGE || !scopeId) {
        return {
          allowed: false,
          reason: 'COLLEGE_ADMIN must be scoped to a COLLEGE.',
        };
      }
      if (ctx.isSuperAdmin) {
        return { allowed: true };
      }
      const college = await this.prisma.college.findUnique({
        where: { id: scopeId },
        select: { organizationId: true },
      });
      if (college?.organizationId && ctx.adminOrgIds.has(college.organizationId)) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason:
          'Only parent Organization Admin (for affiliated colleges) or Super Admin can approve COLLEGE_ADMIN requests.',
      };
    }

    if (requestedRole === RoleType.MODERATOR) {
      if (scopeType !== ScopeType.COLLEGE || !scopeId) {
        return {
          allowed: false,
          reason: 'MODERATOR must be scoped to a COLLEGE.',
        };
      }
      if (ctx.isSuperAdmin || ctx.adminCollegeIds.has(scopeId)) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason:
          'Only College Admin, parent Organization Admin, or Super Admin can approve MODERATOR requests.',
      };
    }

    if (
      requestedRole === RoleType.RECRUITER ||
      requestedRole === RoleType.ADVERTISER
    ) {
      if (scopeType !== ScopeType.PLATFORM) {
        return {
          allowed: false,
          reason: `${requestedRole} must be scoped to PLATFORM.`,
        };
      }
      const isTopAdmin = await this.isSingleCollegeTopAdmin(ctx);
      return isTopAdmin
        ? { allowed: true }
        : {
            allowed: false,
            reason: `Only Super Admin (or College Admin in SINGLE_COLLEGE mode) can approve ${requestedRole} requests.`,
          };
    }

    return {
      allowed: false,
      reason: `Role ${requestedRole} is not eligible for upward role-request approval.`,
    };
  }

  async getApprovableRoleRequestFilter(
    ctx: HierarchyViewerContext,
  ): Promise<Prisma.RoleRequestWhereInput | null> {
    if (ctx.isSuperAdmin) {
      return {};
    }

    const orClauses: Prisma.RoleRequestWhereInput[] = [];

    if (ctx.orgManagedCollegeIds.size > 0) {
      orClauses.push({
        scopeType: ScopeType.COLLEGE,
        scopeId: { in: [...ctx.orgManagedCollegeIds] },
        requestedRole: { in: [RoleType.COLLEGE_ADMIN, RoleType.MODERATOR] },
      });
    }

    if (ctx.directCollegeAdminIds.size > 0) {
      orClauses.push({
        scopeType: ScopeType.COLLEGE,
        scopeId: { in: [...ctx.directCollegeAdminIds] },
        requestedRole: RoleType.MODERATOR,
      });
    }

    // In SINGLE_COLLEGE mode, default college's COLLEGE_ADMIN also approves RECRUITER & ADVERTISER requests
    if (await this.isSingleCollegeTopAdmin(ctx)) {
      orClauses.push({
        scopeType: ScopeType.PLATFORM,
        requestedRole: { in: [RoleType.RECRUITER, RoleType.ADVERTISER] },
      });
    }

    return orClauses.length > 0 ? { OR: orClauses } : null;
  }

  assertNotSelfAction(
    targetUserId: string,
    actorUserId: string,
    message = 'You cannot approve or modify your own request.',
  ): void {
    if (targetUserId === actorUserId) {
      throw new ForbiddenException(message);
    }
  }
}

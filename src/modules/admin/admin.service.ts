import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  EventStatus,
  ModerationStatus,
  NotificationType,
  Prisma,
  RegistrationStatus,
  RoleType,
  ScopeType,
  VerificationStatus,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { HierarchyScopeService } from '../../common/hierarchy/hierarchy-scope.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  ActOnReportDto,
  AdminAuditLogsQueryDto,
  AdminListInstitutionsQueryDto,
  AdminListReportsQueryDto,
  AdminListUsersQueryDto,
  UpdateUserStatusDto,
} from './dto/admin.dto.js';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
    private readonly notificationsService: NotificationsService,
  ) {}

  // ==================== DASHBOARDS ====================

  async getSuperAdminDashboard() {
    const now = new Date();

    const [
      totalUsers,
      activeUsers,
      suspendedUsers,
      pendingVerificationUsers,
      alumniRoleCount,
      studentRoleCount,
      recruiterRoleCount,
      advertiserRoleCount,
      totalOrganizations,
      verifiedOrganizations,
      pendingOrganizations,
      totalColleges,
      verifiedColleges,
      pendingColleges,
      pendingEducationVerifications,
      approvedEducationVerifications,
      totalPosts,
      approvedPosts,
      flaggedPosts,
      removedPosts,
      totalEvents,
      publishedEvents,
      upcomingEvents,
      completedEvents,
      cancelledEvents,
      activeEventRegistrations,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { accountStatus: AccountStatus.ACTIVE } }),
      this.prisma.user.count({ where: { accountStatus: AccountStatus.SUSPENDED } }),
      this.prisma.user.count({ where: { accountStatus: AccountStatus.PENDING_VERIFICATION } }),
      this.prisma.userRole.count({ where: { role: RoleType.ALUMNI } }),
      this.prisma.userRole.count({ where: { role: RoleType.STUDENT } }),
      this.prisma.userRole.count({ where: { role: RoleType.RECRUITER } }),
      this.prisma.userRole.count({ where: { role: RoleType.ADVERTISER } }),
      this.prisma.organization.count(),
      this.prisma.organization.count({ where: { verificationStatus: VerificationStatus.APPROVED } }),
      this.prisma.organization.count({ where: { verificationStatus: VerificationStatus.PENDING } }),
      this.prisma.college.count(),
      this.prisma.college.count({ where: { verificationStatus: VerificationStatus.APPROVED } }),
      this.prisma.college.count({ where: { verificationStatus: VerificationStatus.PENDING } }),
      this.prisma.educationRecord.count({ where: { verificationStatus: VerificationStatus.PENDING } }),
      this.prisma.educationRecord.count({ where: { verificationStatus: VerificationStatus.APPROVED } }),
      this.prisma.post.count(),
      this.prisma.post.count({ where: { moderationStatus: ModerationStatus.APPROVED } }),
      this.prisma.post.count({ where: { moderationStatus: ModerationStatus.FLAGGED } }),
      this.prisma.post.count({ where: { moderationStatus: ModerationStatus.REMOVED } }),
      this.prisma.event.count(),
      this.prisma.event.count({ where: { status: EventStatus.PUBLISHED } }),
      this.prisma.event.count({
        where: { status: EventStatus.PUBLISHED, endDatetime: { gte: now } },
      }),
      this.prisma.event.count({ where: { status: EventStatus.COMPLETED } }),
      this.prisma.event.count({ where: { status: EventStatus.CANCELLED } }),
      this.prisma.eventRegistration.count({
        where: { status: { in: [RegistrationStatus.REGISTERED, RegistrationStatus.ATTENDED] } },
      }),
    ]);

    return {
      users: {
        total: totalUsers,
        active: activeUsers,
        suspended: suspendedUsers,
        pendingVerification: pendingVerificationUsers,
      },
      roles: {
        alumni: alumniRoleCount,
        students: studentRoleCount,
        recruiters: recruiterRoleCount,
        advertisers: advertiserRoleCount,
      },
      organizations: {
        total: totalOrganizations,
        verified: verifiedOrganizations,
        pending: pendingOrganizations,
      },
      colleges: {
        total: totalColleges,
        verified: verifiedColleges,
        pending: pendingColleges,
      },
      educationVerifications: {
        pending: pendingEducationVerifications,
        approved: approvedEducationVerifications,
      },
      posts: {
        total: totalPosts,
        approved: approvedPosts,
        flagged: flaggedPosts,
        removed: removedPosts,
      },
      events: {
        total: totalEvents,
        published: publishedEvents,
        upcoming: upcomingEvents,
        completed: completedEvents,
        cancelled: cancelledEvents,
        activeRegistrations: activeEventRegistrations,
      },
    };
  }

  async getOrganizationDashboard(organizationId: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, slug: true, type: true, verificationStatus: true },
    });

    if (!org) {
      throw new NotFoundException('Organization not found.');
    }

    const orgColleges = await this.prisma.college.findMany({
      where: { organizationId },
      select: { id: true, verificationStatus: true },
    });
    const collegeIds = orgColleges.map((c) => c.id);
    const now = new Date();

    const postScopeWhere: Prisma.PostWhereInput = {
      OR: [
        { organizationId },
        ...(collegeIds.length > 0
          ? [{ targets: { some: { collegeId: { in: collegeIds } } } }]
          : []),
      ],
    };

    const eventScopeWhere: Prisma.EventWhereInput = {
      OR: [
        { organizationId },
        ...(collegeIds.length > 0
          ? [{ targets: { some: { collegeId: { in: collegeIds } } } }]
          : []),
      ],
    };

    const [
      verifiedAlumniRecords,
      verifiedStudentRecords,
      pendingEducationVerifications,
      totalPosts,
      flaggedPosts,
      upcomingEvents,
      completedEvents,
    ] = await Promise.all([
      collegeIds.length > 0
        ? this.prisma.educationRecord.count({
            where: {
              collegeId: { in: collegeIds },
              verificationStatus: VerificationStatus.APPROVED,
              isCurrentStudent: false,
            },
          })
        : Promise.resolve(0),
      collegeIds.length > 0
        ? this.prisma.educationRecord.count({
            where: {
              collegeId: { in: collegeIds },
              verificationStatus: VerificationStatus.APPROVED,
              isCurrentStudent: true,
            },
          })
        : Promise.resolve(0),
      collegeIds.length > 0
        ? this.prisma.educationRecord.count({
            where: {
              collegeId: { in: collegeIds },
              verificationStatus: VerificationStatus.PENDING,
            },
          })
        : Promise.resolve(0),
      this.prisma.post.count({ where: postScopeWhere }),
      this.prisma.post.count({
        where: { AND: [postScopeWhere, { moderationStatus: ModerationStatus.FLAGGED }] },
      }),
      this.prisma.event.count({
        where: {
          AND: [
            eventScopeWhere,
            { status: EventStatus.PUBLISHED, endDatetime: { gte: now } },
          ],
        },
      }),
      this.prisma.event.count({
        where: { AND: [eventScopeWhere, { status: EventStatus.COMPLETED }] },
      }),
    ]);

    return {
      organization: org,
      colleges: {
        total: orgColleges.length,
        verified: orgColleges.filter((c) => c.verificationStatus === VerificationStatus.APPROVED)
          .length,
        pending: orgColleges.filter((c) => c.verificationStatus === VerificationStatus.PENDING)
          .length,
      },
      members: {
        verifiedAlumniRecords,
        verifiedStudentRecords,
        pendingEducationVerifications,
      },
      posts: { total: totalPosts, flagged: flaggedPosts },
      events: { upcoming: upcomingEvents, completed: completedEvents },
    };
  }

  async getCollegeDashboard(collegeId: string) {
    const college = await this.prisma.college.findUnique({
      where: { id: collegeId },
      select: {
        id: true,
        name: true,
        slug: true,
        organizationId: true,
        verificationStatus: true,
        _count: { select: { departments: true, courses: true, batches: true } },
      },
    });

    if (!college) {
      throw new NotFoundException('College not found.');
    }

    const now = new Date();
    const postScopeWhere: Prisma.PostWhereInput = {
      targets: { some: { collegeId } },
    };
    const eventScopeWhere: Prisma.EventWhereInput = {
      targets: { some: { collegeId } },
    };

    const [
      verifiedAlumniRecords,
      verifiedStudentRecords,
      pendingEducationVerifications,
      totalTargetedPosts,
      flaggedTargetedPosts,
      upcomingEvents,
      completedEvents,
      activeEventRegistrations,
    ] = await Promise.all([
      this.prisma.educationRecord.count({
        where: {
          collegeId,
          verificationStatus: VerificationStatus.APPROVED,
          isCurrentStudent: false,
        },
      }),
      this.prisma.educationRecord.count({
        where: {
          collegeId,
          verificationStatus: VerificationStatus.APPROVED,
          isCurrentStudent: true,
        },
      }),
      this.prisma.educationRecord.count({
        where: { collegeId, verificationStatus: VerificationStatus.PENDING },
      }),
      this.prisma.post.count({ where: postScopeWhere }),
      this.prisma.post.count({
        where: { AND: [postScopeWhere, { moderationStatus: ModerationStatus.FLAGGED }] },
      }),
      this.prisma.event.count({
        where: {
          AND: [
            eventScopeWhere,
            { status: EventStatus.PUBLISHED, endDatetime: { gte: now } },
          ],
        },
      }),
      this.prisma.event.count({
        where: { AND: [eventScopeWhere, { status: EventStatus.COMPLETED }] },
      }),
      this.prisma.eventRegistration.count({
        where: {
          event: eventScopeWhere,
          status: { in: [RegistrationStatus.REGISTERED, RegistrationStatus.ATTENDED] },
        },
      }),
    ]);

    return {
      college: {
        id: college.id,
        name: college.name,
        slug: college.slug,
        organizationId: college.organizationId,
        verificationStatus: college.verificationStatus,
      },
      structure: college._count,
      members: {
        verifiedAlumniRecords,
        verifiedStudentRecords,
        pendingEducationVerifications,
      },
      posts: { total: totalTargetedPosts, flagged: flaggedTargetedPosts },
      events: {
        upcoming: upcomingEvents,
        completed: completedEvents,
        activeRegistrations: activeEventRegistrations,
      },
    };
  }

  // ==================== USER MANAGEMENT (SUPER ADMIN / SINGLE-COLLEGE TOP ADMIN) ====================

  async listUsers(query: AdminListUsersQueryDto, actor: AuthUser) {
    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    if (!isTopAdmin) {
      throw new ForbiddenException(
        'Only Super Admin (or College Admin in SINGLE_COLLEGE mode) can list user accounts.',
      );
    }

    const { page, limit, search, accountStatus, role } = query;
    const where: Prisma.UserWhereInput = {
      ...(accountStatus ? { accountStatus } : {}),
      ...(role ? { roles: { some: { role } } } : {}),
      ...(search
        ? {
            OR: [
              { fullName: { contains: search.trim(), mode: 'insensitive' } },
              { email: { contains: search.trim(), mode: 'insensitive' } },
              { mobileNumber: { contains: search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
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
          educationRecords: {
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              collegeId: true,
              enrollmentNumber: true,
              verificationStatus: true,
              isCurrentStudent: true,
              college: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async updateUserStatus(
    targetUserId: string,
    dto: UpdateUserStatusDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    if (targetUserId === actor.id) {
      throw new BadRequestException('You cannot change your own account status.');
    }

    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    if (!isTopAdmin) {
      throw new ForbiddenException(
        'Only Super Admin (or College Admin in SINGLE_COLLEGE mode) can manage user account statuses.',
      );
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        email: true,
        accountStatus: true,
        roles: { select: { role: true, scopeType: true } },
      },
    });

    if (!target) {
      throw new NotFoundException('User not found.');
    }

    const targetRoles = new Set(target.roles.map((r) => r.role));
    const targetIsSuperAdmin = target.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
    if (targetIsSuperAdmin && dto.status !== AccountStatus.ACTIVE) {
      throw new ForbiddenException('Cannot suspend or delete a platform Super Admin account.');
    }

    if (
      !ctx.isSuperAdmin &&
      (targetRoles.has(RoleType.SUPER_ADMIN) ||
        targetRoles.has(RoleType.ORG_ADMIN) ||
        targetRoles.has(RoleType.COLLEGE_ADMIN))
    ) {
      throw new ForbiddenException(
        'College Admin cannot modify another administrator account status.',
      );
    }

    const isStudentOrAlumni =
      targetRoles.has(RoleType.STUDENT) || targetRoles.has(RoleType.ALUMNI);
    const defaultCollegeId =
      dto.status === AccountStatus.ACTIVE &&
      this.systemConfig.isSingleCollegeMode() &&
      isStudentOrAlumni
        ? await this.systemConfig.getDefaultCollegeId()
        : null;

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.user.update({
        where: { id: targetUserId },
        data: { accountStatus: dto.status },
        select: {
          id: true,
          fullName: true,
          email: true,
          accountStatus: true,
          updatedAt: true,
        },
      });

      // In SINGLE_COLLEGE mode, activating a STUDENT/ALUMNI also approves their default college claim
      if (defaultCollegeId) {
        const pendingEdu = await tx.educationRecord.findFirst({
          where: {
            userId: targetUserId,
            collegeId: defaultCollegeId,
            verificationStatus: {
              in: [
                VerificationStatus.PENDING,
                VerificationStatus.CLARIFICATION_REQUIRED,
              ],
            },
          },
          select: { id: true },
        });

        if (pendingEdu) {
          await tx.educationRecord.update({
            where: { id: pendingEdu.id },
            data: {
              verificationStatus: VerificationStatus.APPROVED,
              reviewedById: actor.id,
              reviewedAt: new Date(),
              remarks: dto.remarks?.trim() ?? null,
            },
          });
        } else {
          const alreadyApproved = await tx.educationRecord.findFirst({
            where: {
              userId: targetUserId,
              collegeId: defaultCollegeId,
              verificationStatus: VerificationStatus.APPROVED,
            },
            select: { id: true },
          });
          if (!alreadyApproved) {
            await tx.educationRecord.create({
              data: {
                userId: targetUserId,
                collegeId: defaultCollegeId,
                isCurrentStudent: targetRoles.has(RoleType.STUDENT),
                verificationStatus: VerificationStatus.APPROVED,
                reviewedById: actor.id,
                reviewedAt: new Date(),
                remarks: dto.remarks?.trim() ?? null,
              },
            });
          }
        }
      }

      if (dto.status === AccountStatus.SUSPENDED || dto.status === AccountStatus.DELETED) {
        await tx.userSession.updateMany({
          where: { userId: targetUserId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      return saved;
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `USER_STATUS_${dto.status}`,
      entityType: 'User',
      entityId: targetUserId,
      metadata: {
        previousStatus: target.accountStatus,
        newStatus: dto.status,
        remarks: dto.remarks ?? null,
      },
      ipAddress,
    });

    if (
      target.accountStatus === AccountStatus.PENDING_VERIFICATION &&
      dto.status === AccountStatus.ACTIVE
    ) {
      void this.notificationsService
        .enqueueInApp({
          userId: targetUserId,
          type: NotificationType.SYSTEM,
          title: 'Account approved',
          body: 'Your account has been approved by an administrator. Welcome to the community!',
          data: { accountStatus: dto.status },
        })
        .catch(() => undefined);
    }

    return updated;
  }

  // ==================== PENDING INSTITUTIONS ====================

  async listPendingOrganizations(query: AdminListInstitutionsQueryDto) {
    const { page, limit, search, status } = query;
    const where: Prisma.OrganizationWhereInput = {
      verificationStatus: status ?? VerificationStatus.PENDING,
      ...(search ? { name: { contains: search.trim(), mode: 'insensitive' } } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.organization.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'asc' },
        include: {
          ownerUser: { select: { id: true, fullName: true, email: true } },
          _count: { select: { colleges: true } },
        },
      }),
      this.prisma.organization.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listPendingColleges(query: AdminListInstitutionsQueryDto, actor: AuthUser) {
    const { page, limit, search, status } = query;
    const ctx = await this.hierarchyScope.buildViewerContext(actor);

    if (!ctx.isSuperAdmin && ctx.adminOrgIds.size === 0) {
      return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }

    const where: Prisma.CollegeWhereInput = {
      verificationStatus: status ?? VerificationStatus.PENDING,
      ...(!ctx.isSuperAdmin
        ? { organizationId: { in: [...ctx.adminOrgIds] } }
        : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search.trim(), mode: 'insensitive' } },
              { city: { contains: search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.college.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'asc' },
        include: {
          organization: { select: { id: true, name: true, slug: true, type: true } },
        },
      }),
      this.prisma.college.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ==================== CONTENT MODERATION / REPORT QUEUE ====================

  async listReports(query: AdminListReportsQueryDto, actor: AuthUser) {
    const { page, limit, status } = query;
    const { isSuperAdmin, adminOrgIds, adminCollegeIds } = await this.getAdminScopes(actor);

    const statusFilter: Prisma.PostWhereInput = status
      ? { moderationStatus: status }
      : { moderationStatus: { in: [ModerationStatus.FLAGGED, ModerationStatus.PENDING] } };

    let where: Prisma.PostWhereInput = statusFilter;

    if (!isSuperAdmin) {
      const scopeOr: Prisma.PostWhereInput[] = [];
      if (adminOrgIds.length > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: { in: adminOrgIds },
        });
      }
      if (adminCollegeIds.length > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: { some: { collegeId: { in: adminCollegeIds } } },
        });
      }
      if (scopeOr.length === 0) {
        return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
      }
      where = { AND: [statusFilter, { OR: scopeOr }] };
    }

    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: {
          author: {
            select: {
              id: true,
              fullName: true,
              profile: { select: { profileImageUrl: true } },
            },
          },
          organization: { select: { id: true, name: true, slug: true } },
          targets: {
            include: { college: { select: { id: true, name: true, slug: true } } },
          },
        },
      }),
      this.prisma.post.count({ where }),
    ]);

    const postIds = posts.map((p) => p.id);
    const reportLogs =
      postIds.length > 0
        ? await this.prisma.auditLog.findMany({
            where: {
              action: 'POST_REPORTED',
              entityType: 'Post',
              entityId: { in: postIds },
            },
            orderBy: { createdAt: 'desc' },
            include: {
              actor: { select: { id: true, fullName: true } },
            },
          })
        : [];

    const reportsByPostId = new Map<
      string,
      { id: string; reportedAt: Date; reporter: { id: string; fullName: string }; metadata: unknown }[]
    >();
    for (const log of reportLogs) {
      if (!log.entityId) continue;
      const list = reportsByPostId.get(log.entityId) ?? [];
      list.push({
        id: log.id,
        reportedAt: log.createdAt,
        reporter: log.actor,
        metadata: log.metadata,
      });
      reportsByPostId.set(log.entityId, list);
    }

    return {
      items: posts.map((post) => {
        const reports = reportsByPostId.get(post.id) ?? [];
        return {
          post,
          reportCount: reports.length,
          reports,
        };
      }),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async actOnReport(
    postId: string,
    dto: ActOnReportDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const { isSuperAdmin, adminOrgIds, adminCollegeIds } = await this.getAdminScopes(actor);
    const canModerate =
      isSuperAdmin ||
      (post.visibilityScope === VisibilityScope.ORGANIZATION &&
        post.organizationId &&
        adminOrgIds.includes(post.organizationId)) ||
      (post.visibilityScope === VisibilityScope.SELECTED_COLLEGES &&
        post.targets.some((t) => adminCollegeIds.includes(t.collegeId)));

    if (!canModerate) {
      throw new ForbiddenException('You do not have moderation authority over this post.');
    }

    const updated = await this.prisma.post.update({
      where: { id: postId },
      data: { moderationStatus: dto.status },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `POST_MODERATED_${dto.status}`,
      entityType: 'Post',
      entityId: postId,
      metadata: {
        previousStatus: post.moderationStatus,
        newStatus: dto.status,
        remarks: dto.remarks ?? null,
      },
      ipAddress,
    });

    return updated;
  }

  // ==================== AUDIT LOGS (SUPER ADMIN) ====================

  async listAuditLogs(query: AdminAuditLogsQueryDto) {
    const { page, limit, search, action, entityType, entityId, actorUserId } = query;
    const where: Prisma.AuditLogWhereInput = {
      ...(action ? { action: { contains: action.trim(), mode: 'insensitive' } } : {}),
      ...(entityType ? { entityType: { equals: entityType.trim(), mode: 'insensitive' } } : {}),
      ...(entityId ? { entityId } : {}),
      ...(actorUserId ? { actorUserId } : {}),
      ...(search
        ? {
            OR: [
              { action: { contains: search.trim(), mode: 'insensitive' } },
              { entityType: { contains: search.trim(), mode: 'insensitive' } },
              { actor: { fullName: { contains: search.trim(), mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          actor: { select: { id: true, fullName: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ==================== HELPERS ====================

  private async getAdminScopes(actor: AuthUser) {
    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    return {
      isSuperAdmin: ctx.isSuperAdmin,
      adminOrgIds: [...ctx.adminOrgIds],
      adminCollegeIds: [...ctx.staffCollegeIds],
    };
  }
}

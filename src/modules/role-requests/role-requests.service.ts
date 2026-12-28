import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  NotificationType,
  Prisma,
  RoleType,
  ScopeType,
  VerificationStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { HierarchyScopeService } from '../../common/hierarchy/hierarchy-scope.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  CreateRoleRequestDto,
  ListMyRoleRequestsQueryDto,
  ResubmitRoleRequestDto,
  ReviewRoleRequestDto,
  RoleRequestQueueQueryDto,
} from './dto/role-request.dto.js';

const REQUEST_INCLUDE = {
  user: {
    select: {
      id: true,
      fullName: true,
      email: true,
      profile: { select: { headline: true, profileImageUrl: true } },
    },
  },
  reviewedBy: {
    select: { id: true, fullName: true, email: true },
  },
} satisfies Prisma.RoleRequestInclude;

type RequestWithRelations = Prisma.RoleRequestGetPayload<{
  include: typeof REQUEST_INCLUDE;
}>;

@Injectable()
export class RoleRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async createRequest(
    dto: CreateRoleRequestDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const isSingleMode = this.systemConfig.isSingleCollegeMode();

    if (dto.requestedRole === RoleType.ORG_ADMIN && isSingleMode) {
      throw new ForbiddenException(
        'ORG_ADMIN role requests are disabled in SINGLE_COLLEGE mode.',
      );
    }

    const expectedScopeType =
      dto.requestedRole === RoleType.ORG_ADMIN
        ? ScopeType.ORGANIZATION
        : dto.requestedRole === RoleType.RECRUITER ||
            dto.requestedRole === RoleType.ADVERTISER
          ? ScopeType.PLATFORM
          : ScopeType.COLLEGE;

    const scopeType = dto.scopeType ?? expectedScopeType;
    if (scopeType !== expectedScopeType) {
      throw new BadRequestException(
        `Role ${dto.requestedRole} requires scopeType ${expectedScopeType}.`,
      );
    }

    let scopeId = scopeType === ScopeType.PLATFORM ? null : (dto.scopeId ?? null);
    if (!scopeId && scopeType === ScopeType.COLLEGE && isSingleMode) {
      scopeId = await this.systemConfig.getDefaultCollegeId();
    }
    if (scopeType !== ScopeType.PLATFORM && !scopeId) {
      throw new BadRequestException(
        `scopeId is required for ${scopeType}-scoped role requests.`,
      );
    }

    let scopeName = 'AlumniDiary Platform';
    let parentOrganizationId: string | null = null;

    if (scopeType === ScopeType.COLLEGE && scopeId) {
      const college = await this.prisma.college.findUnique({
        where: { id: scopeId },
        select: { id: true, name: true, organizationId: true },
      });
      if (!college) {
        throw new BadRequestException('Target college not found.');
      }
      scopeName = college.name;
      parentOrganizationId = college.organizationId;
    } else if (scopeType === ScopeType.ORGANIZATION && scopeId) {
      const org = await this.prisma.organization.findUnique({
        where: { id: scopeId },
        select: { id: true, name: true },
      });
      if (!org) {
        throw new BadRequestException('Target organization not found.');
      }
      scopeName = org.name;
    }

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM users WHERE id = ${actor.id}::uuid FOR UPDATE
      `;

      const existingRole = await tx.userRole.findFirst({
        where: {
          userId: actor.id,
          role: dto.requestedRole,
          scopeType,
          scopeId,
        },
        select: { id: true },
      });
      if (existingRole) {
        throw new ConflictException(
          `You already hold the ${dto.requestedRole} role for this ${scopeType.toLowerCase()}.`,
        );
      }

      const openRequest = await tx.roleRequest.findFirst({
        where: {
          userId: actor.id,
          requestedRole: dto.requestedRole,
          scopeType,
          scopeId,
          status: {
            in: [
              VerificationStatus.PENDING,
              VerificationStatus.CLARIFICATION_REQUIRED,
            ],
          },
        },
        select: { id: true, status: true },
      });
      if (openRequest) {
        throw new ConflictException(
          `You already have an open role request (${openRequest.status}) for this role and scope.`,
        );
      }

      return tx.roleRequest.create({
        data: {
          userId: actor.id,
          requestedRole: dto.requestedRole,
          scopeType,
          scopeId,
          status: VerificationStatus.PENDING,
          note: dto.note?.trim() ?? null,
          documentUrl: dto.documentUrl ?? null,
        },
        include: REQUEST_INCLUDE,
      });
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'ROLE_REQUEST_CREATED',
      entityType: 'RoleRequest',
      entityId: created.id,
      metadata: {
        requestedRole: dto.requestedRole,
        scopeType,
        scopeId,
        scopeName,
      },
      ipAddress,
    });

    void this.notifyApprovers(
      created.id,
      actor,
      dto.requestedRole,
      scopeType,
      scopeId,
      scopeName,
      parentOrganizationId,
    ).catch(() => undefined);

    const [hydrated] = await this.hydrateScopeNames([created]);
    return hydrated;
  }

  async listMyRequests(query: ListMyRoleRequestsQueryDto, actor: AuthUser) {
    const { page, limit, status } = query;
    const where: Prisma.RoleRequestWhereInput = {
      userId: actor.id,
      ...(status ? { status } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.roleRequest.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: REQUEST_INCLUDE,
      }),
      this.prisma.roleRequest.count({ where }),
    ]);

    const items = await this.hydrateScopeNames(rows);
    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async resubmitRequest(
    requestId: string,
    dto: ResubmitRoleRequestDto,
    actor: AuthUser,
  ) {
    const existing = await this.prisma.roleRequest.findUnique({
      where: { id: requestId },
    });
    if (!existing) {
      throw new NotFoundException('Role request not found.');
    }
    if (existing.userId !== actor.id) {
      throw new ForbiddenException('You can only resubmit your own request.');
    }
    if (existing.status !== VerificationStatus.CLARIFICATION_REQUIRED) {
      throw new BadRequestException(
        'Only requests marked CLARIFICATION_REQUIRED can be resubmitted.',
      );
    }

    const updated = await this.prisma.roleRequest.update({
      where: { id: requestId },
      data: {
        status: VerificationStatus.PENDING,
        note: dto.note !== undefined ? dto.note?.trim() ?? null : existing.note,
        documentUrl:
          dto.documentUrl !== undefined ? dto.documentUrl : existing.documentUrl,
        remarks: null,
        reviewedById: null,
        reviewedAt: null,
      },
      include: REQUEST_INCLUDE,
    });

    const [hydrated] = await this.hydrateScopeNames([updated]);
    return hydrated;
  }

  async cancelRequest(requestId: string, actor: AuthUser) {
    const existing = await this.prisma.roleRequest.findUnique({
      where: { id: requestId },
    });
    if (!existing) {
      throw new NotFoundException('Role request not found.');
    }
    if (existing.userId !== actor.id) {
      throw new ForbiddenException('You can only cancel your own request.');
    }
    if (
      existing.status !== VerificationStatus.PENDING &&
      existing.status !== VerificationStatus.CLARIFICATION_REQUIRED
    ) {
      throw new BadRequestException(
        `Cannot cancel a request with status ${existing.status}.`,
      );
    }

    await this.prisma.roleRequest.delete({ where: { id: requestId } });
    return { deleted: true, id: requestId };
  }

  async listQueue(query: RoleRequestQueueQueryDto, actor: AuthUser) {
    const { page, limit, search, status, requestedRole, scopeType, scopeId } =
      query;
    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    const scopeFilter = await this.hierarchyScope.getApprovableRoleRequestFilter(ctx);

    if (!scopeFilter) {
      return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }

    const where: Prisma.RoleRequestWhereInput = {
      AND: [
        scopeFilter,
        { status: status ?? VerificationStatus.PENDING },
        ...(requestedRole ? [{ requestedRole }] : []),
        ...(scopeType ? [{ scopeType }] : []),
        ...(scopeId ? [{ scopeId }] : []),
        ...(search
          ? [
              {
                OR: [
                  {
                    user: {
                      fullName: {
                        contains: search.trim(),
                        mode: 'insensitive' as const,
                      },
                    },
                  },
                  {
                    user: {
                      email: {
                        contains: search.trim(),
                        mode: 'insensitive' as const,
                      },
                    },
                  },
                ],
              },
            ]
          : []),
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.roleRequest.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'asc' },
        include: REQUEST_INCLUDE,
      }),
      this.prisma.roleRequest.count({ where }),
    ]);

    const items = await this.hydrateScopeNames(rows);
    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async reviewRequest(
    requestId: string,
    dto: ReviewRoleRequestDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.roleRequest.findUnique({
      where: { id: requestId },
    });
    if (!existing) {
      throw new NotFoundException('Role request not found.');
    }

    this.hierarchyScope.assertNotSelfAction(
      existing.userId,
      actor.id,
      'You cannot review your own role request.',
    );

    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    const approval = await this.hierarchyScope.canApproveRole(
      ctx,
      existing.requestedRole,
      existing.scopeType,
      existing.scopeId,
    );
    if (!approval.allowed) {
      throw new ForbiddenException(
        approval.reason ?? 'You do not have authority to review this role request.',
      );
    }

    if (
      (dto.status === VerificationStatus.REJECTED ||
        dto.status === VerificationStatus.CLARIFICATION_REQUIRED) &&
      !dto.remarks?.trim()
    ) {
      throw new BadRequestException(
        'remarks is required when rejecting or requesting clarification.',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.roleRequest.updateMany({
        where: {
          id: requestId,
          status: VerificationStatus.PENDING,
        },
        data: {
          status: dto.status,
          reviewedById: actor.id,
          reviewedAt: new Date(),
          remarks: dto.remarks?.trim() ?? null,
        },
      });

      if (claimed.count !== 1) {
        throw new ConflictException(
          'This request has already been processed or is not in PENDING status.',
        );
      }

      if (dto.status === VerificationStatus.APPROVED) {
        const existingRole = await tx.userRole.findFirst({
          where: {
            userId: existing.userId,
            role: existing.requestedRole,
            scopeType: existing.scopeType,
            scopeId: existing.scopeId,
          },
          select: { id: true },
        });

        if (!existingRole) {
          await tx.userRole.create({
            data: {
              userId: existing.userId,
              role: existing.requestedRole,
              scopeType: existing.scopeType,
              scopeId: existing.scopeId,
            },
          });
        }

        // Also unlock pending account so newly approved staff/recruiter/advertiser can sign in immediately
        await tx.user.updateMany({
          where: {
            id: existing.userId,
            accountStatus: AccountStatus.PENDING_VERIFICATION,
          },
          data: { accountStatus: AccountStatus.ACTIVE },
        });
      }

      return tx.roleRequest.findUniqueOrThrow({
        where: { id: requestId },
        include: REQUEST_INCLUDE,
      });
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `ROLE_REQUEST_${dto.status}`,
      entityType: 'RoleRequest',
      entityId: requestId,
      metadata: {
        targetUserId: existing.userId,
        requestedRole: existing.requestedRole,
        scopeType: existing.scopeType,
        scopeId: existing.scopeId,
        remarks: dto.remarks?.trim() ?? null,
      },
      ipAddress,
    });

    void this.notificationsService
      .enqueueInApp({
        userId: existing.userId,
        type: NotificationType.SYSTEM,
        title:
          dto.status === VerificationStatus.APPROVED
            ? `${existing.requestedRole} request approved`
            : `Update on your ${existing.requestedRole} request`,
        body:
          dto.status === VerificationStatus.APPROVED
            ? `You have been granted the ${existing.requestedRole} role.`
            : `Status: ${dto.status}. ${dto.remarks?.trim() ?? ''}`.trim(),
        data: {
          roleRequestId: requestId,
          requestedRole: existing.requestedRole,
          scopeType: existing.scopeType,
          scopeId: existing.scopeId,
          status: dto.status,
        },
      })
      .catch(() => undefined);

    const [hydrated] = await this.hydrateScopeNames([updated]);
    return hydrated;
  }

  private async notifyApprovers(
    requestId: string,
    requester: AuthUser,
    requestedRole: RoleType,
    scopeType: ScopeType,
    scopeId: string | null,
    scopeName: string,
    parentOrganizationId: string | null,
  ) {
    let approverIds: string[] = [];

    if (
      requestedRole === RoleType.MODERATOR &&
      scopeType === ScopeType.COLLEGE &&
      scopeId
    ) {
      const collegeAdmins = await this.prisma.userRole.findMany({
        where: {
          role: RoleType.COLLEGE_ADMIN,
          scopeType: ScopeType.COLLEGE,
          scopeId,
        },
        select: { userId: true },
      });
      approverIds = collegeAdmins.map((r) => r.userId);
    }

    if (
      approverIds.length === 0 &&
      scopeType === ScopeType.COLLEGE &&
      parentOrganizationId &&
      (requestedRole === RoleType.COLLEGE_ADMIN ||
        requestedRole === RoleType.MODERATOR)
    ) {
      const orgAdmins = await this.prisma.userRole.findMany({
        where: {
          role: RoleType.ORG_ADMIN,
          scopeType: ScopeType.ORGANIZATION,
          scopeId: parentOrganizationId,
        },
        select: { userId: true },
      });
      approverIds = orgAdmins.map((r) => r.userId);
    }

    if (
      scopeType === ScopeType.PLATFORM &&
      (requestedRole === RoleType.RECRUITER ||
        requestedRole === RoleType.ADVERTISER) &&
      this.systemConfig.isSingleCollegeMode()
    ) {
      const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
      if (defaultCollegeId) {
        const defaultCollegeAdmins = await this.prisma.userRole.findMany({
          where: {
            role: RoleType.COLLEGE_ADMIN,
            scopeType: ScopeType.COLLEGE,
            scopeId: defaultCollegeId,
          },
          select: { userId: true },
        });
        approverIds = [
          ...approverIds,
          ...defaultCollegeAdmins.map((r) => r.userId),
        ];
      }
    }

    if (approverIds.length === 0) {
      const superAdmins = await this.prisma.userRole.findMany({
        where: {
          role: RoleType.SUPER_ADMIN,
          scopeType: ScopeType.PLATFORM,
        },
        select: { userId: true },
      });
      approverIds = superAdmins.map((r) => r.userId);
    }

    const uniqueIds = [...new Set(approverIds)].filter(
      (id) => id !== requester.id,
    );
    await Promise.all(
      uniqueIds.map((userId) =>
        this.notificationsService.enqueueInApp({
          userId,
          type: NotificationType.SYSTEM,
          title: `New ${requestedRole} approval request`,
          body: `${requester.fullName} requested ${requestedRole} access for ${scopeName}.`,
          data: { roleRequestId: requestId, requestedRole, scopeType, scopeId },
        }),
      ),
    );
  }

  private async hydrateScopeNames(rows: RequestWithRelations[]) {
    if (rows.length === 0) return [];

    const collegeIds = [
      ...new Set(
        rows
          .filter((r) => r.scopeType === ScopeType.COLLEGE && r.scopeId)
          .map((r) => r.scopeId as string),
      ),
    ];
    const orgIds = [
      ...new Set(
        rows
          .filter((r) => r.scopeType === ScopeType.ORGANIZATION && r.scopeId)
          .map((r) => r.scopeId as string),
      ),
    ];

    const [colleges, orgs] = await Promise.all([
      collegeIds.length > 0
        ? this.prisma.college.findMany({
            where: { id: { in: collegeIds } },
            select: { id: true, name: true, slug: true },
          })
        : Promise.resolve([] as { id: string; name: string; slug: string }[]),
      orgIds.length > 0
        ? this.prisma.organization.findMany({
            where: { id: { in: orgIds } },
            select: { id: true, name: true, slug: true },
          })
        : Promise.resolve([] as { id: string; name: string; slug: string }[]),
    ]);

    const collegeMap = new Map(colleges.map((c) => [c.id, c] as const));
    const orgMap = new Map(orgs.map((o) => [o.id, o] as const));

    return rows.map((row) => ({
      ...row,
      scope:
        row.scopeType === ScopeType.COLLEGE && row.scopeId
          ? (collegeMap.get(row.scopeId) ?? null)
          : row.scopeType === ScopeType.ORGANIZATION && row.scopeId
            ? (orgMap.get(row.scopeId) ?? null)
            : row.scopeType === ScopeType.PLATFORM
              ? { id: 'platform', name: 'Platform-wide', slug: 'platform' }
              : null,
    }));
  }
}

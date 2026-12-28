import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  RoleType,
  ScopeType,
  VerificationStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { toSlug, withRandomSuffix } from '../../common/utils/slug.util.js';
import {
  AssignOrgAdminDto,
  CreateOrganizationDto,
  ListOrganizationsQueryDto,
  UpdateOrganizationDto,
  VerifyOrganizationDto,
} from './dto/organization.dto.js';

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async create(dto: CreateOrganizationDto, actor: AuthUser, ipAddress?: string) {
    const isSuperAdmin = actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );

    if (this.systemConfig.isSingleCollegeMode() && !isSuperAdmin) {
      throw new ForbiddenException(
        'Organization registration is disabled in SINGLE_COLLEGE mode.',
      );
    }

    let slug = toSlug(dto.name);
    const slugExists = await this.prisma.organization.findUnique({ where: { slug }, select: { id: true } });
    if (slugExists) {
      slug = withRandomSuffix(slug);
    }

    const verificationStatus = isSuperAdmin
      ? VerificationStatus.APPROVED
      : VerificationStatus.PENDING;

    const org = await this.prisma.$transaction(async (tx) => {
      const created = await tx.organization.create({
        data: {
          name: dto.name.trim(),
          slug,
          type: dto.type,
          website: dto.website ?? null,
          logoUrl: dto.logoUrl ?? null,
          description: dto.description ?? null,
          ownerUserId: actor.id,
          verificationStatus,
        },
      });

      // If auto-approved by Super Admin, assign ORG_ADMIN immediately
      if (verificationStatus === VerificationStatus.APPROVED) {
        await tx.userRole.create({
          data: {
            userId: actor.id,
            role: RoleType.ORG_ADMIN,
            scopeType: ScopeType.ORGANIZATION,
            scopeId: created.id,
          },
        });
      }

      return created;
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'ORGANIZATION_CREATED',
      entityType: 'Organization',
      entityId: org.id,
      metadata: { name: org.name, type: org.type, verificationStatus },
      ipAddress,
    });

    return org;
  }

  async findAll(query: ListOrganizationsQueryDto) {
    const { page, limit, search, type } = query;
    const where: Prisma.OrganizationWhereInput = {
      verificationStatus: VerificationStatus.APPROVED,
      ...(type ? { type } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.organization.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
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

  async findOne(id: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id },
      include: {
        colleges: {
          where: { verificationStatus: VerificationStatus.APPROVED },
          select: {
            id: true,
            name: true,
            slug: true,
            city: true,
            state: true,
            logoUrl: true,
          },
        },
      },
    });

    if (!org) {
      throw new NotFoundException('Organization not found.');
    }
    return org;
  }

  async update(id: string, dto: UpdateOrganizationDto, actorId: string, ipAddress?: string) {
    const updated = await this.prisma.organization.update({
      where: { id },
      data: {
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.type ? { type: dto.type } : {}),
        ...(dto.website !== undefined ? { website: dto.website } : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
      },
    });

    await this.auditService.log({
      actorUserId: actorId,
      action: 'ORGANIZATION_UPDATED',
      entityType: 'Organization',
      entityId: id,
      metadata: { updatedFields: Object.keys(dto) },
      ipAddress,
    });

    return updated;
  }

  async verify(id: string, dto: VerifyOrganizationDto, actorId: string, ipAddress?: string) {
    const org = await this.prisma.organization.findUnique({ where: { id } });
    if (!org) {
      throw new NotFoundException('Organization not found.');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.organization.update({
        where: { id },
        data: {
          verificationStatus: dto.status,
          reviewedById: actorId,
          reviewedAt: new Date(),
          rejectionReason:
            dto.status === VerificationStatus.APPROVED
              ? null
              : (dto.remarks?.trim() ?? null),
        },
      });

      if (dto.status === VerificationStatus.APPROVED && org.ownerUserId) {
        const existingRole = await tx.userRole.findFirst({
          where: {
            userId: org.ownerUserId,
            role: RoleType.ORG_ADMIN,
            scopeType: ScopeType.ORGANIZATION,
            scopeId: org.id,
          },
        });
        if (!existingRole) {
          await tx.userRole.create({
            data: {
              userId: org.ownerUserId,
              role: RoleType.ORG_ADMIN,
              scopeType: ScopeType.ORGANIZATION,
              scopeId: org.id,
            },
          });
        }
      }

      return saved;
    });

    await this.auditService.log({
      actorUserId: actorId,
      action: `ORGANIZATION_${dto.status}`,
      entityType: 'Organization',
      entityId: id,
      metadata: { status: dto.status, remarks: dto.remarks ?? null },
      ipAddress,
    });

    return updated;
  }

  async assignAdmin(orgId: string, dto: AssignOrgAdminDto, actorId: string, ipAddress?: string) {
    const [org, targetUser] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: orgId }, select: { id: true } }),
      this.prisma.user.findUnique({ where: { id: dto.userId }, select: { id: true, email: true } }),
    ]);

    if (!org) throw new NotFoundException('Organization not found.');
    if (!targetUser) throw new NotFoundException('Target user not found.');

    const existing = await this.prisma.userRole.findFirst({
      where: {
        userId: dto.userId,
        role: RoleType.ORG_ADMIN,
        scopeType: ScopeType.ORGANIZATION,
        scopeId: orgId,
      },
    });

    if (existing) {
      throw new ConflictException('User is already an ORG_ADMIN for this organization.');
    }

    const assignment = await this.prisma.userRole.create({
      data: {
        userId: dto.userId,
        role: RoleType.ORG_ADMIN,
        scopeType: ScopeType.ORGANIZATION,
        scopeId: orgId,
      },
    });

    await this.auditService.log({
      actorUserId: actorId,
      action: 'ORG_ADMIN_ASSIGNED',
      entityType: 'Organization',
      entityId: orgId,
      metadata: { assignedUserId: dto.userId, email: targetUser.email },
      ipAddress,
    });

    return assignment;
  }
}
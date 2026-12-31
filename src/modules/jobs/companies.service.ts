import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CompanyRecruiterRole,
  CompanySize,
  JobStatus,
  NotificationType,
  Prisma,
  RoleType,
  ScopeType,
  VerificationStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { toSlug, withRandomSuffix } from '../../common/utils/slug.util.js';
import { HierarchyScopeService } from '../../common/hierarchy/hierarchy-scope.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  AddRecruiterDto,
  CreateCompanyDto,
  ListCompaniesQueryDto,
  ListPendingCompaniesQueryDto,
  UpdateCompanyDto,
  VerifyCompanyDto,
} from './dto/company.dto.js';

export interface CompanySummary {
  id: string;
  name: string;
  slug: string;
  industry: string | null;
  companySize: CompanySize | null;
  website: string | null;
  logoUrl: string | null;
  description: string | null;
  headquarters: string | null;
  verificationStatus: VerificationStatus;
  verifiedAt: Date | null;
  rejectionReason: string | null;
  openJobCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CompanyRecruiterView {
  id: string;
  companyId: string;
  userId: string;
  role: CompanyRecruiterRole;
  title: string | null;
  isActive: boolean;
  createdAt: Date;
  user: {
    id: string;
    fullName: string;
    email: string;
    profileImageUrl: string | null;
  };
}

@Injectable()
export class CompaniesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async createCompany(dto: CreateCompanyDto, actor: AuthUser, ipAddress?: string) {
    const isSuperAdmin = this.isSuperAdmin(actor);
    const isTopAdmin = await this.isTopAdmin(actor);

    if (!isTopAdmin) {
      const existingMembership = await this.prisma.companyRecruiter.findFirst({
        where: { userId: actor.id, isActive: true },
        select: { companyId: true },
      });
      if (existingMembership) {
        throw new ForbiddenException(
          'Your recruiter account is already linked to a confirmed company. You can only manage and post jobs for your assigned company.',
        );
      }
    }

    const slug = await this.generateUniqueSlug(dto.name);
    const status = isTopAdmin ? VerificationStatus.APPROVED : VerificationStatus.PENDING;

    const company = await this.prisma.$transaction(async (tx) => {
      const created = await tx.company.create({
        data: {
          name: dto.name.trim(),
          slug,
          industry: dto.industry?.trim() ?? null,
          companySize: dto.companySize ?? null,
          website: dto.website ?? null,
          logoUrl: dto.logoUrl ?? null,
          description: dto.description?.trim() ?? null,
          headquarters: dto.headquarters?.trim() ?? null,
          ownerUserId: actor.id,
          verificationStatus: status,
          verifiedAt: isTopAdmin ? new Date() : null,
          recruiters: {
            create: {
              userId: actor.id,
              role: CompanyRecruiterRole.OWNER,
              isActive: true,
            },
          },
        },
      });

      if (status === VerificationStatus.APPROVED && !isSuperAdmin) {
        await this.ensureRecruiterRole(tx, actor.id);
      }

      return created;
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'COMPANY_CREATED',
      entityType: 'Company',
      entityId: company.id,
      metadata: { name: company.name, slug: company.slug, verificationStatus: status },
      ipAddress,
    });

    if (status === VerificationStatus.PENDING) {
      void this.notifyCompanyApprovers(company.id, company.name, actor).catch(
        () => undefined,
      );
    }

    return company;
  }

  async listCompanies(
    query: ListCompaniesQueryDto,
    viewer: AuthUser | null = null,
  ): Promise<{
    items: CompanySummary[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    await this.systemConfig.assertPublicAccess('jobs', viewer, 'Companies & Jobs');

    const { page, limit, search, industry, companySize } = query;
    const where: Prisma.CompanyWhereInput = {
      verificationStatus: VerificationStatus.APPROVED,
      ...(industry ? { industry: { contains: industry.trim(), mode: 'insensitive' } } : {}),
      ...(companySize ? { companySize } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search.trim(), mode: 'insensitive' } },
              { industry: { contains: search.trim(), mode: 'insensitive' } },
              { headquarters: { contains: search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.company.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { name: 'asc' },
        include: {
          _count: {
            select: { jobs: { where: { status: JobStatus.OPEN } } },
          },
        },
      }),
      this.prisma.company.count({ where }),
    ]);

    return {
      items: rows.map((c) => this.mapSummary(c)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listPendingCompanies(
    query: ListPendingCompaniesQueryDto,
    actor: AuthUser,
  ) {
    const isTopAdmin = await this.isTopAdmin(actor);
    if (!isTopAdmin) {
      throw new ForbiddenException(
        'Only Super Admin (or College Admin in SINGLE_COLLEGE mode) can view pending companies.',
      );
    }

    const { page, limit, search, status } = query;
    const where: Prisma.CompanyWhereInput = {
      verificationStatus: status ?? VerificationStatus.PENDING,
      ...(search ? { name: { contains: search.trim(), mode: 'insensitive' } } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.company.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'asc' },
        include: {
          ownerUser: { select: { id: true, fullName: true, email: true } },
          _count: { select: { recruiters: true, jobs: true } },
        },
      }),
      this.prisma.company.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listMyCompanies(actor: AuthUser) {
    const verification = await this.prisma.accountVerification.findUnique({
      where: { userId: actor.id },
      select: { primaryRole: true, status: true },
    });

    if (
      verification?.primaryRole === RoleType.RECRUITER &&
      verification.status === VerificationStatus.APPROVED
    ) {
      await this.prisma.company.updateMany({
        where: {
          ownerUserId: actor.id,
          verificationStatus: VerificationStatus.PENDING,
        },
        data: {
          verificationStatus: VerificationStatus.APPROVED,
          verifiedAt: new Date(),
          rejectionReason: null,
        },
      });
    }

    const memberships = await this.prisma.companyRecruiter.findMany({
      where: { userId: actor.id, isActive: true },
      orderBy: { createdAt: 'desc' },
      include: {
        company: {
          include: {
            _count: {
              select: { jobs: { where: { status: JobStatus.OPEN } } },
            },
          },
        },
      },
    });

    return memberships.map((m) => ({
      myRole: m.role,
      myTitle: m.title,
      company: this.mapSummary(m.company),
    }));
  }

  async getCompanyById(companyId: string, viewer: AuthUser | null): Promise<CompanySummary> {
    await this.systemConfig.assertPublicAccess('jobs', viewer, 'Companies & Jobs');

    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: {
        _count: { select: { jobs: { where: { status: JobStatus.OPEN } } } },
      },
    });

    if (!company) throw new NotFoundException('Company not found.');
    await this.assertCanViewCompany(company, viewer);
    return this.mapSummary(company);
  }

  async getCompanyBySlug(slug: string, viewer: AuthUser | null): Promise<CompanySummary> {
    await this.systemConfig.assertPublicAccess('jobs', viewer, 'Companies & Jobs');

    const company = await this.prisma.company.findUnique({
      where: { slug: slug.trim().toLowerCase() },
      include: {
        _count: { select: { jobs: { where: { status: JobStatus.OPEN } } } },
      },
    });

    if (!company) throw new NotFoundException('Company not found.');
    await this.assertCanViewCompany(company, viewer);
    return this.mapSummary(company);
  }

  async updateCompany(
    companyId: string,
    dto: UpdateCompanyDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const company = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!company) throw new NotFoundException('Company not found.');

    await this.assertOwnerOrSuperAdmin(companyId, actor);

    const nextName = dto.name ? dto.name.trim() : company.name;
    const nextSlug =
      dto.name && nextName !== company.name && company.verificationStatus !== VerificationStatus.APPROVED
        ? await this.generateUniqueSlug(nextName)
        : company.slug;

    const updated = await this.prisma.company.update({
      where: { id: companyId },
      data: {
        name: nextName,
        slug: nextSlug,
        ...(dto.industry !== undefined ? { industry: dto.industry?.trim() ?? null } : {}),
        ...(dto.companySize !== undefined ? { companySize: dto.companySize } : {}),
        ...(dto.website !== undefined ? { website: dto.website } : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl } : {}),
        ...(dto.description !== undefined ? { description: dto.description?.trim() ?? null } : {}),
        ...(dto.headquarters !== undefined ? { headquarters: dto.headquarters?.trim() ?? null } : {}),
      },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'COMPANY_UPDATED',
      entityType: 'Company',
      entityId: companyId,
      metadata: { updatedFields: Object.keys(dto) },
      ipAddress,
    });

    return updated;
  }

  async verifyCompany(
    companyId: string,
    dto: VerifyCompanyDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const isTopAdmin = await this.isTopAdmin(actor);
    if (!isTopAdmin) {
      throw new ForbiddenException(
        'Only Super Admin (or College Admin in SINGLE_COLLEGE mode) can verify companies.',
      );
    }

    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: {
        recruiters: { where: { isActive: true }, select: { userId: true } },
      },
    });
    if (!company) throw new NotFoundException('Company not found.');

    if (
      (dto.status === VerificationStatus.REJECTED ||
        dto.status === VerificationStatus.CLARIFICATION_REQUIRED) &&
      !dto.rejectionReason?.trim()
    ) {
      throw new BadRequestException('rejectionReason is required for rejection or clarification.');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.company.update({
        where: { id: companyId },
        data: {
          verificationStatus: dto.status,
          verifiedAt: dto.status === VerificationStatus.APPROVED ? new Date() : company.verifiedAt,
          rejectionReason:
            dto.status === VerificationStatus.APPROVED ? null : dto.rejectionReason!.trim(),
        },
      });

      if (dto.status === VerificationStatus.APPROVED) {
        const userIds = new Set(company.recruiters.map((r) => r.userId));
        if (company.ownerUserId) userIds.add(company.ownerUserId);

        for (const userId of userIds) {
          await this.ensureRecruiterRole(tx, userId);
        }
      }

      return saved;
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `COMPANY_${dto.status}`,
      entityType: 'Company',
      entityId: companyId,
      metadata: { status: dto.status, rejectionReason: dto.rejectionReason ?? null },
      ipAddress,
    });

    if (company.ownerUserId) {
      void this.notificationsService
        .enqueueInApp({
          userId: company.ownerUserId,
          type: NotificationType.SYSTEM,
          title:
            dto.status === VerificationStatus.APPROVED
              ? 'Company profile verified'
              : 'Company verification update',
          body:
            dto.status === VerificationStatus.APPROVED
              ? `${company.name} is now verified. You can publish jobs on AlumniDiary.`
              : `${company.name} verification status: ${dto.status} (${dto.rejectionReason!.trim()}).`,
          data: { companyId: company.id, status: dto.status },
        })
        .catch(() => undefined);
    }

    return updated;
  }

  async listRecruiters(companyId: string, actor: AuthUser): Promise<CompanyRecruiterView[]> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true },
    });
    if (!company) throw new NotFoundException('Company not found.');

    const isMember = await this.isActiveRecruiter(companyId, actor.id);
    const isTopAdmin = await this.isTopAdmin(actor);
    if (!isMember && !isTopAdmin) {
      throw new ForbiddenException('You do not have access to this company team.');
    }

    const rows = await this.prisma.companyRecruiter.findMany({
      where: { companyId, isActive: true },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
            profile: { select: { profileImageUrl: true } },
          },
        },
      },
    });

    return rows.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      userId: r.userId,
      role: r.role,
      title: r.title,
      isActive: r.isActive,
      createdAt: r.createdAt,
      user: {
        id: r.user.id,
        fullName: r.user.fullName,
        email: r.user.email,
        profileImageUrl: r.user.profile?.profileImageUrl ?? null,
      },
    }));
  }

  async addRecruiter(
    companyId: string,
    dto: AddRecruiterDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    if (!dto.userId && !dto.email?.trim()) {
      throw new BadRequestException('Provide either email or userId to add a teammate.');
    }

    const [company, targetUser] = await Promise.all([
      this.prisma.company.findUnique({ where: { id: companyId } }),
      dto.userId
        ? this.prisma.user.findUnique({
            where: { id: dto.userId },
            select: { id: true, email: true },
          })
        : this.prisma.user.findUnique({
            where: { email: dto.email!.trim().toLowerCase() },
            select: { id: true, email: true },
          }),
    ]);

    if (!company) throw new NotFoundException('Company not found.');
    if (!targetUser) {
      throw new NotFoundException(
        dto.email
          ? `No registered user found with email ${dto.email.trim().toLowerCase()}.`
          : 'Target user not found.',
      );
    }

    const targetUserId = targetUser.id;
    await this.assertOwnerOrSuperAdmin(companyId, actor);

    const existing = await this.prisma.companyRecruiter.findUnique({
      where: { companyId_userId: { companyId, userId: targetUserId } },
    });

    if (existing?.isActive) {
      throw new ConflictException('User is already an active member of this company team.');
    }

    const role = dto.role ?? CompanyRecruiterRole.RECRUITER;

    const member = await this.prisma.$transaction(async (tx) => {
      const saved = existing
        ? await tx.companyRecruiter.update({
            where: { id: existing.id },
            data: { role, title: dto.title?.trim() ?? null, isActive: true },
          })
        : await tx.companyRecruiter.create({
            data: {
              companyId,
              userId: targetUserId,
              role,
              title: dto.title?.trim() ?? null,
              isActive: true,
            },
          });

      if (company.verificationStatus === VerificationStatus.APPROVED) {
        await this.ensureRecruiterRole(tx, targetUserId);
      }

      return saved;
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'COMPANY_RECRUITER_ADDED',
      entityType: 'Company',
      entityId: companyId,
      metadata: { targetUserId, email: targetUser.email, role },
      ipAddress,
    });

    return member;
  }

  async removeRecruiter(
    companyId: string,
    targetUserId: string,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    await this.assertOwnerOrSuperAdmin(companyId, actor);

    const existing = await this.prisma.companyRecruiter.findUnique({
      where: { companyId_userId: { companyId, userId: targetUserId } },
    });
    if (!existing || !existing.isActive) {
      throw new NotFoundException('Active recruiter membership not found.');
    }

    if (existing.role === CompanyRecruiterRole.OWNER) {
      const activeOwners = await this.prisma.companyRecruiter.count({
        where: { companyId, role: CompanyRecruiterRole.OWNER, isActive: true },
      });
      if (activeOwners <= 1) {
        throw new BadRequestException('Cannot remove the last active company owner.');
      }
    }

    await this.prisma.companyRecruiter.update({
      where: { id: existing.id },
      data: { isActive: false },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'COMPANY_RECRUITER_REMOVED',
      entityType: 'Company',
      entityId: companyId,
      metadata: { removedUserId: targetUserId },
      ipAddress,
    });

    return { removed: true, companyId, userId: targetUserId };
  }

  // ==================== SHARED HELPERS ====================

  async isActiveRecruiter(companyId: string, userId: string): Promise<boolean> {
    const member = await this.prisma.companyRecruiter.findUnique({
      where: { companyId_userId: { companyId, userId } },
      select: { isActive: true },
    });
    return Boolean(member?.isActive);
  }

  async getUserActiveCompanyIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.companyRecruiter.findMany({
      where: { userId, isActive: true },
      select: { companyId: true },
    });
    return rows.map((r) => r.companyId);
  }

  private async assertOwnerOrSuperAdmin(companyId: string, actor: AuthUser) {
    if (await this.isTopAdmin(actor)) return;

    const member = await this.prisma.companyRecruiter.findUnique({
      where: { companyId_userId: { companyId, userId: actor.id } },
      select: { role: true, isActive: true },
    });

    if (!member?.isActive || member.role !== CompanyRecruiterRole.OWNER) {
      throw new ForbiddenException(
        'Only company owners or authorized administrators can perform this action.',
      );
    }
  }

  private async assertCanViewCompany(
    company: { id: string; verificationStatus: VerificationStatus },
    viewer: AuthUser | null,
  ) {
    if (company.verificationStatus === VerificationStatus.APPROVED) return;
    if (!viewer) throw new NotFoundException('Company not found.');
    if (await this.isTopAdmin(viewer)) return;

    const isMember = await this.isActiveRecruiter(company.id, viewer.id);
    if (!isMember) throw new NotFoundException('Company not found.');
  }

  private async isTopAdmin(actor: AuthUser): Promise<boolean> {
    if (this.isSuperAdmin(actor)) return true;
    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    return this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
  }

  private async notifyCompanyApprovers(
    companyId: string,
    companyName: string,
    actor: AuthUser,
  ) {
    const approverIds: string[] = [];

    if (this.systemConfig.isSingleCollegeMode()) {
      const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
      if (defaultCollegeId) {
        const collegeAdmins = await this.prisma.userRole.findMany({
          where: {
            role: RoleType.COLLEGE_ADMIN,
            scopeType: ScopeType.COLLEGE,
            scopeId: defaultCollegeId,
          },
          select: { userId: true },
        });
        approverIds.push(...collegeAdmins.map((r) => r.userId));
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
      approverIds.push(...superAdmins.map((r) => r.userId));
    }

    const uniqueIds = [...new Set(approverIds)].filter((id) => id !== actor.id);
    await Promise.all(
      uniqueIds.map((userId) =>
        this.notificationsService.enqueueInApp({
          userId,
          type: NotificationType.SYSTEM,
          title: 'New company awaiting verification',
          body: `${actor.fullName} submitted "${companyName}" for verification.`,
          data: { companyId, status: VerificationStatus.PENDING },
        }),
      ),
    );
  }

  private async ensureRecruiterRole(tx: Prisma.TransactionClient, userId: string) {
    const existing = await tx.userRole.findFirst({
      where: {
        userId,
        role: RoleType.RECRUITER,
        scopeType: ScopeType.PLATFORM,
        scopeId: null,
      },
      select: { id: true },
    });

    if (!existing) {
      await tx.userRole.create({
        data: {
          userId,
          role: RoleType.RECRUITER,
          scopeType: ScopeType.PLATFORM,
          scopeId: null,
        },
      });
    }
  }

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }

  private async generateUniqueSlug(name: string): Promise<string> {
    const base = toSlug(name).slice(0, 100);
    const exists = await this.prisma.company.findUnique({
      where: { slug: base },
      select: { id: true },
    });
    return exists ? withRandomSuffix(base) : base;
  }

  private mapSummary(
    c: {
      id: string;
      name: string;
      slug: string;
      industry: string | null;
      companySize: CompanySize | null;
      website: string | null;
      logoUrl: string | null;
      description: string | null;
      headquarters: string | null;
      verificationStatus: VerificationStatus;
      verifiedAt: Date | null;
      rejectionReason: string | null;
      createdAt: Date;
      updatedAt: Date;
      _count: { jobs: number };
    },
  ): CompanySummary {
    return {
      id: c.id,
      name: c.name,
      slug: c.slug,
      industry: c.industry,
      companySize: c.companySize,
      website: c.website,
      logoUrl: c.logoUrl,
      description: c.description,
      headquarters: c.headquarters,
      verificationStatus: c.verificationStatus,
      verifiedAt: c.verifiedAt,
      rejectionReason: c.rejectionReason,
      openJobCount: c._count.jobs,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }
}

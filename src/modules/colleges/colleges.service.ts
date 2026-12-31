import {
  BadRequestException,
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
import { HierarchyScopeService } from '../../common/hierarchy/hierarchy-scope.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { toSlug, withRandomSuffix } from '../../common/utils/slug.util.js';
import {
  AssignCollegeAdminDto,
  CreateBatchDto,
  CreateCollegeDto,
  CreateCourseDto,
  CreateDepartmentDto,
  ListCollegesQueryDto,
  UpdateCollegeDto,
  UpdateCollegeSettingsDto,
  VerifyCollegeDto,
} from './dto/college.dto.js';

@Injectable()
export class CollegesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async create(dto: CreateCollegeDto, actor: AuthUser, ipAddress?: string) {
    const isSuperAdmin = actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );

    if (this.systemConfig.isSingleCollegeMode() && !isSuperAdmin) {
      throw new ForbiddenException(
        'New college registration is disabled in SINGLE_COLLEGE mode.',
      );
    }

    if (dto.organizationId) {
      const org = await this.prisma.organization.findUnique({
        where: { id: dto.organizationId },
        select: { id: true },
      });
      if (!org) {
        throw new BadRequestException('Parent organization not found.');
      }
    }

    const isParentOrgAdmin = Boolean(
      dto.organizationId &&
        actor.roles.some(
          (r) =>
            r.role === RoleType.ORG_ADMIN &&
            r.scopeType === ScopeType.ORGANIZATION &&
            r.scopeId === dto.organizationId,
        ),
    );

    const autoApproved = isSuperAdmin || isParentOrgAdmin;
    const verificationStatus = autoApproved
      ? VerificationStatus.APPROVED
      : VerificationStatus.PENDING;

    let slug = toSlug(dto.name);
    const slugExists = await this.prisma.college.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (slugExists) {
      slug = withRandomSuffix(slug);
    }

    const college = await this.prisma.$transaction(async (tx) => {
      const created = await tx.college.create({
        data: {
          name: dto.name.trim(),
          slug,
          organizationId: dto.organizationId ?? null,
          ownerUserId: actor.id,
          reviewedById: autoApproved ? actor.id : null,
          reviewedAt: autoApproved ? new Date() : null,
          institutionType: dto.institutionType ?? null,
          establishmentYear: dto.establishmentYear ?? null,
          website: dto.website ?? null,
          logoUrl: dto.logoUrl ?? null,
          coverImageUrl: dto.coverImageUrl ?? null,
          description: dto.description ?? null,
          address: dto.address ?? null,
          city: dto.city ?? null,
          state: dto.state ?? null,
          country: dto.country ?? 'India',
          verificationStatus,
          settings: { create: {} },
        },
      });

      return created;
    });

    this.systemConfig.invalidateCache();

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'COLLEGE_CREATED',
      entityType: 'College',
      entityId: college.id,
      metadata: {
        name: college.name,
        organizationId: college.organizationId,
        verificationStatus,
      },
      ipAddress,
    });

    return college;
  }

  async findAll(query: ListCollegesQueryDto, viewer: AuthUser | null = null) {
    await this.systemConfig.assertPublicAccess(
      'colleges',
      viewer,
      'Colleges Directory',
    );

    const { page, limit, search, organizationId, city, state } = query;

    const where: Prisma.CollegeWhereInput = {
      verificationStatus: VerificationStatus.APPROVED,
      ...(organizationId ? { organizationId } : {}),
      ...(city ? { city: { contains: city, mode: 'insensitive' } } : {}),
      ...(state ? { state: { contains: state, mode: 'insensitive' } } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { city: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.college.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { name: 'asc' },
        include: {
          organization: { select: { id: true, name: true, slug: true, type: true } },
          _count: { select: { departments: true, courses: true, batches: true } },
        },
      }),
      this.prisma.college.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: string, viewer: AuthUser | null = null) {
    await this.systemConfig.assertPublicAccess(
      'colleges',
      viewer,
      'Colleges Directory',
    );

    const college = await this.prisma.college.findUnique({
      where: { id },
      include: {
        organization: { select: { id: true, name: true, slug: true, type: true } },
        departments: { orderBy: { name: 'asc' } },
        courses: { orderBy: { name: 'asc' } },
        batches: { orderBy: { graduationYear: 'desc' } },
      },
    });

    if (!college) {
      throw new NotFoundException('College not found.');
    }
    return college;
  }

  async update(id: string, dto: UpdateCollegeDto, actorId: string, ipAddress?: string) {
    const updated = await this.prisma.college.update({
      where: { id },
      data: {
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.organizationId !== undefined ? { organizationId: dto.organizationId } : {}),
        ...(dto.institutionType !== undefined ? { institutionType: dto.institutionType } : {}),
        ...(dto.establishmentYear !== undefined ? { establishmentYear: dto.establishmentYear } : {}),
        ...(dto.website !== undefined ? { website: dto.website } : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl } : {}),
        ...(dto.coverImageUrl !== undefined ? { coverImageUrl: dto.coverImageUrl } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.address !== undefined ? { address: dto.address } : {}),
        ...(dto.city !== undefined ? { city: dto.city } : {}),
        ...(dto.state !== undefined ? { state: dto.state } : {}),
        ...(dto.country !== undefined ? { country: dto.country } : {}),
      },
    });

    await this.auditService.log({
      actorUserId: actorId,
      action: 'COLLEGE_UPDATED',
      entityType: 'College',
      entityId: id,
      metadata: { updatedFields: Object.keys(dto) },
      ipAddress,
    });

    return updated;
  }

  async verify(id: string, dto: VerifyCollegeDto, actor: AuthUser, ipAddress?: string) {
    const college = await this.prisma.college.findUnique({ where: { id } });
    if (!college) {
      throw new NotFoundException('College not found.');
    }

    const canVerify = await this.hierarchyScope.canVerifyCollege(actor, id);
    if (!canVerify) {
      throw new ForbiddenException(
        'Only parent Organization Admin (for affiliated colleges) or Super Admin can verify this college.',
      );
    }

    const isSuperAdmin = actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
    if (college.ownerUserId && college.ownerUserId === actor.id && !isSuperAdmin) {
      throw new ForbiddenException('You cannot verify a college that you submitted yourself.');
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

    const resolvedPrimaryAdminId = dto.primaryAdminUserId ?? college.ownerUserId ?? null;
    if (resolvedPrimaryAdminId) {
      const targetUser = await this.prisma.user.findUnique({
        where: { id: resolvedPrimaryAdminId },
        select: { id: true },
      });
      if (!targetUser) {
        throw new BadRequestException('Primary admin user not found.');
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.college.update({
        where: { id },
        data: {
          verificationStatus: dto.status,
          reviewedById: actor.id,
          reviewedAt: new Date(),
          rejectionReason:
            dto.status === VerificationStatus.APPROVED
              ? null
              : (dto.remarks?.trim() ?? null),
        },
      });

      if (dto.status === VerificationStatus.APPROVED && resolvedPrimaryAdminId) {
        const existingRole = await tx.userRole.findFirst({
          where: {
            userId: resolvedPrimaryAdminId,
            role: RoleType.COLLEGE_ADMIN,
            scopeType: ScopeType.COLLEGE,
            scopeId: id,
          },
        });
        if (!existingRole) {
          await tx.userRole.create({
            data: {
              userId: resolvedPrimaryAdminId,
              role: RoleType.COLLEGE_ADMIN,
              scopeType: ScopeType.COLLEGE,
              scopeId: id,
            },
          });
        }
      }

      return saved;
    });

    this.systemConfig.invalidateCache();

    await this.auditService.log({
      actorUserId: actor.id,
      action: `COLLEGE_${dto.status}`,
      entityType: 'College',
      entityId: id,
      metadata: {
        status: dto.status,
        primaryAdminUserId: resolvedPrimaryAdminId,
        remarks: dto.remarks ?? null,
      },
      ipAddress,
    });

    return updated;
  }

  async assignAdmin(
    collegeId: string,
    dto: AssignCollegeAdminDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const [college, targetUser] = await Promise.all([
      this.prisma.college.findUnique({
        where: { id: collegeId },
        select: { id: true, organizationId: true },
      }),
      this.prisma.user.findUnique({ where: { id: dto.userId }, select: { id: true, email: true } }),
    ]);

    if (!college) throw new NotFoundException('College not found.');
    if (!targetUser) throw new NotFoundException('Target user not found.');

    const role = dto.role as unknown as RoleType;
    const ctx = await this.hierarchyScope.buildViewerContext(actor);

    const approval = await this.hierarchyScope.canApproveRole(
      ctx,
      role,
      ScopeType.COLLEGE,
      collegeId,
    );
    if (!approval.allowed) {
      throw new ForbiddenException(
        approval.reason ??
          'Only parent Organization Admin or Super Admin can directly assign COLLEGE_ADMIN.',
      );
    }

    const existing = await this.prisma.userRole.findFirst({
      where: {
        userId: dto.userId,
        role,
        scopeType: ScopeType.COLLEGE,
        scopeId: collegeId,
      },
    });

    if (existing) {
      throw new ConflictException(`User already holds ${role} role for this college.`);
    }

    const assignment = await this.prisma.userRole.create({
      data: {
        userId: dto.userId,
        role,
        scopeType: ScopeType.COLLEGE,
        scopeId: collegeId,
      },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'COLLEGE_ROLE_ASSIGNED',
      entityType: 'College',
      entityId: collegeId,
      metadata: { assignedUserId: dto.userId, email: targetUser.email, role },
      ipAddress,
    });

    return assignment;
  }

  // ==================== COLLEGE SETTINGS (DELEGATION TOGGLES) ====================

  async getSettings(collegeId: string, actor: AuthUser) {
    const college = await this.prisma.college.findUnique({
      where: { id: collegeId },
      select: { id: true, name: true },
    });
    if (!college) throw new NotFoundException('College not found.');

    const canStaff = await this.hierarchyScope.canStaffCollege(actor, collegeId);
    if (!canStaff) {
      throw new ForbiddenException('You do not have access to this college settings.');
    }

    const settings = await this.hierarchyScope.getCollegeSettings(collegeId);
    return { collegeId, ...settings };
  }

  async updateSettings(
    collegeId: string,
    dto: UpdateCollegeSettingsDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    await this.hierarchyScope.assertCanManageCollege(actor, collegeId);

    const saved = await this.prisma.collegeSettings.upsert({
      where: { collegeId },
      update: {
        ...(dto.canModeratorVerifyEducation !== undefined
          ? { canModeratorVerifyEducation: dto.canModeratorVerifyEducation }
          : {}),
        ...(dto.canModeratorPublishEvents !== undefined
          ? { canModeratorPublishEvents: dto.canModeratorPublishEvents }
          : {}),
        ...(dto.canModeratorPublishOfficial !== undefined
          ? { canModeratorPublishOfficial: dto.canModeratorPublishOfficial }
          : {}),
        ...(dto.requirePreModerationPosts !== undefined
          ? { requirePreModerationPosts: dto.requirePreModerationPosts }
          : {}),
        ...(dto.allowExternalJobs !== undefined
          ? { allowExternalJobs: dto.allowExternalJobs }
          : {}),
        ...(dto.allowExternalAds !== undefined
          ? { allowExternalAds: dto.allowExternalAds }
          : {}),
      },
      create: {
        collegeId,
        canModeratorVerifyEducation: dto.canModeratorVerifyEducation ?? false,
        canModeratorPublishEvents: dto.canModeratorPublishEvents ?? true,
        canModeratorPublishOfficial: dto.canModeratorPublishOfficial ?? false,
        requirePreModerationPosts: dto.requirePreModerationPosts ?? false,
        allowExternalJobs: dto.allowExternalJobs ?? true,
        allowExternalAds: dto.allowExternalAds ?? true,
      },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'COLLEGE_SETTINGS_UPDATED',
      entityType: 'College',
      entityId: collegeId,
      metadata: { updatedFields: Object.keys(dto) },
      ipAddress,
    });

    return saved;
  }

  // ==================== DEPARTMENTS, COURSES & BATCHES ====================

  async createDepartment(collegeId: string, dto: CreateDepartmentDto) {
    return this.prisma.department.create({
      data: {
        collegeId,
        name: dto.name.trim(),
        code: dto.code?.trim().toUpperCase() ?? null,
      },
    });
  }

  async listDepartments(collegeId: string) {
    return this.prisma.department.findMany({
      where: { collegeId },
      orderBy: { name: 'asc' },
    });
  }

  async createCourse(collegeId: string, dto: CreateCourseDto) {
    if (dto.departmentId) {
      const dept = await this.prisma.department.findFirst({
        where: { id: dto.departmentId, collegeId },
        select: { id: true },
      });
      if (!dept) {
        throw new BadRequestException('Department does not belong to this college.');
      }
    }

    return this.prisma.course.create({
      data: {
        collegeId,
        departmentId: dto.departmentId ?? null,
        name: dto.name.trim(),
        durationYrs: dto.durationYrs ?? null,
      },
    });
  }

  async listCourses(collegeId: string) {
    return this.prisma.course.findMany({
      where: { collegeId },
      include: { department: { select: { id: true, name: true, code: true } } },
      orderBy: { name: 'asc' },
    });
  }

  async createBatch(collegeId: string, dto: CreateBatchDto) {
    return this.prisma.batch.create({
      data: {
        collegeId,
        graduationYear: dto.graduationYear,
        label: dto.label?.trim() || `Class of ${dto.graduationYear}`,
      },
    });
  }

  async listBatches(collegeId: string) {
    return this.prisma.batch.findMany({
      where: { collegeId },
      orderBy: { graduationYear: 'desc' },
    });
  }
}

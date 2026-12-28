import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  ConnectionStatus,
  NotificationType,
  Prisma,
  ProfileVisibility,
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
  CreateEducationDto,
  CreateExperienceDto,
  CreateJourneyEntryDto,
  CreateSkillDto,
  ListPendingEducationQueryDto,
  ReorderJourneyEntriesDto,
  UpdateEducationDto,
  UpdateExperienceDto,
  UpdateJourneyEntryDto,
  UpdatePrivacySettingsDto,
  UpdateProfileDto,
  VerifyEducationDto,
} from './dto/profile.dto.js';

interface ViewerContext {
  isOwner: boolean;
  isSuperAdmin: boolean;
  isMember: boolean;
  isConnected: boolean;
  isAuthorizedCollegeAdmin: boolean;
  authorizedCollegeIds: Set<string>;
}

@Injectable()
export class ProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
    private readonly notificationsService: NotificationsService,
  ) {}

  // ==================== PROFILE & PRIVACY ====================

  async getProfile(targetUserId: string, viewer: AuthUser | null) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        fullName: true,
        email: true,
        mobileNumber: true,
        createdAt: true,
        roles: { select: { role: true, scopeType: true, scopeId: true } },
        profile: true,
        privacySettings: true,
        educationRecords: {
          orderBy: [{ endYear: 'desc' }, { startYear: 'desc' }],
          include: {
            college: {
              select: {
                id: true,
                name: true,
                slug: true,
                logoUrl: true,
                organizationId: true,
              },
            },
            department: { select: { id: true, name: true, code: true } },
            course: { select: { id: true, name: true } },
            batch: { select: { id: true, graduationYear: true, label: true } },
          },
        },
        experiences: {
          orderBy: [{ isCurrent: 'desc' }, { startDate: 'desc' }],
        },
        skills: { orderBy: { skillName: 'asc' } },
        journeyEntries: {
          orderBy: [{ displayOrder: 'asc' }, { startDate: 'desc' }],
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Profile not found.');
    }

    const privacy = user.privacySettings ?? {
      emailVisibility: ProfileVisibility.PRIVATE,
      mobileVisibility: ProfileVisibility.PRIVATE,
      employmentVisibility: ProfileVisibility.MEMBERS_ONLY,
      allowCollegeDataAccess: false,
      allowRecruiterSearch: true,
    };

    const profileVisibility =
      user.profile?.profileVisibility ?? ProfileVisibility.PUBLIC;

    if (viewer && viewer.id !== targetUserId && !this.isSuperAdmin(viewer)) {
      const blocked = await this.prisma.userConnection.findFirst({
        where: {
          status: ConnectionStatus.BLOCKED,
          OR: [
            { requesterId: viewer.id, addresseeId: targetUserId },
            { requesterId: targetUserId, addresseeId: viewer.id },
          ],
        },
        select: { id: true },
      });
      if (blocked) {
        throw new ForbiddenException('This profile is unavailable.');
      }
    }

    const ctx = await this.buildViewerContext(
      viewer,
      targetUserId,
      user.educationRecords.map((r) => ({
        collegeId: r.collegeId,
        organizationId: r.college.organizationId,
      })),
    );

    const canViewFullProfile = this.canView(profileVisibility, ctx);

    const visibleEducation = user.educationRecords
      .filter((record) => {
        if (ctx.isOwner || ctx.isSuperAdmin) return true;
        if (ctx.authorizedCollegeIds.has(record.collegeId)) return true;
        return canViewFullProfile && record.verificationStatus === VerificationStatus.APPROVED;
      })
      .map((record) => {
        const showInstitutionalMeta =
          ctx.isOwner || ctx.isSuperAdmin || ctx.authorizedCollegeIds.has(record.collegeId);
        return {
          id: record.id,
          college: {
            id: record.college.id,
            name: record.college.name,
            slug: record.college.slug,
            logoUrl: record.college.logoUrl,
          },
          department: record.department,
          course: record.course,
          batch: record.batch,
          startYear: record.startYear,
          endYear: record.endYear,
          isCurrentStudent: record.isCurrentStudent,
          ...(showInstitutionalMeta
            ? {
                enrollmentNumber: record.enrollmentNumber,
                verificationStatus: record.verificationStatus,
              }
            : {}),
        };
      });

    if (!canViewFullProfile) {
      return {
        id: user.id,
        fullName: user.fullName,
        profileVisibility,
        isRestricted: true,
        profile: {
          profileImageUrl: user.profile?.profileImageUrl ?? null,
          headline: user.profile?.headline ?? null,
        },
        educationRecords: ctx.isAuthorizedCollegeAdmin ? visibleEducation : [],
        ...(ctx.isAuthorizedCollegeAdmin && privacy.allowCollegeDataAccess
          ? { email: user.email, mobileNumber: user.mobileNumber }
          : {}),
      };
    }

    const canViewEmail =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      (ctx.isAuthorizedCollegeAdmin && privacy.allowCollegeDataAccess) ||
      this.canView(privacy.emailVisibility, ctx);

    const canViewMobile =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      (ctx.isAuthorizedCollegeAdmin && privacy.allowCollegeDataAccess) ||
      this.canView(privacy.mobileVisibility, ctx);

    const canViewEmployment =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      (ctx.isAuthorizedCollegeAdmin && privacy.allowCollegeDataAccess) ||
      this.canView(privacy.employmentVisibility, ctx);

    const visibleJourney = user.journeyEntries.filter((entry) =>
      this.canView(entry.visibility, ctx),
    );

    return {
      id: user.id,
      fullName: user.fullName,
      isRestricted: false,
      memberSince: user.createdAt,
      ...(canViewEmail ? { email: user.email } : {}),
      ...(canViewMobile ? { mobileNumber: user.mobileNumber } : {}),
      profile: {
        headline: user.profile?.headline ?? null,
        biography: user.profile?.biography ?? null,
        profileImageUrl: user.profile?.profileImageUrl ?? null,
        coverImageUrl: user.profile?.coverImageUrl ?? null,
        currentLocation: user.profile?.currentLocation ?? null,
        currentCompany: canViewEmployment ? (user.profile?.currentCompany ?? null) : null,
        currentDesignation: canViewEmployment ? (user.profile?.currentDesignation ?? null) : null,
        websiteUrl: user.profile?.websiteUrl ?? null,
        linkedinUrl: user.profile?.linkedinUrl ?? null,
        profileVisibility,
        ...(ctx.isOwner || ctx.isSuperAdmin
          ? { completionPercent: user.profile?.completionPercent ?? 0 }
          : {}),
      },
      ...(ctx.isOwner ? { privacySettings: user.privacySettings } : {}),
      educationRecords: visibleEducation,
      experiences: canViewEmployment ? user.experiences : [],
      skills: user.skills,
      journeyEntries: visibleJourney,
    };
  }

  async updateProfile(targetUserId: string, dto: UpdateProfileDto, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const updated = await this.prisma.userProfile.upsert({
      where: { userId: targetUserId },
      create: {
        userId: targetUserId,
        ...dto,
      },
      update: { ...dto },
    });

    const completionPercent = await this.recalculateCompletionPercent(targetUserId);
    return { ...updated, completionPercent };
  }

  async updatePrivacySettings(
    targetUserId: string,
    dto: UpdatePrivacySettingsDto,
    actor: AuthUser,
  ) {
    if (actor.id !== targetUserId) {
      throw new ForbiddenException('Only the account owner can modify privacy settings.');
    }

    return this.prisma.userPrivacySettings.upsert({
      where: { userId: targetUserId },
      create: {
        userId: targetUserId,
        ...dto,
      },
      update: { ...dto },
    });
  }

  // ==================== EDUCATION & VERIFICATION ====================

  async addEducation(targetUserId: string, dto: CreateEducationDto, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    let resolvedCollegeId = dto.collegeId;
    if (!resolvedCollegeId && this.systemConfig.isSingleCollegeMode()) {
      resolvedCollegeId = (await this.systemConfig.getDefaultCollegeId()) ?? undefined;
    }
    if (!resolvedCollegeId) {
      throw new BadRequestException('collegeId is required.');
    }

    await this.validateCollegeHierarchy({
      collegeId: resolvedCollegeId,
      departmentId: dto.departmentId,
      courseId: dto.courseId,
      batchId: dto.batchId,
    });

    if (dto.startYear && dto.endYear && dto.endYear < dto.startYear) {
      throw new BadRequestException('End year cannot be earlier than start year.');
    }

    // If signup auto-created a bare PENDING placeholder for this college, enrich it instead of duplicating
    const barePlaceholder = await this.prisma.educationRecord.findFirst({
      where: {
        userId: targetUserId,
        collegeId: resolvedCollegeId,
        verificationStatus: VerificationStatus.PENDING,
        departmentId: null,
        courseId: null,
        batchId: null,
        enrollmentNumber: null,
      },
      select: { id: true },
    });

    const educationInclude = {
      college: { select: { id: true, name: true, slug: true } },
      department: { select: { id: true, name: true, code: true } },
      course: { select: { id: true, name: true } },
      batch: { select: { id: true, graduationYear: true, label: true } },
    } as const;

    const record = barePlaceholder
      ? await this.prisma.educationRecord.update({
          where: { id: barePlaceholder.id },
          data: {
            departmentId: dto.departmentId ?? null,
            courseId: dto.courseId ?? null,
            batchId: dto.batchId ?? null,
            enrollmentNumber: dto.enrollmentNumber?.trim() ?? null,
            startYear: dto.startYear ?? null,
            endYear: dto.endYear ?? null,
            isCurrentStudent: dto.isCurrentStudent ?? false,
          },
          include: educationInclude,
        })
      : await this.prisma.educationRecord.create({
          data: {
            userId: targetUserId,
            collegeId: resolvedCollegeId,
            departmentId: dto.departmentId ?? null,
            courseId: dto.courseId ?? null,
            batchId: dto.batchId ?? null,
            enrollmentNumber: dto.enrollmentNumber?.trim() ?? null,
            startYear: dto.startYear ?? null,
            endYear: dto.endYear ?? null,
            isCurrentStudent: dto.isCurrentStudent ?? false,
            verificationStatus: VerificationStatus.PENDING,
          },
          include: educationInclude,
        });

    await this.recalculateCompletionPercent(targetUserId);
    return record;
  }

  async updateEducation(
    targetUserId: string,
    recordId: string,
    dto: UpdateEducationDto,
    actor: AuthUser,
  ) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const existing = await this.prisma.educationRecord.findFirst({
      where: { id: recordId, userId: targetUserId },
    });
    if (!existing) {
      throw new NotFoundException('Education record not found.');
    }

    const nextCollegeId = dto.collegeId ?? existing.collegeId;
    await this.validateCollegeHierarchy({
      collegeId: nextCollegeId,
      departmentId: dto.departmentId ?? undefined,
      courseId: dto.courseId ?? undefined,
      batchId: dto.batchId ?? undefined,
    });

    const nextStart = dto.startYear ?? existing.startYear;
    const nextEnd = dto.endYear ?? existing.endYear;
    if (nextStart && nextEnd && nextEnd < nextStart) {
      throw new BadRequestException('End year cannot be earlier than start year.');
    }

    const claimChanged =
      (dto.collegeId !== undefined && dto.collegeId !== existing.collegeId) ||
      (dto.departmentId !== undefined && dto.departmentId !== existing.departmentId) ||
      (dto.courseId !== undefined && dto.courseId !== existing.courseId) ||
      (dto.batchId !== undefined && dto.batchId !== existing.batchId) ||
      (dto.enrollmentNumber !== undefined && dto.enrollmentNumber !== existing.enrollmentNumber);

    const shouldResetVerification =
      claimChanged ||
      existing.verificationStatus === VerificationStatus.CLARIFICATION_REQUIRED;

    return this.prisma.educationRecord.update({
      where: { id: recordId },
      data: {
        ...dto,
        ...(shouldResetVerification
          ? {
              verificationStatus: VerificationStatus.PENDING,
              reviewedById: null,
              reviewedAt: null,
              remarks: null,
            }
          : {}),
      },
    });
  }

  async deleteEducation(targetUserId: string, recordId: string, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const existing = await this.prisma.educationRecord.findFirst({
      where: { id: recordId, userId: targetUserId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Education record not found.');
    }

    await this.prisma.educationRecord.delete({ where: { id: recordId } });
    await this.recalculateCompletionPercent(targetUserId);
    return { deleted: true, id: recordId };
  }

  async listPendingEducation(query: ListPendingEducationQueryDto, actor: AuthUser) {
    const { page, limit, collegeId, search, status } = query;
    const ctx = await this.hierarchyScope.buildViewerContext(actor);

    const andFilters: Prisma.EducationRecordWhereInput[] = [
      { verificationStatus: status ?? VerificationStatus.PENDING },
    ];

    if (search) {
      andFilters.push({
        OR: [
          { user: { fullName: { contains: search.trim(), mode: 'insensitive' } } },
          { enrollmentNumber: { contains: search.trim(), mode: 'insensitive' } },
        ],
      });
    }

    if (ctx.isSuperAdmin) {
      if (collegeId) andFilters.push({ collegeId });
    } else {
      const verifiableColleges =
        await this.hierarchyScope.getEducationVerifiableCollegeIds(ctx);

      if (collegeId) {
        if (!verifiableColleges.has(collegeId)) {
          throw new ForbiddenException(
            'You do not have education verification authority for this college.',
          );
        }
        andFilters.push({ collegeId });
      } else {
        if (verifiableColleges.size === 0) {
          return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
        }
        andFilters.push({ collegeId: { in: [...verifiableColleges] } });
      }
    }

    const where: Prisma.EducationRecordWhereInput = { AND: andFilters };

    const [items, total] = await Promise.all([
      this.prisma.educationRecord.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'asc' },
        include: {
          user: { select: { id: true, fullName: true } },
          college: { select: { id: true, name: true, slug: true } },
          department: { select: { id: true, name: true, code: true } },
          course: { select: { id: true, name: true } },
          batch: { select: { id: true, graduationYear: true, label: true } },
        },
      }),
      this.prisma.educationRecord.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async verifyEducation(
    recordId: string,
    dto: VerifyEducationDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const record = await this.prisma.educationRecord.findUnique({
      where: { id: recordId },
      include: { college: { select: { id: true, name: true, organizationId: true } } },
    });

    if (!record) {
      throw new NotFoundException('Education record not found.');
    }

    this.hierarchyScope.assertNotSelfAction(
      record.userId,
      actor.id,
      'You cannot verify your own education record.',
    );

    const authorized = await this.hierarchyScope.canVerifyEducation(
      actor,
      record.collegeId,
    );
    if (!authorized) {
      throw new ForbiddenException(
        'You do not have permission to verify education records for this college.',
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
      const eduUpdated = await tx.educationRecord.update({
        where: { id: recordId },
        data: {
          verificationStatus: dto.status,
          reviewedById: actor.id,
          reviewedAt: new Date(),
          remarks: dto.remarks?.trim() ?? null,
        },
      });

      if (dto.status === VerificationStatus.APPROVED) {
        await tx.user.updateMany({
          where: {
            id: record.userId,
            accountStatus: AccountStatus.PENDING_VERIFICATION,
          },
          data: { accountStatus: AccountStatus.ACTIVE },
        });
      }

      return eduUpdated;
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `EDUCATION_${dto.status}`,
      entityType: 'EducationRecord',
      entityId: recordId,
      metadata: {
        userId: record.userId,
        collegeId: record.collegeId,
        status: dto.status,
        remarks: dto.remarks?.trim() ?? null,
      },
      ipAddress,
    });

    void this.notificationsService
      .enqueueInApp({
        userId: record.userId,
        type: NotificationType.EDUCATION_VERIFIED,
        title:
          dto.status === VerificationStatus.APPROVED
            ? 'Education record verified'
            : 'Education verification update',
        body:
          dto.status === VerificationStatus.APPROVED
            ? `Your education record for ${record.college.name} has been approved.`
            : `${record.college.name} marked your record as ${dto.status}: ${dto.remarks?.trim() ?? ''}`.trim(),
        data: {
          educationRecordId: record.id,
          collegeId: record.collegeId,
          status: dto.status,
        },
      })
      .catch(() => undefined);

    return updated;
  }

  // ==================== EXPERIENCE & SKILLS ====================

  async addExperience(targetUserId: string, dto: CreateExperienceDto, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const startDate = new Date(dto.startDate);
    const endDate = dto.isCurrent || !dto.endDate ? null : new Date(dto.endDate);
    if (endDate && endDate < startDate) {
      throw new BadRequestException('End date cannot be earlier than start date.');
    }

    const exp = await this.prisma.professionalExperience.create({
      data: {
        userId: targetUserId,
        companyName: dto.companyName.trim(),
        designation: dto.designation.trim(),
        location: dto.location?.trim() ?? null,
        startDate,
        endDate,
        isCurrent: dto.isCurrent ?? false,
        description: dto.description ?? null,
      },
    });

    await this.recalculateCompletionPercent(targetUserId);
    return exp;
  }

  async updateExperience(
    targetUserId: string,
    recordId: string,
    dto: UpdateExperienceDto,
    actor: AuthUser,
  ) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const existing = await this.prisma.professionalExperience.findFirst({
      where: { id: recordId, userId: targetUserId },
    });
    if (!existing) {
      throw new NotFoundException('Experience record not found.');
    }

    const isCurrent = dto.isCurrent ?? existing.isCurrent;
    const startDate = dto.startDate ? new Date(dto.startDate) : existing.startDate;
    const endDate = isCurrent
      ? null
      : dto.endDate !== undefined
        ? dto.endDate
          ? new Date(dto.endDate)
          : null
        : existing.endDate;

    if (endDate && endDate < startDate) {
      throw new BadRequestException('End date cannot be earlier than start date.');
    }

    return this.prisma.professionalExperience.update({
      where: { id: recordId },
      data: {
        ...(dto.companyName !== undefined ? { companyName: dto.companyName.trim() } : {}),
        ...(dto.designation !== undefined ? { designation: dto.designation.trim() } : {}),
        ...(dto.location !== undefined ? { location: dto.location?.trim() ?? null } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        startDate,
        endDate,
        isCurrent,
      },
    });
  }

  async deleteExperience(targetUserId: string, recordId: string, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const existing = await this.prisma.professionalExperience.findFirst({
      where: { id: recordId, userId: targetUserId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Experience record not found.');
    }

    await this.prisma.professionalExperience.delete({ where: { id: recordId } });
    await this.recalculateCompletionPercent(targetUserId);
    return { deleted: true, id: recordId };
  }

  async addSkill(targetUserId: string, dto: CreateSkillDto, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);
    const skillName = dto.skillName.trim();

    const exists = await this.prisma.userSkill.findFirst({
      where: {
        userId: targetUserId,
        skillName: { equals: skillName, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (exists) {
      throw new ConflictException('Skill already exists on your profile.');
    }

    const skill = await this.prisma.userSkill.create({
      data: { userId: targetUserId, skillName },
    });

    await this.recalculateCompletionPercent(targetUserId);
    return skill;
  }

  async deleteSkill(targetUserId: string, skillId: string, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const existing = await this.prisma.userSkill.findFirst({
      where: { id: skillId, userId: targetUserId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Skill not found.');
    }

    await this.prisma.userSkill.delete({ where: { id: skillId } });
    await this.recalculateCompletionPercent(targetUserId);
    return { deleted: true, id: skillId };
  }

  // ==================== MY JOURNEY TIMELINE ====================

  async getJourney(targetUserId: string, viewer: AuthUser | null) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        profile: { select: { profileVisibility: true } },
        educationRecords: {
          select: {
            collegeId: true,
            college: { select: { organizationId: true } },
          },
        },
        journeyEntries: {
          orderBy: [{ displayOrder: 'asc' }, { startDate: 'desc' }],
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    if (viewer && viewer.id !== targetUserId && !this.isSuperAdmin(viewer)) {
      const blocked = await this.prisma.userConnection.findFirst({
        where: {
          status: ConnectionStatus.BLOCKED,
          OR: [
            { requesterId: viewer.id, addresseeId: targetUserId },
            { requesterId: targetUserId, addresseeId: viewer.id },
          ],
        },
        select: { id: true },
      });
      if (blocked) {
        throw new ForbiddenException('This profile is unavailable.');
      }
    }

    const ctx = await this.buildViewerContext(
      viewer,
      targetUserId,
      user.educationRecords.map((r) => ({
        collegeId: r.collegeId,
        organizationId: r.college.organizationId,
      })),
    );

    const profileVisibility = user.profile?.profileVisibility ?? ProfileVisibility.PUBLIC;
    if (!this.canView(profileVisibility, ctx)) {
      return [];
    }

    return user.journeyEntries.filter((entry) => this.canView(entry.visibility, ctx));
  }

  async addJourneyEntry(targetUserId: string, dto: CreateJourneyEntryDto, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const startDate = new Date(dto.startDate);
    const endDate = dto.endDate ? new Date(dto.endDate) : null;
    if (endDate && endDate < startDate) {
      throw new BadRequestException('End date cannot be earlier than start date.');
    }

    const maxOrder = await this.prisma.journeyEntry.aggregate({
      where: { userId: targetUserId },
      _max: { displayOrder: true },
    });

    const entry = await this.prisma.journeyEntry.create({
      data: {
        userId: targetUserId,
        title: dto.title.trim(),
        description: dto.description ?? null,
        category: dto.category.trim().toUpperCase(),
        organizationName: dto.organizationName?.trim() ?? null,
        location: dto.location?.trim() ?? null,
        startDate,
        endDate,
        mediaUrl: dto.mediaUrl ?? null,
        externalLink: dto.externalLink ?? null,
        visibility: dto.visibility ?? ProfileVisibility.PUBLIC,
        displayOrder: (maxOrder._max.displayOrder ?? -1) + 1,
      },
    });

    await this.recalculateCompletionPercent(targetUserId);
    return entry;
  }

  async updateJourneyEntry(
    targetUserId: string,
    entryId: string,
    dto: UpdateJourneyEntryDto,
    actor: AuthUser,
  ) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const existing = await this.prisma.journeyEntry.findFirst({
      where: { id: entryId, userId: targetUserId },
    });
    if (!existing) {
      throw new NotFoundException('Journey entry not found.');
    }

    const startDate = dto.startDate ? new Date(dto.startDate) : existing.startDate;
    const endDate =
      dto.endDate !== undefined ? (dto.endDate ? new Date(dto.endDate) : null) : existing.endDate;
    if (endDate && endDate < startDate) {
      throw new BadRequestException('End date cannot be earlier than start date.');
    }

    return this.prisma.journeyEntry.update({
      where: { id: entryId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.category !== undefined ? { category: dto.category.trim().toUpperCase() } : {}),
        ...(dto.organizationName !== undefined
          ? { organizationName: dto.organizationName?.trim() ?? null }
          : {}),
        ...(dto.location !== undefined ? { location: dto.location?.trim() ?? null } : {}),
        ...(dto.mediaUrl !== undefined ? { mediaUrl: dto.mediaUrl } : {}),
        ...(dto.externalLink !== undefined ? { externalLink: dto.externalLink } : {}),
        ...(dto.visibility !== undefined ? { visibility: dto.visibility } : {}),
        startDate,
        endDate,
      },
    });
  }

  async reorderJourneyEntries(
    targetUserId: string,
    dto: ReorderJourneyEntriesDto,
    actor: AuthUser,
  ) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const ownedEntries = await this.prisma.journeyEntry.findMany({
      where: { userId: targetUserId, id: { in: dto.orderedIds } },
      select: { id: true },
    });

    if (ownedEntries.length !== dto.orderedIds.length) {
      throw new BadRequestException('One or more journey entry IDs are invalid.');
    }

    await this.prisma.$transaction(
      dto.orderedIds.map((id, index) =>
        this.prisma.journeyEntry.update({
          where: { id },
          data: { displayOrder: index },
        }),
      ),
    );

    return this.prisma.journeyEntry.findMany({
      where: { userId: targetUserId },
      orderBy: [{ displayOrder: 'asc' }, { startDate: 'desc' }],
    });
  }

  async deleteJourneyEntry(targetUserId: string, entryId: string, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const existing = await this.prisma.journeyEntry.findFirst({
      where: { id: entryId, userId: targetUserId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Journey entry not found.');
    }

    await this.prisma.journeyEntry.delete({ where: { id: entryId } });
    await this.recalculateCompletionPercent(targetUserId);
    return { deleted: true, id: entryId };
  }

  // ==================== HELPERS ====================

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }

  private assertOwnerOrSuperAdmin(targetUserId: string, actor: AuthUser) {
    if (actor.id !== targetUserId && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only modify your own profile.');
    }
  }

  private getAdminScopes(actor: AuthUser) {
    const collegeIds = actor.roles
      .filter(
        (r) =>
          (r.role === RoleType.COLLEGE_ADMIN || r.role === RoleType.MODERATOR) &&
          r.scopeType === ScopeType.COLLEGE &&
          r.scopeId,
      )
      .map((r) => r.scopeId as string);

    const orgIds = actor.roles
      .filter(
        (r) => r.role === RoleType.ORG_ADMIN && r.scopeType === ScopeType.ORGANIZATION && r.scopeId,
      )
      .map((r) => r.scopeId as string);

    return { collegeIds, orgIds };
  }

  private async buildViewerContext(
    viewer: AuthUser | null,
    targetUserId: string,
    targetInstitutions: { collegeId: string; organizationId: string | null }[],
  ): Promise<ViewerContext> {
    const authorizedCollegeIds = new Set<string>();

    if (!viewer) {
      return {
        isOwner: false,
        isSuperAdmin: false,
        isMember: false,
        isConnected: false,
        isAuthorizedCollegeAdmin: false,
        authorizedCollegeIds,
      };
    }

    const isOwner = viewer.id === targetUserId;
    const isSuperAdmin = this.isSuperAdmin(viewer);
    const { collegeIds, orgIds } = this.getAdminScopes(viewer);

    for (const inst of targetInstitutions) {
      if (
        collegeIds.includes(inst.collegeId) ||
        (inst.organizationId && orgIds.includes(inst.organizationId))
      ) {
        authorizedCollegeIds.add(inst.collegeId);
      }
    }

    let isConnected = false;
    if (!isOwner && !isSuperAdmin) {
      const connection = await this.prisma.userConnection.findFirst({
        where: {
          status: ConnectionStatus.ACCEPTED,
          OR: [
            { requesterId: viewer.id, addresseeId: targetUserId },
            { requesterId: targetUserId, addresseeId: viewer.id },
          ],
        },
        select: { id: true },
      });
      isConnected = Boolean(connection);
    }

    return {
      isOwner,
      isSuperAdmin,
      isMember: true,
      isConnected,
      isAuthorizedCollegeAdmin: authorizedCollegeIds.size > 0,
      authorizedCollegeIds,
    };
  }

  private canView(visibility: ProfileVisibility, ctx: ViewerContext): boolean {
    if (ctx.isOwner || ctx.isSuperAdmin) return true;
    switch (visibility) {
      case ProfileVisibility.PUBLIC:
        return true;
      case ProfileVisibility.MEMBERS_ONLY:
        return ctx.isMember;
      case ProfileVisibility.CONNECTIONS_ONLY:
        return ctx.isConnected;
      case ProfileVisibility.PRIVATE:
        return false;
    }
  }

  private async validateCollegeHierarchy(dto: {
    collegeId: string;
    departmentId?: string;
    courseId?: string;
    batchId?: string;
  }) {
    const college = await this.prisma.college.findUnique({
      where: { id: dto.collegeId },
      select: { id: true },
    });
    if (!college) {
      throw new BadRequestException('Selected college not found.');
    }

    if (dto.departmentId) {
      const dept = await this.prisma.department.findFirst({
        where: { id: dto.departmentId, collegeId: dto.collegeId },
        select: { id: true },
      });
      if (!dept) throw new BadRequestException('Department does not belong to this college.');
    }

    if (dto.courseId) {
      const course = await this.prisma.course.findFirst({
        where: { id: dto.courseId, collegeId: dto.collegeId },
        select: { id: true },
      });
      if (!course) throw new BadRequestException('Course does not belong to this college.');
    }

    if (dto.batchId) {
      const batch = await this.prisma.batch.findFirst({
        where: { id: dto.batchId, collegeId: dto.collegeId },
        select: { id: true },
      });
      if (!batch) throw new BadRequestException('Batch does not belong to this college.');
    }
  }

  private async recalculateCompletionPercent(userId: string): Promise<number> {
    const [profile, eduCount, expCount, skillCount, journeyCount] = await Promise.all([
      this.prisma.userProfile.findUnique({ where: { userId } }),
      this.prisma.educationRecord.count({ where: { userId } }),
      this.prisma.professionalExperience.count({ where: { userId } }),
      this.prisma.userSkill.count({ where: { userId } }),
      this.prisma.journeyEntry.count({ where: { userId } }),
    ]);

    let score = 0;
    if (profile?.headline) score += 10;
    if (profile?.biography) score += 10;
    if (profile?.profileImageUrl) score += 10;
    if (profile?.currentLocation) score += 10;
    if (profile?.currentCompany || profile?.currentDesignation) score += 10;
    if (eduCount > 0) score += 15;
    if (expCount > 0) score += 15;
    if (skillCount > 0) score += 10;
    if (journeyCount > 0) score += 10;

    await this.prisma.userProfile.upsert({
      where: { userId },
      create: { userId, completionPercent: score },
      update: { completionPercent: score },
    });

    return score;
  }
}

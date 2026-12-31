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
  EmploymentType,
  JobApplicationStatus,
  JobStatus,
  MediaCategory,
  MediaStatus,
  NotificationType,
  Prisma,
  ProfileVisibility,
  RoleType,
  ScopeType,
  VerificationStatus,
  VisibilityScope,
  WorkMode,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import {
  HierarchyScopeService,
  type HierarchyViewerContext,
} from '../../common/hierarchy/hierarchy-scope.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import { toSlug, withRandomSuffix } from '../../common/utils/slug.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import {
  ApplyJobDto,
  CreateJobDto,
  JobReviewQueueQueryDto,
  JobTargetInputDto,
  ListApplicationsQueryDto,
  ListJobsQueryDto,
  ListMyPostedJobsQueryDto,
  ReviewJobDto,
  UpdateApplicationStatusDto,
  UpdateJobDto,
} from './dto/job.dto.js';

interface ViewerJobContext extends HierarchyViewerContext {
  recruiterCompanyIds: Set<string>;
}

export interface JobHydrated {
  id: string;
  title: string;
  slug: string;
  description?: string;
  requirements?: string | null;
  company: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
    industry: string | null;
    headquarters: string | null;
  } | null;
  companyName: string;
  employmentType: EmploymentType;
  workMode: WorkMode;
  location: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string;
  experienceMinYrs: number | null;
  experienceMaxYrs: number | null;
  skills: string[];
  openings: number;
  applicationDeadline: Date | null;
  externalApplyUrl: string | null;
  allowInternalApply: boolean;
  visibilityScope: VisibilityScope;
  status: JobStatus;
  rejectionReason: string | null;
  publishedAt: Date | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  postedBy: {
    id: string;
    fullName: string;
    headline: string | null;
    profileImageUrl: string | null;
  };
  organization: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
  } | null;
  targets: {
    college: { id: string; name: string; slug: string; logoUrl: string | null };
    department: { id: string; name: string; code: string | null } | null;
    batch: { id: string; graduationYear: number; label: string | null } | null;
  }[];
  counts: { applications: number; saved: number };
  isSaved: boolean;
  hasApplied: boolean;
  myApplicationStatus: JobApplicationStatus | null;
}

export interface ApplicationForApplicant {
  id: string;
  jobId: string;
  status: JobApplicationStatus;
  resumeMediaId: string | null;
  resumeUrl: string | null;
  portfolioUrl: string | null;
  coverLetter: string | null;
  expectedSalary: number | null;
  noticePeriodDays: number | null;
  viewedAt: Date | null;
  reviewedAt: Date | null;
  chatConversationId: string | null;
  chatInitiatedAt: Date | null;
  canChat: boolean;
  createdAt: Date;
  updatedAt: Date;
  job: {
    id: string;
    title: string;
    slug: string;
    companyName: string;
    location: string | null;
    workMode: WorkMode;
    employmentType: EmploymentType;
    status: JobStatus;
  };
}

export interface ApplicationForRecruiter {
  id: string;
  jobId: string;
  status: JobApplicationStatus;
  resumeMediaId: string | null;
  resumeUrl: string | null;
  portfolioUrl: string | null;
  coverLetter: string | null;
  expectedSalary: number | null;
  noticePeriodDays: number | null;
  recruiterNotes: string | null;
  viewedAt: Date | null;
  reviewedAt: Date | null;
  chatConversationId: string | null;
  chatInitiatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  applicant: {
    id: string;
    fullName: string;
    email: string;
    mobileNumber?: string | null;
    headline: string | null;
    profileImageUrl: string | null;
    currentLocation: string | null;
    currentCompany: string | null;
    currentDesignation: string | null;
    education: {
      collegeName: string;
      departmentName: string | null;
      graduationYear: number | null;
    }[];
  };
}

export interface ResumeDownloadResult {
  url: string;
  expiresInSeconds: number | null;
  fileName: string | null;
  mimeType: string | null;
  source: 'cloudinary' | 'external';
}

export interface ApplicationViewResult {
  id: string;
  status: JobApplicationStatus;
  viewedAt: Date;
  newlyViewed: boolean;
}

export interface StartApplicationChatResult {
  conversationId: string;
  jobTitle: string;
  applicantId: string;
  applicantName: string;
  prefillMessage: string;
  newlyInitiated: boolean;
  status: JobApplicationStatus;
  viewedAt: Date | null;
  chatInitiatedAt: Date;
}

const JOB_INCLUDE = {
  company: {
    select: {
      id: true,
      name: true,
      slug: true,
      logoUrl: true,
      industry: true,
      headquarters: true,
      verificationStatus: true,
    },
  },
  postedBy: {
    select: {
      id: true,
      fullName: true,
      profile: { select: { headline: true, profileImageUrl: true } },
    },
  },
  organization: {
    select: { id: true, name: true, slug: true, logoUrl: true },
  },
  targets: {
    include: {
      college: { select: { id: true, name: true, slug: true, logoUrl: true } },
      department: { select: { id: true, name: true, code: true } },
      batch: { select: { id: true, graduationYear: true, label: true } },
    },
  },
  _count: {
    select: { applications: true, savedBy: true },
  },
} satisfies Prisma.JobInclude;

type JobWithRelations = Prisma.JobGetPayload<{ include: typeof JOB_INCLUDE }>;

@Injectable()
export class JobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly uploadsService: UploadsService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  // ==================== CREATE / UPDATE / DELETE ====================

  async createJob(dto: CreateJobDto, actor: AuthUser, ipAddress?: string): Promise<JobHydrated> {
    const ctx = await this.buildViewerContext(actor);
    let scope = dto.visibilityScope ?? VisibilityScope.GLOBAL;

    this.validateRanges(
      dto.salaryMin,
      dto.salaryMax,
      dto.experienceMinYrs,
      dto.experienceMaxYrs,
      dto.applicationDeadline ? new Date(dto.applicationDeadline) : null,
      true,
    );

    if (dto.allowInternalApply === false && !dto.externalApplyUrl) {
      throw new BadRequestException(
        'Provide externalApplyUrl when internal applications are disabled.',
      );
    }

    const companyId = await this.validateCompanyForPosting(dto, ctx);

    let targets = dto.targets;
    if (this.systemConfig.isSingleCollegeMode() && !ctx.isSuperAdmin) {
      const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
      if (defaultCollegeId) {
        if (
          scope === VisibilityScope.GLOBAL &&
          !companyId &&
          ctx.staffCollegeIds.has(defaultCollegeId)
        ) {
          scope = VisibilityScope.SELECTED_COLLEGES;
          targets = [{ collegeId: defaultCollegeId }];
        } else if (
          scope === VisibilityScope.SELECTED_COLLEGES &&
          (!targets || targets.length === 0)
        ) {
          targets = [{ collegeId: defaultCollegeId }];
        }
      }
    }

    const { organizationId, dedupedTargets } = await this.validateJobTargeting(
      scope,
      dto.organizationId,
      targets,
      ctx,
    );

    // Anti-spam rule: verified company recruiters can open GLOBAL jobs directly;
    // ORGANIZATION / SELECTED_COLLEGES jobs require full scope admin authority unless PENDING_REVIEW / DRAFT.
    if (scope === VisibilityScope.GLOBAL && !ctx.isSuperAdmin && !companyId) {
      throw new ForbiddenException(
        'Only Super Admins or verified company recruiters can create GLOBAL jobs.',
      );
    }

    const canOpenDirectly =
      ctx.isSuperAdmin ||
      (scope === VisibilityScope.GLOBAL &&
        Boolean(companyId && ctx.recruiterCompanyIds.has(companyId))) ||
      this.canModerateFullScope(
        scope,
        organizationId,
        dedupedTargets.map((t) => t.collegeId),
        ctx,
      );

    const requestedStatus =
      dto.status ?? (canOpenDirectly ? JobStatus.OPEN : JobStatus.PENDING_REVIEW);

    if (requestedStatus === JobStatus.OPEN && !canOpenDirectly) {
      throw new ForbiddenException(
        'Publishing directly to targeted colleges/organizations requires scoped admin approval. Submit as PENDING_REVIEW instead.',
      );
    }

    const slug = await this.generateUniqueSlug(dto.title);
    const now = new Date();
    const isAutoApproved = requestedStatus === JobStatus.OPEN;

    const created = await this.prisma.job.create({
      data: {
        companyId,
        externalCompanyName: companyId ? null : (dto.externalCompanyName?.trim() ?? null),
        postedByUserId: actor.id,
        organizationId,
        title: dto.title.trim(),
        slug,
        description: dto.description.trim(),
        requirements: dto.requirements?.trim() ?? null,
        employmentType: dto.employmentType ?? EmploymentType.FULL_TIME,
        workMode: dto.workMode ?? WorkMode.HYBRID,
        location: dto.location?.trim() ?? null,
        salaryMin: dto.salaryMin ?? null,
        salaryMax: dto.salaryMax ?? null,
        salaryCurrency: dto.salaryCurrency?.trim().toUpperCase() || 'INR',
        experienceMinYrs: dto.experienceMinYrs ?? null,
        experienceMaxYrs: dto.experienceMaxYrs ?? null,
        skills: this.sanitizeSkills(dto.skills),
        openings: dto.openings ?? 1,
        applicationDeadline: dto.applicationDeadline ? new Date(dto.applicationDeadline) : null,
        externalApplyUrl: dto.externalApplyUrl ?? null,
        allowInternalApply: dto.allowInternalApply ?? true,
        visibilityScope: scope,
        status: requestedStatus,
        ...(isAutoApproved ? { publishedAt: now } : {}),
        ...(dedupedTargets.length > 0
          ? {
              targets: {
                createMany: {
                  data: dedupedTargets.map((t) => ({
                    collegeId: t.collegeId,
                    departmentId: t.departmentId ?? null,
                    batchId: t.batchId ?? null,
                  })),
                },
              },
            }
          : {}),
      },
      include: JOB_INCLUDE,
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `JOB_CREATED_${requestedStatus}`,
      entityType: 'Job',
      entityId: created.id,
      metadata: {
        title: created.title,
        companyId,
        visibilityScope: scope,
        status: requestedStatus,
      },
      ipAddress,
    });

    const [hydrated] = await this.hydrateJobs([created], actor.id, true);
    return hydrated;
  }

  async updateJob(
    jobId: string,
    dto: UpdateJobDto,
    actor: AuthUser,
    ipAddress?: string,
  ): Promise<JobHydrated> {
    const existing = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: { targets: true },
    });
    if (!existing) throw new NotFoundException('Job not found.');

    const ctx = await this.buildViewerContext(actor);
    const existingCollegeIds = existing.targets.map((t) => t.collegeId);
    const isFullAdmin = this.canModerateFullScope(
      existing.visibilityScope,
      existing.organizationId,
      existingCollegeIds,
      ctx,
    );
    const isJobOwner =
      existing.postedByUserId === actor.id ||
      Boolean(existing.companyId && ctx.recruiterCompanyIds.has(existing.companyId));

    if (!isJobOwner && !isFullAdmin) {
      throw new ForbiddenException('You do not have permission to edit this job.');
    }

    const nextDeadline =
      dto.applicationDeadline !== undefined
        ? dto.applicationDeadline
          ? new Date(dto.applicationDeadline)
          : null
        : existing.applicationDeadline;

    this.validateRanges(
      dto.salaryMin ?? existing.salaryMin ?? undefined,
      dto.salaryMax ?? existing.salaryMax ?? undefined,
      dto.experienceMinYrs ?? existing.experienceMinYrs ?? undefined,
      dto.experienceMaxYrs ?? existing.experienceMaxYrs ?? undefined,
      nextDeadline,
      dto.applicationDeadline !== undefined,
    );

    const nextAllowInternal = dto.allowInternalApply ?? existing.allowInternalApply;
    const nextExternalUrl =
      dto.externalApplyUrl !== undefined ? dto.externalApplyUrl : existing.externalApplyUrl;
    if (!nextAllowInternal && !nextExternalUrl) {
      throw new BadRequestException(
        'Provide externalApplyUrl when internal applications are disabled.',
      );
    }

    const nextScope = dto.visibilityScope ?? existing.visibilityScope;
    const needsTargetCheck =
      dto.visibilityScope !== undefined ||
      dto.organizationId !== undefined ||
      dto.targets !== undefined;

    let organizationId = existing.organizationId;
    let replaceTargets = false;
    let dedupedTargets: JobTargetInputDto[] = existing.targets.map((t) => ({
      collegeId: t.collegeId,
      departmentId: t.departmentId ?? undefined,
      batchId: t.batchId ?? undefined,
    }));

    if (needsTargetCheck) {
      const candidateOrgId =
        dto.organizationId !== undefined
          ? dto.organizationId
          : (existing.organizationId ?? undefined);
      const candidateTargets = dto.targets !== undefined ? dto.targets : dedupedTargets;
      const validated = await this.validateJobTargeting(
        nextScope,
        candidateOrgId,
        candidateTargets,
        ctx,
      );
      organizationId = validated.organizationId;
      dedupedTargets = validated.dedupedTargets;
      replaceTargets = dto.targets !== undefined || dto.visibilityScope !== undefined;
    }

    let nextStatus = dto.status ?? existing.status;
    if (
      nextScope === VisibilityScope.GLOBAL &&
      existing.visibilityScope !== VisibilityScope.GLOBAL &&
      !ctx.isSuperAdmin &&
      !(existing.companyId && ctx.recruiterCompanyIds.has(existing.companyId))
    ) {
      throw new ForbiddenException(
        'Only Super Admins or active recruiters of the verified company can publish a GLOBAL job.',
      );
    }

    if (nextStatus === JobStatus.OPEN && existing.status !== JobStatus.OPEN) {
      const canOpenDirectly =
        ctx.isSuperAdmin ||
        (nextScope === VisibilityScope.GLOBAL &&
          Boolean(existing.companyId && ctx.recruiterCompanyIds.has(existing.companyId))) ||
        this.canModerateFullScope(
          nextScope,
          organizationId,
          dedupedTargets.map((t) => t.collegeId),
          ctx,
        );
      if (!canOpenDirectly) {
        throw new ForbiddenException(
          'Only scoped admins can open targeted jobs. Submit as PENDING_REVIEW instead.',
        );
      }
    }

    // Anti-tamper re-review when a non-admin edits targeting or core content on an open targeted job
    const substantiveChange =
      dto.title !== undefined || dto.description !== undefined || needsTargetCheck;
    if (
      existing.status === JobStatus.OPEN &&
      nextStatus === JobStatus.OPEN &&
      nextScope !== VisibilityScope.GLOBAL &&
      !isFullAdmin &&
      substantiveChange
    ) {
      nextStatus = JobStatus.PENDING_REVIEW;
    }

    const nextTitle = dto.title !== undefined ? dto.title.trim() : existing.title;
    const nextSlug =
      dto.title !== undefined && nextTitle !== existing.title && !existing.publishedAt
        ? await this.generateUniqueSlug(nextTitle)
        : existing.slug;

    const updated = await this.prisma.$transaction(async (tx) => {
      if (replaceTargets) {
        await tx.jobTarget.deleteMany({ where: { jobId } });
        if (dedupedTargets.length > 0) {
          await tx.jobTarget.createMany({
            data: dedupedTargets.map((t) => ({
              jobId,
              collegeId: t.collegeId,
              departmentId: t.departmentId ?? null,
              batchId: t.batchId ?? null,
            })),
          });
        }
      }

      return tx.job.update({
        where: { id: jobId },
        data: {
          title: nextTitle,
          slug: nextSlug,
          ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
          ...(dto.requirements !== undefined
            ? { requirements: dto.requirements?.trim() ?? null }
            : {}),
          ...(dto.employmentType !== undefined ? { employmentType: dto.employmentType } : {}),
          ...(dto.workMode !== undefined ? { workMode: dto.workMode } : {}),
          ...(dto.location !== undefined ? { location: dto.location?.trim() ?? null } : {}),
          ...(dto.salaryMin !== undefined ? { salaryMin: dto.salaryMin } : {}),
          ...(dto.salaryMax !== undefined ? { salaryMax: dto.salaryMax } : {}),
          ...(dto.salaryCurrency !== undefined
            ? { salaryCurrency: dto.salaryCurrency.trim().toUpperCase() }
            : {}),
          ...(dto.experienceMinYrs !== undefined ? { experienceMinYrs: dto.experienceMinYrs } : {}),
          ...(dto.experienceMaxYrs !== undefined ? { experienceMaxYrs: dto.experienceMaxYrs } : {}),
          ...(dto.skills !== undefined ? { skills: this.sanitizeSkills(dto.skills) } : {}),
          ...(dto.openings !== undefined ? { openings: dto.openings } : {}),
          ...(dto.externalApplyUrl !== undefined ? { externalApplyUrl: dto.externalApplyUrl } : {}),
          ...(dto.allowInternalApply !== undefined
            ? { allowInternalApply: dto.allowInternalApply }
            : {}),
          applicationDeadline: nextDeadline,
          visibilityScope: nextScope,
          organizationId,
          status: nextStatus,
          ...(nextStatus === JobStatus.OPEN && !existing.publishedAt
            ? { publishedAt: new Date() }
            : {}),
        },
        include: JOB_INCLUDE,
      });
    });

    if (nextStatus !== existing.status) {
      await this.auditService.log({
        actorUserId: actor.id,
        action: `JOB_STATUS_${nextStatus}`,
        entityType: 'Job',
        entityId: jobId,
        metadata: { previousStatus: existing.status, newStatus: nextStatus },
        ipAddress,
      });
    }

    const [hydrated] = await this.hydrateJobs([updated], actor.id, true);
    return hydrated;
  }

  async deleteJob(jobId: string, actor: AuthUser, ipAddress?: string) {
    const existing = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!existing) throw new NotFoundException('Job not found.');

    const ctx = await this.buildViewerContext(actor);
    const canDelete =
      existing.postedByUserId === actor.id ||
      Boolean(existing.companyId && ctx.recruiterCompanyIds.has(existing.companyId)) ||
      this.canModerateFullScope(
        existing.visibilityScope,
        existing.organizationId,
        existing.targets.map((t) => t.collegeId),
        ctx,
      );

    if (!canDelete) {
      throw new ForbiddenException('You do not have permission to delete this job.');
    }

    await this.prisma.job.delete({ where: { id: jobId } });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'JOB_DELETED',
      entityType: 'Job',
      entityId: jobId,
      metadata: { title: existing.title, postedByUserId: existing.postedByUserId },
      ipAddress,
    });

    return { deleted: true, id: jobId };
  }

  // ==================== ADMIN APPROVAL WORKFLOW ====================

  async listReviewQueue(query: JobReviewQueueQueryDto, actor: AuthUser) {
    const { page, limit, search, status } = query;
    const ctx = await this.buildViewerContext(actor);

    const andFilters: Prisma.JobWhereInput[] = [
      { status: status ?? JobStatus.PENDING_REVIEW },
      ...(search
        ? [
            {
              OR: [
                { title: { contains: search.trim(), mode: 'insensitive' as const } },
                { company: { name: { contains: search.trim(), mode: 'insensitive' as const } } },
                {
                  externalCompanyName: {
                    contains: search.trim(),
                    mode: 'insensitive' as const,
                  },
                },
              ],
            },
          ]
        : []),
    ];

    if (!ctx.isSuperAdmin) {
      const scopeOr: Prisma.JobWhereInput[] = [];
      if (ctx.adminOrgIds.size > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: { in: [...ctx.adminOrgIds] },
        });
      }
      if (ctx.staffCollegeIds.size > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: {
            some: {},
            every: { collegeId: { in: [...ctx.staffCollegeIds] } },
          },
        });
      }
      if (scopeOr.length === 0) {
        return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
      }
      andFilters.push({ OR: scopeOr });
    }

    const where: Prisma.JobWhereInput = { AND: andFilters };
    const [rows, total] = await Promise.all([
      this.prisma.job.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { updatedAt: 'asc' },
        include: JOB_INCLUDE,
      }),
      this.prisma.job.count({ where }),
    ]);

    const items = await this.hydrateJobs(rows, actor.id, false);
    return { items, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async reviewJob(
    jobId: string,
    dto: ReviewJobDto,
    actor: AuthUser,
    ipAddress?: string,
  ): Promise<JobHydrated> {
    const existing = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!existing) throw new NotFoundException('Job not found.');

    const ctx = await this.buildViewerContext(actor);
    const hasAuthority = this.canModerateFullScope(
      existing.visibilityScope,
      existing.organizationId,
      existing.targets.map((t) => t.collegeId),
      ctx,
    );
    if (!hasAuthority) {
      throw new ForbiddenException(
        'You do not have full approval authority over all target scopes of this job.',
      );
    }

    if (dto.status === JobStatus.REJECTED && !dto.rejectionReason?.trim()) {
      throw new BadRequestException('rejectionReason is required when rejecting a job.');
    }

    const now = new Date();
    const updated = await this.prisma.job.update({
      where: { id: jobId },
      data: {
        status: dto.status,
        reviewedById: actor.id,
        reviewedAt: now,
        ...(dto.status === JobStatus.OPEN
          ? { publishedAt: existing.publishedAt ?? now, rejectionReason: null }
          : { rejectionReason: dto.rejectionReason!.trim() }),
      },
      include: JOB_INCLUDE,
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `JOB_REVIEWED_${dto.status}`,
      entityType: 'Job',
      entityId: jobId,
      metadata: {
        previousStatus: existing.status,
        newStatus: dto.status,
        rejectionReason: dto.rejectionReason ?? null,
      },
      ipAddress,
    });

    if (existing.postedByUserId !== actor.id) {
      void this.notificationsService
        .enqueueInApp({
          userId: existing.postedByUserId,
          type: NotificationType.SYSTEM,
          title: dto.status === JobStatus.OPEN ? 'Job listing approved' : 'Job listing rejected',
          body:
            dto.status === JobStatus.OPEN
              ? `"${existing.title}" is now open for applications.`
              : `"${existing.title}" was rejected: ${dto.rejectionReason!.trim()}`,
          data: { jobId: existing.id, slug: existing.slug, status: dto.status },
        })
        .catch(() => undefined);
    }

    const [hydrated] = await this.hydrateJobs([updated], actor.id, true);
    return hydrated;
  }

  // ==================== DISCOVERY & READING ====================

  async listJobs(query: ListJobsQueryDto, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('jobs', viewer, 'Jobs Board');

    const {
      page,
      limit,
      search,
      employmentType,
      workMode,
      companyId,
      organizationId,
      collegeId,
      location,
      skill,
      salaryMin,
      experienceYrs,
      includeExpired,
    } = query;

    const ctx = await this.buildViewerContext(viewer);
    const andFilters: Prisma.JobWhereInput[] = [
      { status: JobStatus.OPEN },
      this.buildVisibilityWhere(ctx),
    ];

    if (!includeExpired) {
      andFilters.push({
        OR: [
          { applicationDeadline: null },
          { applicationDeadline: { gte: new Date() } },
        ],
      });
    }

    if (employmentType) andFilters.push({ employmentType });
    if (workMode) andFilters.push({ workMode });
    if (companyId) andFilters.push({ companyId });
    if (location) {
      andFilters.push({ location: { contains: location.trim(), mode: 'insensitive' } });
    }
    if (skill) {
      andFilters.push({ skills: { has: skill.trim().toLowerCase() } });
    }
    if (salaryMin !== undefined) {
      andFilters.push({
        OR: [{ salaryMax: { gte: salaryMin } }, { salaryMin: { gte: salaryMin } }],
      });
    }
    if (experienceYrs !== undefined) {
      andFilters.push({
        OR: [{ experienceMinYrs: null }, { experienceMinYrs: { lte: experienceYrs } }],
      });
    }

    if (organizationId) {
      andFilters.push({
        OR: [
          { organizationId },
          { targets: { some: { college: { organizationId } } } },
        ],
      });
    }

    if (collegeId) {
      const college = await this.prisma.college.findUnique({
        where: { id: collegeId },
        select: { id: true, organizationId: true },
      });
      if (!college) throw new NotFoundException('College not found.');

      const collegeOr: Prisma.JobWhereInput[] = [
        { visibilityScope: VisibilityScope.GLOBAL },
        { targets: { some: { collegeId } } },
      ];
      if (college.organizationId) {
        collegeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: college.organizationId,
        });
      }
      andFilters.push({ OR: collegeOr });
    }

    if (search) {
      const term = search.trim();
      andFilters.push({
        OR: [
          { title: { contains: term, mode: 'insensitive' } },
          { description: { contains: term, mode: 'insensitive' } },
          { company: { name: { contains: term, mode: 'insensitive' } } },
          { externalCompanyName: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.JobWhereInput = { AND: andFilters };

    const [rows, total] = await Promise.all([
      this.prisma.job.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
        include: JOB_INCLUDE,
      }),
      this.prisma.job.count({ where }),
    ]);

    const items = await this.hydrateJobs(rows, viewer?.id ?? null, false);
    return { items, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async listMyPostedJobs(query: ListMyPostedJobsQueryDto, actor: AuthUser) {
    const { page, limit, search, status, companyId } = query;
    const ctx = await this.buildViewerContext(actor);

    const ownershipOr: Prisma.JobWhereInput[] = [{ postedByUserId: actor.id }];
    if (ctx.recruiterCompanyIds.size > 0) {
      ownershipOr.push({ companyId: { in: [...ctx.recruiterCompanyIds] } });
    }

    const where: Prisma.JobWhereInput = {
      AND: [
        { OR: ownershipOr },
        ...(status ? [{ status }] : []),
        ...(companyId ? [{ companyId }] : []),
        ...(search ? [{ title: { contains: search.trim(), mode: 'insensitive' as const } }] : []),
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.job.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: JOB_INCLUDE,
      }),
      this.prisma.job.count({ where }),
    ]);

    const items = await this.hydrateJobs(rows, actor.id, false);
    return { items, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async getJobById(jobId: string, viewer: AuthUser | null): Promise<JobHydrated> {
    await this.systemConfig.assertPublicAccess('jobs', viewer, 'Jobs Board');

    const job = await this.prisma.job.findUnique({ where: { id: jobId }, include: JOB_INCLUDE });
    if (!job) throw new NotFoundException('Job not found.');

    const ctx = await this.buildViewerContext(viewer);
    this.assertCanViewJob(job, ctx);

    const [hydrated] = await this.hydrateJobs([job], viewer?.id ?? null, true);
    return hydrated;
  }

  async getJobBySlug(slug: string, viewer: AuthUser | null): Promise<JobHydrated> {
    await this.systemConfig.assertPublicAccess('jobs', viewer, 'Jobs Board');

    const job = await this.prisma.job.findUnique({
      where: { slug: slug.trim().toLowerCase() },
      include: JOB_INCLUDE,
    });
    if (!job) throw new NotFoundException('Job not found.');

    const ctx = await this.buildViewerContext(viewer);
    this.assertCanViewJob(job, ctx);

    const [hydrated] = await this.hydrateJobs([job], viewer?.id ?? null, true);
    return hydrated;
  }

  // ==================== BOOKMARKS ====================

  async toggleSave(jobId: string, actor: AuthUser) {
    const job = await this.prisma.job.findUnique({ where: { id: jobId }, include: JOB_INCLUDE });
    if (!job) throw new NotFoundException('Job not found.');

    const ctx = await this.buildViewerContext(actor);
    this.assertCanViewJob(job, ctx);

    const existing = await this.prisma.jobBookmark.findUnique({
      where: { jobId_userId: { jobId, userId: actor.id } },
      select: { id: true },
    });

    if (existing) {
      await this.prisma.jobBookmark.delete({ where: { id: existing.id } });
      return { saved: false, jobId };
    }

    await this.prisma.jobBookmark.create({ data: { jobId, userId: actor.id } });
    return { saved: true, jobId };
  }

  async listSavedJobs(query: PaginationQueryDto, actor: AuthUser) {
    const { page, limit } = query;
    const ctx = await this.buildViewerContext(actor);

    const where: Prisma.JobBookmarkWhereInput = {
      userId: actor.id,
      job: {
        AND: [{ status: JobStatus.OPEN }, this.buildVisibilityWhere(ctx)],
      },
    };

    const [rows, total] = await Promise.all([
      this.prisma.jobBookmark.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { job: { include: JOB_INCLUDE } },
      }),
      this.prisma.jobBookmark.count({ where }),
    ]);

    const items = await this.hydrateJobs(
      rows.map((r) => r.job),
      actor.id,
      false,
    );
    return { items, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  // ==================== APPLICATIONS PIPELINE ====================

  async applyToJob(jobId: string, dto: ApplyJobDto, actor: AuthUser) {
    const job = await this.prisma.job.findUnique({ where: { id: jobId }, include: JOB_INCLUDE });
    if (!job) throw new NotFoundException('Job not found.');

    const ctx = await this.buildViewerContext(actor);
    this.assertCanViewJob(job, ctx);

    if (job.status !== JobStatus.OPEN) {
      throw new BadRequestException('This job is no longer accepting applications.');
    }
    if (!job.allowInternalApply) {
      throw new BadRequestException(
        'This job accepts applications externally only. Use externalApplyUrl.',
      );
    }
    if (job.applicationDeadline && job.applicationDeadline < new Date()) {
      throw new BadRequestException('The application deadline for this job has passed.');
    }
    if (
      job.postedByUserId === actor.id ||
      (job.companyId && ctx.recruiterCompanyIds.has(job.companyId))
    ) {
      throw new ForbiddenException('You cannot apply to a job managed by your own account/team.');
    }

    if (dto.resumeMediaId) {
      const media = await this.prisma.mediaFile.findUnique({
        where: { id: dto.resumeMediaId },
        select: { ownerUserId: true, category: true, status: true },
      });
      if (
        !media ||
        media.ownerUserId !== actor.id ||
        media.category !== MediaCategory.DOCUMENT ||
        media.status !== MediaStatus.READY
      ) {
        throw new BadRequestException(
          'Invalid resumeMediaId. Upload and confirm a DOCUMENT file first.',
        );
      }
    }

    const existing = await this.prisma.jobApplication.findUnique({
      where: { jobId_applicantId: { jobId, applicantId: actor.id } },
    });

    if (existing && existing.status !== JobApplicationStatus.WITHDRAWN) {
      throw new ConflictException('You have already applied for this job.');
    }

    const application = existing
      ? await this.prisma.jobApplication.update({
          where: { id: existing.id },
          data: {
            resumeMediaId: dto.resumeMediaId ?? null,
            resumeUrl: dto.resumeUrl ?? null,
            portfolioUrl: dto.portfolioUrl ?? null,
            coverLetter: dto.coverLetter?.trim() ?? null,
            expectedSalary: dto.expectedSalary ?? null,
            noticePeriodDays: dto.noticePeriodDays ?? null,
            status: JobApplicationStatus.SUBMITTED,
            recruiterNotes: null,
            viewedAt: null,
            reviewedAt: null,
            chatConversationId: null,
            chatInitiatedAt: null,
            createdAt: new Date(),
          },
        })
      : await this.prisma.jobApplication.create({
          data: {
            jobId,
            applicantId: actor.id,
            resumeMediaId: dto.resumeMediaId ?? null,
            resumeUrl: dto.resumeUrl ?? null,
            portfolioUrl: dto.portfolioUrl ?? null,
            coverLetter: dto.coverLetter?.trim() ?? null,
            expectedSalary: dto.expectedSalary ?? null,
            noticePeriodDays: dto.noticePeriodDays ?? null,
            status: JobApplicationStatus.SUBMITTED,
          },
        });

    const notifyUserIds = new Set<string>([job.postedByUserId]);
    if (job.companyId) {
      const teamMembers = await this.prisma.companyRecruiter.findMany({
        where: { companyId: job.companyId, isActive: true },
        select: { userId: true },
      });
      for (const m of teamMembers) notifyUserIds.add(m.userId);
    }
    notifyUserIds.delete(actor.id);

    await Promise.all(
      [...notifyUserIds].map((recipientId) =>
        this.notificationsService
          .enqueueInApp({
            userId: recipientId,
            type: NotificationType.SYSTEM,
            title: 'New job application received',
            body: `${actor.fullName} applied for "${job.title}".`,
            data: { jobId: job.id, applicationId: application.id },
          })
          .catch(() => undefined),
      ),
    );

    return application;
  }

  async listMyApplications(
    query: ListApplicationsQueryDto,
    actor: AuthUser,
  ): Promise<{
    items: ApplicationForApplicant[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const { page, limit, status } = query;
    const where: Prisma.JobApplicationWhereInput = {
      applicantId: actor.id,
      ...(status ? { status } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.jobApplication.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          job: {
            select: {
              id: true,
              title: true,
              slug: true,
              externalCompanyName: true,
              location: true,
              workMode: true,
              employmentType: true,
              status: true,
              company: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.jobApplication.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        id: r.id,
        jobId: r.jobId,
        status: r.status,
        resumeMediaId: r.resumeMediaId,
        resumeUrl: r.resumeUrl,
        portfolioUrl: r.portfolioUrl,
        coverLetter: r.coverLetter,
        expectedSalary: r.expectedSalary,
        noticePeriodDays: r.noticePeriodDays,
        viewedAt: r.viewedAt,
        reviewedAt: r.reviewedAt,
        chatConversationId: r.chatConversationId,
        chatInitiatedAt: r.chatInitiatedAt,
        canChat: Boolean(r.chatConversationId),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        job: {
          id: r.job.id,
          title: r.job.title,
          slug: r.job.slug,
          companyName: r.job.company?.name ?? r.job.externalCompanyName ?? 'Unknown',
          location: r.job.location,
          workMode: r.job.workMode,
          employmentType: r.job.employmentType,
          status: r.job.status,
        },
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async withdrawApplication(applicationId: string, actor: AuthUser) {
    const app = await this.prisma.jobApplication.findUnique({ where: { id: applicationId } });
    if (!app) throw new NotFoundException('Application not found.');
    if (app.applicantId !== actor.id) {
      throw new ForbiddenException('You can only withdraw your own application.');
    }

    if (
      app.status === JobApplicationStatus.WITHDRAWN ||
      app.status === JobApplicationStatus.REJECTED ||
      app.status === JobApplicationStatus.OFFERED
    ) {
      throw new BadRequestException(`Cannot withdraw an application with status ${app.status}.`);
    }

    return this.prisma.jobApplication.update({
      where: { id: applicationId },
      data: { status: JobApplicationStatus.WITHDRAWN },
    });
  }

  async listJobApplications(
    jobId: string,
    query: ListApplicationsQueryDto,
    actor: AuthUser,
  ): Promise<{
    items: ApplicationForRecruiter[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const { page, limit, search, status } = query;
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!job) throw new NotFoundException('Job not found.');

    const ctx = await this.buildViewerContext(actor);
    if (!this.canManageJobApplications(job, ctx)) {
      throw new ForbiddenException('You do not have permission to view applications for this job.');
    }

    const where: Prisma.JobApplicationWhereInput = {
      jobId,
      ...(status ? { status } : {}),
      ...(search
        ? { applicant: { fullName: { contains: search.trim(), mode: 'insensitive' } } }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.jobApplication.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          applicant: {
            select: {
              id: true,
              fullName: true,
              email: true,
              mobileNumber: true,
              profile: {
                select: {
                  headline: true,
                  profileImageUrl: true,
                  currentLocation: true,
                  currentCompany: true,
                  currentDesignation: true,
                },
              },
              privacySettings: {
                select: {
                  mobileVisibility: true,
                  allowRecruiterSearch: true,
                },
              },
              educationRecords: {
                where: { verificationStatus: VerificationStatus.APPROVED },
                orderBy: { endYear: 'desc' },
                select: {
                  college: { select: { name: true } },
                  department: { select: { name: true } },
                  batch: { select: { graduationYear: true } },
                  endYear: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.jobApplication.count({ where }),
    ]);

    return {
      items: rows.map((r) => {
        const allowPhone =
          ctx.isSuperAdmin ||
          r.applicant.privacySettings?.mobileVisibility !== ProfileVisibility.PRIVATE;
        return {
          id: r.id,
          jobId: r.jobId,
          status: r.status,
          resumeMediaId: r.resumeMediaId,
          resumeUrl: r.resumeUrl,
          portfolioUrl: r.portfolioUrl,
          coverLetter: r.coverLetter,
          expectedSalary: r.expectedSalary,
          noticePeriodDays: r.noticePeriodDays,
          recruiterNotes: r.recruiterNotes,
          viewedAt: r.viewedAt,
          reviewedAt: r.reviewedAt,
          chatConversationId: r.chatConversationId,
          chatInitiatedAt: r.chatInitiatedAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          applicant: {
            id: r.applicant.id,
            fullName: r.applicant.fullName,
            email: r.applicant.email,
            ...(allowPhone ? { mobileNumber: r.applicant.mobileNumber } : {}),
            headline: r.applicant.profile?.headline ?? null,
            profileImageUrl: r.applicant.profile?.profileImageUrl ?? null,
            currentLocation: r.applicant.profile?.currentLocation ?? null,
            currentCompany: r.applicant.profile?.currentCompany ?? null,
            currentDesignation: r.applicant.profile?.currentDesignation ?? null,
            education: r.applicant.educationRecords.map((er) => ({
              collegeName: er.college.name,
              departmentName: er.department?.name ?? null,
              graduationYear: er.batch?.graduationYear ?? er.endYear ?? null,
            })),
          },
        };
      }),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async updateApplicationStatus(
    applicationId: string,
    dto: UpdateApplicationStatusDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const app = await this.prisma.jobApplication.findUnique({
      where: { id: applicationId },
      include: {
        job: {
          include: { targets: { select: { collegeId: true } } },
        },
      },
    });
    if (!app) throw new NotFoundException('Application not found.');

    const ctx = await this.buildViewerContext(actor);
    if (!this.canManageJobApplications(app.job, ctx)) {
      throw new ForbiddenException('You do not have permission to update this application.');
    }

    if (app.status === JobApplicationStatus.WITHDRAWN) {
      throw new BadRequestException('Cannot update an application withdrawn by the candidate.');
    }

    const now = new Date();
    const updated = await this.prisma.jobApplication.update({
      where: { id: applicationId },
      data: {
        status: dto.status,
        ...(dto.recruiterNotes !== undefined
          ? { recruiterNotes: dto.recruiterNotes?.trim() ?? null }
          : {}),
        ...(dto.status !== JobApplicationStatus.SUBMITTED && !app.viewedAt
          ? { viewedAt: now }
          : {}),
        reviewedAt: now,
      },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `JOB_APPLICATION_${dto.status}`,
      entityType: 'JobApplication',
      entityId: applicationId,
      metadata: {
        jobId: app.jobId,
        applicantId: app.applicantId,
        previousStatus: app.status,
        newStatus: dto.status,
      },
      ipAddress,
    });

    if (dto.status !== app.status) {
      void this.notificationsService
        .enqueueInApp({
          userId: app.applicantId,
          type: NotificationType.SYSTEM,
          title: 'Application status updated',
          body: `Your application for "${app.job.title}" is now ${dto.status}.`,
          data: { jobId: app.jobId, applicationId, status: dto.status },
        })
        .catch(() => undefined);
    }

    return updated;
  }

  async markApplicationViewed(
    applicationId: string,
    actor: AuthUser,
  ): Promise<ApplicationViewResult> {
    const app = await this.prisma.jobApplication.findUnique({
      where: { id: applicationId },
      include: {
        job: {
          include: {
            company: { select: { name: true } },
            targets: { select: { collegeId: true } },
          },
        },
      },
    });
    if (!app) throw new NotFoundException('Application not found.');

    const ctx = await this.buildViewerContext(actor);
    if (!this.canManageJobApplications(app.job, ctx)) {
      throw new ForbiddenException('You do not have permission to view this application.');
    }

    const res = await this.recordApplicationView(app, actor, true);
    return {
      id: app.id,
      status: res.status,
      viewedAt: res.viewedAt,
      newlyViewed: res.newlyViewed,
    };
  }

  async startApplicationChat(
    applicationId: string,
    actor: AuthUser,
  ): Promise<StartApplicationChatResult> {
    const app = await this.prisma.jobApplication.findUnique({
      where: { id: applicationId },
      include: {
        job: {
          include: {
            company: { select: { name: true } },
            targets: { select: { collegeId: true } },
          },
        },
        applicant: {
          select: { id: true, fullName: true, accountStatus: true },
        },
      },
    });
    if (!app) throw new NotFoundException('Application not found.');

    const ctx = await this.buildViewerContext(actor);
    if (!this.canManageJobApplications(app.job, ctx)) {
      throw new ForbiddenException(
        'You do not have permission to message this applicant.',
      );
    }

    if (app.status === JobApplicationStatus.WITHDRAWN) {
      throw new BadRequestException(
        'Cannot start a chat for an application that was withdrawn.',
      );
    }

    if (app.applicantId === actor.id) {
      throw new BadRequestException('You cannot start a conversation with yourself.');
    }

    if (app.applicant.accountStatus !== AccountStatus.ACTIVE) {
      throw new BadRequestException('Candidate account is currently not active.');
    }

    const blockExists = await this.prisma.userConnection.findFirst({
      where: {
        status: ConnectionStatus.BLOCKED,
        OR: [
          { requesterId: actor.id, addresseeId: app.applicantId },
          { requesterId: app.applicantId, addresseeId: actor.id },
        ],
      },
      select: { id: true },
    });
    if (blockExists) {
      throw new ForbiddenException('Messaging is unavailable for this user.');
    }

    const [participantOneId, participantTwoId] =
      actor.id < app.applicantId
        ? [actor.id, app.applicantId]
        : [app.applicantId, actor.id];

    let conversation = await this.prisma.conversation.findUnique({
      where: {
        participantOneId_participantTwoId: { participantOneId, participantTwoId },
      },
      select: { id: true },
    });

    if (!conversation) {
      try {
        conversation = await this.prisma.conversation.create({
          data: { participantOneId, participantTwoId },
          select: { id: true },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          conversation = await this.prisma.conversation.findUniqueOrThrow({
            where: {
              participantOneId_participantTwoId: { participantOneId, participantTwoId },
            },
            select: { id: true },
          });
        } else {
          throw err;
        }
      }
    }

    const now = new Date();
    const newlyInitiated = !app.chatInitiatedAt;
    const shouldPromoteToViewed = app.status === JobApplicationStatus.SUBMITTED;
    const nextStatus = shouldPromoteToViewed ? JobApplicationStatus.VIEWED : app.status;
    const nextViewedAt = app.viewedAt ?? now;
    const nextChatInitiatedAt = app.chatInitiatedAt ?? now;

    await this.prisma.jobApplication.update({
      where: { id: app.id },
      data: {
        chatConversationId: conversation.id,
        chatInitiatedAt: nextChatInitiatedAt,
        viewedAt: nextViewedAt,
        ...(shouldPromoteToViewed ? { status: JobApplicationStatus.VIEWED } : {}),
      },
    });

    const companyName =
      app.job.company?.name ?? app.job.externalCompanyName ?? 'our team';

    if (newlyInitiated) {
      void this.notificationsService
        .enqueueInApp({
          userId: app.applicantId,
          type: NotificationType.SYSTEM,
          title: 'Recruiter opened a chat with you',
          body: `${actor.fullName} (${companyName}) started a conversation regarding "${app.job.title}".`,
          data: {
            jobId: app.jobId,
            applicationId: app.id,
            conversationId: conversation.id,
          },
        })
        .catch(() => undefined);
    }

    const firstName = app.applicant.fullName.trim().split(/\s+/)[0] || 'there';
    const prefillMessage = `Hi ${firstName}, regarding your application for "${app.job.title}" at ${companyName} — `;

    return {
      conversationId: conversation.id,
      jobTitle: app.job.title,
      applicantId: app.applicantId,
      applicantName: app.applicant.fullName,
      prefillMessage,
      newlyInitiated,
      status: nextStatus,
      viewedAt: nextViewedAt,
      chatInitiatedAt: nextChatInitiatedAt,
    };
  }

  async getResumeDownloadUrl(
    applicationId: string,
    actor: AuthUser,
  ): Promise<ResumeDownloadResult> {
    const app = await this.prisma.jobApplication.findUnique({
      where: { id: applicationId },
      include: {
        job: {
          include: {
            company: { select: { name: true } },
            targets: { select: { collegeId: true } },
          },
        },
      },
    });
    if (!app) throw new NotFoundException('Application not found.');

    const ctx = await this.buildViewerContext(actor);
    const isAllowed =
      app.applicantId === actor.id || this.canManageJobApplications(app.job, ctx);
    if (!isAllowed) {
      throw new ForbiddenException('You do not have permission to access this resume.');
    }

    // Automatically record VIEWED when a recruiter/hiring team member opens the resume
    if (app.applicantId !== actor.id) {
      await this.recordApplicationView(app, actor, true);
    }

    if (app.resumeMediaId) {
      const signed = await this.uploadsService.getSignedDownloadUrlTrusted(app.resumeMediaId, 300);
      return {
        url: signed.url,
        expiresInSeconds: signed.expiresInSeconds,
        fileName: signed.fileName,
        mimeType: signed.mimeType,
        source: 'cloudinary',
      };
    }

    if (app.resumeUrl) {
      return {
        url: app.resumeUrl,
        expiresInSeconds: null,
        fileName: null,
        mimeType: null,
        source: 'external',
      };
    }

    throw new NotFoundException('No resume was attached to this application.');
  }

  // ==================== HELPERS ====================

  private async recordApplicationView(
    app: {
      id: string;
      jobId: string;
      applicantId: string;
      status: JobApplicationStatus;
      viewedAt: Date | null;
      job: {
        title: string;
        externalCompanyName: string | null;
        company?: { name: string } | null;
      };
    },
    actor: AuthUser,
    notify = true,
  ): Promise<{ status: JobApplicationStatus; viewedAt: Date; newlyViewed: boolean }> {
    const now = new Date();
    const shouldPromoteToViewed = app.status === JobApplicationStatus.SUBMITTED;

    if (app.viewedAt && !shouldPromoteToViewed) {
      return { status: app.status, viewedAt: app.viewedAt, newlyViewed: false };
    }

    const updated = await this.prisma.jobApplication.updateMany({
      where: {
        id: app.id,
        OR: [{ viewedAt: null }, { status: JobApplicationStatus.SUBMITTED }],
      },
      data: {
        viewedAt: app.viewedAt ?? now,
        ...(shouldPromoteToViewed ? { status: JobApplicationStatus.VIEWED } : {}),
      },
    });

    const newlyViewed = !app.viewedAt && updated.count > 0;
    const nextStatus = shouldPromoteToViewed ? JobApplicationStatus.VIEWED : app.status;
    const nextViewedAt = app.viewedAt ?? now;

    if (newlyViewed && notify && app.applicantId !== actor.id) {
      const companyName =
        app.job.company?.name ?? app.job.externalCompanyName ?? 'The hiring team';
      void this.notificationsService
        .enqueueInApp({
          userId: app.applicantId,
          type: NotificationType.SYSTEM,
          title: 'Your application was viewed',
          body: `${companyName} viewed your application for "${app.job.title}".`,
          data: {
            jobId: app.jobId,
            applicationId: app.id,
            status: nextStatus,
          },
        })
        .catch(() => undefined);
    }

    return { status: nextStatus, viewedAt: nextViewedAt, newlyViewed };
  }

  private validateRanges(
    salaryMin: number | undefined,
    salaryMax: number | undefined,
    expMin: number | undefined,
    expMax: number | undefined,
    deadline: Date | null,
    requireFutureDeadline: boolean,
  ) {
    if (salaryMin !== undefined && salaryMax !== undefined && salaryMax < salaryMin) {
      throw new BadRequestException('salaryMax cannot be less than salaryMin.');
    }
    if (expMin !== undefined && expMax !== undefined && expMax < expMin) {
      throw new BadRequestException('experienceMaxYrs cannot be less than experienceMinYrs.');
    }
    if (requireFutureDeadline && deadline && deadline <= new Date()) {
      throw new BadRequestException('applicationDeadline must be in the future.');
    }
  }

  private async validateCompanyForPosting(
    dto: CreateJobDto,
    ctx: ViewerJobContext,
  ): Promise<string | null> {
    let targetCompanyId = dto.companyId;
    if (!targetCompanyId && !ctx.isSuperAdmin && ctx.recruiterCompanyIds.size === 1) {
      targetCompanyId = [...ctx.recruiterCompanyIds][0];
    }

    if (targetCompanyId) {
      let company = await this.prisma.company.findUnique({
        where: { id: targetCompanyId },
        select: { id: true, ownerUserId: true, verificationStatus: true },
      });
      if (!company) throw new BadRequestException('Company not found.');

      if (!ctx.isSuperAdmin) {
        if (!ctx.recruiterCompanyIds.has(company.id)) {
          throw new ForbiddenException('You are not an active recruiter for this company.');
        }

        // Auto-heal: if the owner recruiter was already approved by Super Admin
        // while their company remained PENDING from earlier onboarding, approve it now.
        if (
          company.verificationStatus === VerificationStatus.PENDING &&
          company.ownerUserId
        ) {
          const ownerVer = await this.prisma.accountVerification.findUnique({
            where: { userId: company.ownerUserId },
            select: { primaryRole: true, status: true },
          });
          if (
            ownerVer?.primaryRole === RoleType.RECRUITER &&
            ownerVer.status === VerificationStatus.APPROVED
          ) {
            company = await this.prisma.company.update({
              where: { id: company.id },
              data: {
                verificationStatus: VerificationStatus.APPROVED,
                verifiedAt: new Date(),
                rejectionReason: null,
              },
              select: { id: true, ownerUserId: true, verificationStatus: true },
            });
          }
        }

        if (company.verificationStatus !== VerificationStatus.APPROVED) {
          throw new ForbiddenException(
            'Your company must be verified by Super Admin before posting jobs.',
          );
        }
      }
      return company.id;
    }

    const isAnyAdmin = ctx.isSuperAdmin || ctx.adminOrgIds.size > 0 || ctx.staffCollegeIds.size > 0;
    if (!isAnyAdmin) {
      throw new BadRequestException(
        'A verified companyId is required for recruiters to post jobs.',
      );
    }
    if (!dto.externalCompanyName?.trim()) {
      throw new BadRequestException(
        'Provide either companyId or externalCompanyName.',
      );
    }
    return null;
  }

  private async validateJobTargeting(
    scope: VisibilityScope,
    rawOrgId: string | undefined,
    rawTargets: JobTargetInputDto[] | undefined,
    ctx: ViewerJobContext,
  ): Promise<{ organizationId: string | null; dedupedTargets: JobTargetInputDto[] }> {
    if (scope === VisibilityScope.GLOBAL) {
      return { organizationId: null, dedupedTargets: [] };
    }

    if (scope === VisibilityScope.ORGANIZATION) {
      if (!rawOrgId) {
        throw new BadRequestException(
          'organizationId is required when visibilityScope is ORGANIZATION.',
        );
      }
      const org = await this.prisma.organization.findUnique({
        where: { id: rawOrgId },
        select: { id: true },
      });
      if (!org) throw new BadRequestException('Organization not found.');

      const canTarget =
        ctx.isSuperAdmin || ctx.adminOrgIds.has(rawOrgId) || ctx.recruiterCompanyIds.size > 0;
      if (!canTarget) {
        throw new ForbiddenException('You are not authorized to target this organization.');
      }
      return { organizationId: rawOrgId, dedupedTargets: [] };
    }

    if (scope === VisibilityScope.SELECTED_COLLEGES) {
      if (!rawTargets || rawTargets.length === 0) {
        throw new BadRequestException(
          'At least one target college is required when visibilityScope is SELECTED_COLLEGES.',
        );
      }

      const uniqueMap = new Map<string, JobTargetInputDto>();
      for (const t of rawTargets) {
        const key = `${t.collegeId}:${t.departmentId ?? ''}:${t.batchId ?? ''}`;
        if (!uniqueMap.has(key)) uniqueMap.set(key, t);
      }
      const dedupedTargets = [...uniqueMap.values()];

      const collegeIds = [...new Set(dedupedTargets.map((t) => t.collegeId))];
      const deptIds = [
        ...new Set(dedupedTargets.map((t) => t.departmentId).filter((v): v is string => Boolean(v))),
      ];
      const batchIds = [
        ...new Set(dedupedTargets.map((t) => t.batchId).filter((v): v is string => Boolean(v))),
      ];

      const [colleges, depts, batches] = await Promise.all([
        this.prisma.college.findMany({ where: { id: { in: collegeIds } }, select: { id: true } }),
        deptIds.length > 0
          ? this.prisma.department.findMany({
              where: { id: { in: deptIds } },
              select: { id: true, collegeId: true },
            })
          : Promise.resolve([] as { id: string; collegeId: string }[]),
        batchIds.length > 0
          ? this.prisma.batch.findMany({
              where: { id: { in: batchIds } },
              select: { id: true, collegeId: true },
            })
          : Promise.resolve([] as { id: string; collegeId: string }[]),
      ]);

      const validCollegeSet = new Set(colleges.map((c) => c.id));
      const deptMap = new Map(depts.map((d) => [d.id, d.collegeId]));
      const batchMap = new Map(batches.map((b) => [b.id, b.collegeId]));

      const settingsMap = await this.hierarchyScope.getCollegeSettingsMap(collegeIds);
      for (const t of dedupedTargets) {
        if (!validCollegeSet.has(t.collegeId)) {
          throw new BadRequestException(`College not found: ${t.collegeId}`);
        }
        if (t.departmentId && deptMap.get(t.departmentId) !== t.collegeId) {
          throw new BadRequestException('Department does not belong to the specified college.');
        }
        if (t.batchId && batchMap.get(t.batchId) !== t.collegeId) {
          throw new BadRequestException('Batch does not belong to the specified college.');
        }
        if (
          !ctx.isSuperAdmin &&
          !ctx.staffCollegeIds.has(t.collegeId) &&
          settingsMap.get(t.collegeId)?.allowExternalJobs === false
        ) {
          throw new ForbiddenException(
            'This college has disabled external job submissions in its settings.',
          );
        }
      }

      return { organizationId: null, dedupedTargets };
    }

    throw new BadRequestException(
      'Jobs support only GLOBAL, ORGANIZATION, or SELECTED_COLLEGES visibility.',
    );
  }

  private canModerateFullScope(
    scope: VisibilityScope,
    organizationId: string | null,
    collegeIds: string[],
    ctx: ViewerJobContext,
  ): boolean {
    if (ctx.isSuperAdmin) return true;
    if (scope === VisibilityScope.GLOBAL) return false;
    if (scope === VisibilityScope.ORGANIZATION) {
      return Boolean(organizationId && ctx.adminOrgIds.has(organizationId));
    }
    if (scope === VisibilityScope.SELECTED_COLLEGES) {
      return collegeIds.length > 0 && collegeIds.every((id) => ctx.staffCollegeIds.has(id));
    }
    return false;
  }

  private canManageJobApplications(
    job: {
      postedByUserId: string;
      companyId: string | null;
      visibilityScope: VisibilityScope;
      organizationId: string | null;
      targets: { collegeId: string }[];
    },
    ctx: ViewerJobContext,
  ): boolean {
    if (ctx.isSuperAdmin) return true;
    if (ctx.userId && job.postedByUserId === ctx.userId) return true;
    if (job.companyId && ctx.recruiterCompanyIds.has(job.companyId)) return true;
    return this.canModerateFullScope(
      job.visibilityScope,
      job.organizationId,
      job.targets.map((t) => t.collegeId),
      ctx,
    );
  }

  private buildVisibilityWhere(ctx: ViewerJobContext): Prisma.JobWhereInput {
    if (!ctx.userId) return { visibilityScope: VisibilityScope.GLOBAL };
    if (ctx.isSuperAdmin) return {};

    const orClauses: Prisma.JobWhereInput[] = [
      { postedByUserId: ctx.userId },
      { visibilityScope: VisibilityScope.GLOBAL },
    ];

    if (ctx.recruiterCompanyIds.size > 0) {
      orClauses.push({ companyId: { in: [...ctx.recruiterCompanyIds] } });
    }

    const orgIds = [...new Set([...ctx.adminOrgIds, ...ctx.memberOrgIds])];
    if (orgIds.length > 0) {
      orClauses.push({
        visibilityScope: VisibilityScope.ORGANIZATION,
        organizationId: { in: orgIds },
      });
    }

    const targetMatches: Prisma.JobTargetWhereInput[] = [];
    if (ctx.staffCollegeIds.size > 0) {
      targetMatches.push({ collegeId: { in: [...ctx.staffCollegeIds] } });
    }
    for (const rec of ctx.approvedEduRecords) {
      targetMatches.push({
        collegeId: rec.collegeId,
        AND: [
          rec.departmentId
            ? { OR: [{ departmentId: null }, { departmentId: rec.departmentId }] }
            : { departmentId: null },
          rec.batchId
            ? { OR: [{ batchId: null }, { batchId: rec.batchId }] }
            : { batchId: null },
        ],
      });
    }
    if (targetMatches.length > 0) {
      orClauses.push({
        visibilityScope: VisibilityScope.SELECTED_COLLEGES,
        targets: { some: { OR: targetMatches } },
      });
    }

    return { OR: orClauses };
  }

  private assertCanViewJob(job: JobWithRelations, ctx: ViewerJobContext) {
    const isManager = this.canManageJobApplications(job, ctx);

    if (job.status !== JobStatus.OPEN) {
      if (isManager) return;
      throw new NotFoundException('Job not found.');
    }

    if (isManager || job.visibilityScope === VisibilityScope.GLOBAL) return;

    if (job.visibilityScope === VisibilityScope.ORGANIZATION) {
      if (job.organizationId && ctx.memberOrgIds.has(job.organizationId)) return;
      throw new ForbiddenException('This job is restricted to its organization.');
    }

    if (job.visibilityScope === VisibilityScope.SELECTED_COLLEGES) {
      const allowed = job.targets.some(
        (t) =>
          ctx.staffCollegeIds.has(t.collegeId) ||
          ctx.approvedEduRecords.some(
            (rec) =>
              rec.collegeId === t.collegeId &&
              (!t.departmentId || t.departmentId === rec.departmentId) &&
              (!t.batchId || t.batchId === rec.batchId),
          ),
      );
      if (allowed) return;
      throw new ForbiddenException('This job is restricted to selected colleges/batches.');
    }

    throw new ForbiddenException('You do not have access to this job.');
  }

  private async buildViewerContext(viewer: AuthUser | null): Promise<ViewerJobContext> {
    const base = await this.hierarchyScope.buildViewerContext(viewer);
    if (!viewer) {
      return { ...base, recruiterCompanyIds: new Set() };
    }

    const recruiterRows = await this.prisma.companyRecruiter.findMany({
      where: { userId: viewer.id, isActive: true },
      select: { companyId: true },
    });

    return {
      ...base,
      recruiterCompanyIds: new Set(recruiterRows.map((r) => r.companyId)),
    };
  }

  private sanitizeSkills(skills?: string[]): string[] {
    if (!skills || skills.length === 0) return [];
    const seen = new Set<string>();
    for (const raw of skills) {
      const clean = raw.trim().toLowerCase();
      if (clean) seen.add(clean);
    }
    return [...seen].slice(0, 25);
  }

  private async generateUniqueSlug(title: string): Promise<string> {
    const base = toSlug(title).slice(0, 100);
    const exists = await this.prisma.job.findUnique({ where: { slug: base }, select: { id: true } });
    return exists ? withRandomSuffix(base) : base;
  }

  private async hydrateJobs(
    jobs: JobWithRelations[],
    viewerId: string | null,
    includeDetails: boolean,
  ): Promise<JobHydrated[]> {
    if (jobs.length === 0) return [];

    const jobIds = jobs.map((j) => j.id);
    const [savedRows, appRows] = viewerId
      ? await Promise.all([
          this.prisma.jobBookmark.findMany({
            where: { userId: viewerId, jobId: { in: jobIds } },
            select: { jobId: true },
          }),
          this.prisma.jobApplication.findMany({
            where: { applicantId: viewerId, jobId: { in: jobIds } },
            select: { jobId: true, status: true },
          }),
        ])
      : [
          [] as { jobId: string }[],
          [] as { jobId: string; status: JobApplicationStatus }[],
        ];

    const savedSet = new Set(savedRows.map((s) => s.jobId));
    const appStatusMap = new Map(appRows.map((a) => [a.jobId, a.status] as const));

    return jobs.map((j) => {
      const appStatus = appStatusMap.get(j.id) ?? null;
      return {
        id: j.id,
        title: j.title,
        slug: j.slug,
        ...(includeDetails ? { description: j.description, requirements: j.requirements } : {}),
        company: j.company
          ? {
              id: j.company.id,
              name: j.company.name,
              slug: j.company.slug,
              logoUrl: j.company.logoUrl,
              industry: j.company.industry,
              headquarters: j.company.headquarters,
            }
          : null,
        companyName: j.company?.name ?? j.externalCompanyName ?? 'Unknown',
        employmentType: j.employmentType,
        workMode: j.workMode,
        location: j.location,
        salaryMin: j.salaryMin,
        salaryMax: j.salaryMax,
        salaryCurrency: j.salaryCurrency,
        experienceMinYrs: j.experienceMinYrs,
        experienceMaxYrs: j.experienceMaxYrs,
        skills: j.skills,
        openings: j.openings,
        applicationDeadline: j.applicationDeadline,
        externalApplyUrl: j.externalApplyUrl,
        allowInternalApply: j.allowInternalApply,
        visibilityScope: j.visibilityScope,
        status: j.status,
        rejectionReason: j.rejectionReason,
        publishedAt: j.publishedAt,
        reviewedAt: j.reviewedAt,
        createdAt: j.createdAt,
        updatedAt: j.updatedAt,
        postedBy: {
          id: j.postedBy.id,
          fullName: j.postedBy.fullName,
          headline: j.postedBy.profile?.headline ?? null,
          profileImageUrl: j.postedBy.profile?.profileImageUrl ?? null,
        },
        organization: j.organization,
        targets: j.targets.map((t) => ({
          college: t.college,
          department: t.department,
          batch: t.batch,
        })),
        counts: {
          applications: j._count.applications,
          saved: j._count.savedBy,
        },
        isSaved: viewerId ? savedSet.has(j.id) : false,
        hasApplied: Boolean(appStatus && appStatus !== JobApplicationStatus.WITHDRAWN),
        myApplicationStatus: appStatus,
      };
    });
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  CompanyRecruiterRole,
  CompanySize,
  NotificationType,
  OrganizationType,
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
import { toSlug, withRandomSuffix } from '../../common/utils/slug.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  ALLOWED_VERIFICATION_FIELD_KEYS,
  ListOnboardingSignupsQueryDto,
  OnboardingDetailsDto,
  ReviewOnboardingDto,
} from './dto/onboarding.dto.js';

const ROLE_PRIORITY: RoleType[] = [
  RoleType.COLLEGE_ADMIN,
  RoleType.ORG_ADMIN,
  RoleType.STUDENT,
  RoleType.ALUMNI,
  RoleType.RECRUITER,
  RoleType.ADVERTISER,
  RoleType.PROFESSIONAL,
];

const DOSSIER_USER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  mobileNumber: true,
  accountStatus: true,
  emailVerifiedAt: true,
  mobileVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
  roles: {
    select: {
      id: true,
      role: true,
      scopeType: true,
      scopeId: true,
    },
  },
  profile: {
    select: {
      headline: true,
      biography: true,
      profileImageUrl: true,
      currentLocation: true,
      currentCompany: true,
      currentDesignation: true,
      websiteUrl: true,
      linkedinUrl: true,
      completionPercent: true,
    },
  },
  educationRecords: {
    orderBy: { createdAt: 'desc' as const },
    select: {
      id: true,
      collegeId: true,
      departmentId: true,
      courseId: true,
      batchId: true,
      enrollmentNumber: true,
      startYear: true,
      endYear: true,
      isCurrentStudent: true,
      verificationStatus: true,
      remarks: true,
      documentUrl: true,
      reviewedAt: true,
      createdAt: true,
      college: { select: { id: true, name: true, city: true } },
      department: { select: { id: true, name: true, code: true } },
      course: { select: { id: true, name: true } },
      batch: { select: { id: true, graduationYear: true, label: true } },
    },
  },
  ownedCompanies: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      id: true,
      name: true,
      slug: true,
      industry: true,
      companySize: true,
      website: true,
      headquarters: true,
      verificationStatus: true,
      rejectionReason: true,
    },
  },
  ownedColleges: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      id: true,
      name: true,
      slug: true,
      city: true,
      state: true,
      website: true,
      verificationStatus: true,
    },
  },
  ownedOrganizations: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      id: true,
      name: true,
      slug: true,
      type: true,
      website: true,
      verificationStatus: true,
    },
  },
  accountVerification: {
    select: {
      id: true,
      primaryRole: true,
      status: true,
      details: true,
      documentUrl: true,
      flaggedFields: true,
      remarks: true,
      attemptCount: true,
      submittedAt: true,
      resubmittedAt: true,
      reviewedAt: true,
      createdAt: true,
      updatedAt: true,
      reviewedBy: {
        select: { id: true, fullName: true, email: true },
      },
    },
  },
} satisfies Prisma.UserSelect;

type DossierUserRow = Prisma.UserGetPayload<{
  select: typeof DOSSIER_USER_SELECT;
}>;

@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async getMyOnboarding(actor: AuthUser) {
    const user = await this.prisma.user.findUnique({
      where: { id: actor.id },
      select: DOSSIER_USER_SELECT,
    });
    if (!user) throw new NotFoundException('User not found.');
    return this.formatDossierWithMeta(user);
  }

  async saveMyOnboarding(
    dto: OnboardingDetailsDto,
    actor: AuthUser,
    isResubmit: boolean,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: actor.id },
      select: DOSSIER_USER_SELECT,
    });
    if (!user) throw new NotFoundException('User not found.');

    const primaryRole = this.detectPrimaryRole(user);
    const existingVerPre = user.accountVerification;
    const prevPreDetails =
      existingVerPre?.details &&
      typeof existingVerPre.details === 'object' &&
      !Array.isArray(existingVerPre.details)
        ? (existingVerPre.details as Record<string, unknown>)
        : {};

    const isStudentOrAlumni =
      primaryRole === RoleType.STUDENT || primaryRole === RoleType.ALUMNI;
    const isProfessional = primaryRole === RoleType.PROFESSIONAL;
    const isRecruiter = primaryRole === RoleType.RECRUITER;
    const isCollegeAdminSignup = primaryRole === RoleType.COLLEGE_ADMIN;

    const effectiveAffiliation = isProfessional
      ? (dto.affiliation ??
          (prevPreDetails.affiliation as 'CAMPUS_STAFF' | 'EXTERNAL' | undefined))
      : undefined;
    const isCampusStaff = isProfessional && effectiveAffiliation === 'CAMPUS_STAFF';
    const isExternalProfessional = isProfessional && effectiveAffiliation === 'EXTERNAL';

    // Validate optional parent organization for College Admin signup
    if (isCollegeAdminSignup && dto.organizationId) {
      const parentOrg = await this.prisma.organization.findFirst({
        where: {
          id: dto.organizationId,
          verificationStatus: VerificationStatus.APPROVED,
        },
        select: { id: true },
      });
      if (!parentOrg) {
        throw new BadRequestException('Selected parent organization was not found.');
      }
    }

    let resolvedCollegeId = isExternalProfessional ? undefined : dto.collegeId;
    if (
      !resolvedCollegeId &&
      (isStudentOrAlumni || isCampusStaff) &&
      this.systemConfig.isSingleCollegeMode()
    ) {
      resolvedCollegeId = (await this.systemConfig.getDefaultCollegeId()) ?? undefined;
    }

    if (resolvedCollegeId && !isCollegeAdminSignup) {
      const college = await this.prisma.college.findUnique({
        where: { id: resolvedCollegeId },
        select: { id: true },
      });
      if (!college) {
        throw new BadRequestException('Selected college was not found.');
      }
      if (dto.departmentId) {
        const dept = await this.prisma.department.findFirst({
          where: { id: dto.departmentId, collegeId: resolvedCollegeId },
          select: { id: true },
        });
        if (!dept) {
          throw new BadRequestException('Selected department does not belong to that college.');
        }
      }
      if (dto.courseId) {
        const course = await this.prisma.course.findFirst({
          where: { id: dto.courseId, collegeId: resolvedCollegeId },
          select: { id: true, departmentId: true },
        });
        if (!course) {
          throw new BadRequestException('Selected course does not belong to that college.');
        }
        // Enforce Department -> Course link integrity when course is linked to a specific department
        if (dto.departmentId && course.departmentId && course.departmentId !== dto.departmentId) {
          throw new BadRequestException(
            'Selected course does not belong to the chosen department.',
          );
        }
      }
      if (dto.batchId) {
        const batch = await this.prisma.batch.findFirst({
          where: { id: dto.batchId, collegeId: resolvedCollegeId },
          select: { id: true },
        });
        if (!batch) {
          throw new BadRequestException('Selected batch does not belong to that college.');
        }
      }
    }

    if (dto.mobileNumber && dto.mobileNumber !== user.mobileNumber) {
      const clash = await this.prisma.user.findFirst({
        where: { mobileNumber: dto.mobileNumber, id: { not: user.id } },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException('That mobile number is already registered with another account.');
      }
    }

    const existingVer = user.accountVerification;
    const prevDetails =
      existingVer?.details &&
      typeof existingVer.details === 'object' &&
      !Array.isArray(existingVer.details)
        ? (existingVer.details as Record<string, unknown>)
        : {};
    const hadNoDetailsBefore = Object.keys(prevDetails).length === 0;

    const mergedDetails: Record<string, unknown> = { ...prevDetails };
    const fieldsToSync: Array<keyof OnboardingDetailsDto> = [
      'affiliation',
      'employeeId',
      'joiningYear',
      'collegeId',
      'departmentId',
      'courseId',
      'batchId',
      'enrollmentNumber',
      'startYear',
      'endYear',
      'isCurrentStudent',
      'currentCompany',
      'currentDesignation',
      'currentLocation',
      'headline',
      'linkedinUrl',
      'companyName',
      'companyWebsite',
      'industry',
      'companySize',
      'headquarters',
      'businessName',
      'businessCategory',
      'businessWebsite',
      'campaignPurpose',
      // College Admin & Organization Admin details (entities created only on approval)
      'collegeName',
      'organizationId',
      'institutionType',
      'establishmentYear',
      'collegeAddress',
      'collegeCity',
      'collegeState',
      'collegeWebsite',
      'collegeDescription',
      'orgName',
      'orgType',
      'orgWebsite',
      'orgDescription',
    ];

    for (const key of fieldsToSync) {
      if (dto[key] !== undefined) {
        mergedDetails[key] = dto[key];
      }
    }
    if (isExternalProfessional && dto.affiliation === 'EXTERNAL') {
      delete mergedDetails.collegeId;
      delete mergedDetails.departmentId;
      delete mergedDetails.employeeId;
      delete mergedDetails.joiningYear;
    } else if (isCampusStaff && dto.affiliation === 'CAMPUS_STAFF') {
      if (dto.currentCompany === undefined) delete mergedDetails.currentCompany;
      if (dto.currentLocation === undefined) delete mergedDetails.currentLocation;
    }
    if (resolvedCollegeId && !isCollegeAdminSignup) {
      mergedDetails.collegeId = resolvedCollegeId;
    }

    const nextDocUrl =
      dto.documentUrl !== undefined ? dto.documentUrl : existingVer?.documentUrl ?? null;

    await this.prisma.$transaction(async (tx) => {
      if (dto.mobileNumber !== undefined) {
        await tx.user.update({
          where: { id: user.id },
          data: { mobileNumber: dto.mobileNumber },
        });
      }

      const profileData: Prisma.UserProfileUpdateInput = {
        ...(dto.currentCompany !== undefined ? { currentCompany: dto.currentCompany } : {}),
        ...(dto.currentDesignation !== undefined
          ? { currentDesignation: dto.currentDesignation }
          : {}),
        ...(dto.currentLocation !== undefined ? { currentLocation: dto.currentLocation } : {}),
        ...(dto.headline !== undefined ? { headline: dto.headline } : {}),
        ...(dto.linkedinUrl !== undefined ? { linkedinUrl: dto.linkedinUrl } : {}),
        ...(dto.headquarters !== undefined && dto.currentLocation === undefined
          ? { currentLocation: dto.headquarters }
          : {}),
        ...(dto.collegeCity !== undefined && dto.currentLocation === undefined
          ? {
              currentLocation: [dto.collegeCity, dto.collegeState]
                .filter(Boolean)
                .join(', '),
            }
          : {}),
        ...(dto.companyName !== undefined && dto.currentCompany === undefined
          ? { currentCompany: dto.companyName }
          : {}),
        ...(dto.businessName !== undefined && dto.currentCompany === undefined
          ? { currentCompany: dto.businessName }
          : {}),
        ...(dto.collegeName !== undefined && dto.currentCompany === undefined
          ? { currentCompany: dto.collegeName }
          : {}),
        ...(dto.orgName !== undefined && dto.currentCompany === undefined
          ? { currentCompany: dto.orgName }
          : {}),
        ...(dto.businessWebsite !== undefined
          ? { websiteUrl: dto.businessWebsite }
          : dto.companyWebsite !== undefined
            ? { websiteUrl: dto.companyWebsite }
            : dto.collegeWebsite !== undefined
              ? { websiteUrl: dto.collegeWebsite }
              : dto.orgWebsite !== undefined
                ? { websiteUrl: dto.orgWebsite }
                : {}),
      };

      if (Object.keys(profileData).length > 0) {
        await tx.userProfile.upsert({
          where: { userId: user.id },
          update: profileData,
          create: {
            userId: user.id,
            ...(profileData as Omit<Prisma.UserProfileUncheckedCreateInput, 'userId'>),
          },
        });
      }

      if (isStudentOrAlumni && resolvedCollegeId) {
        const latestEdu = user.educationRecords[0];
        const eduPayload = {
          collegeId: resolvedCollegeId,
          ...(dto.departmentId !== undefined ? { departmentId: dto.departmentId } : {}),
          ...(dto.courseId !== undefined ? { courseId: dto.courseId } : {}),
          ...(dto.batchId !== undefined ? { batchId: dto.batchId } : {}),
          ...(dto.enrollmentNumber !== undefined
            ? { enrollmentNumber: dto.enrollmentNumber }
            : {}),
          ...(dto.startYear !== undefined ? { startYear: dto.startYear } : {}),
          ...(dto.endYear !== undefined ? { endYear: dto.endYear } : {}),
          ...(dto.isCurrentStudent !== undefined
            ? { isCurrentStudent: dto.isCurrentStudent }
            : { isCurrentStudent: primaryRole === RoleType.STUDENT }),
          ...(nextDocUrl !== null ? { documentUrl: nextDocUrl } : {}),
        };

        if (latestEdu && latestEdu.verificationStatus !== VerificationStatus.APPROVED) {
          await tx.educationRecord.update({
            where: { id: latestEdu.id },
            data: {
              ...eduPayload,
              ...(isResubmit
                ? {
                    verificationStatus: VerificationStatus.PENDING,
                    remarks: null,
                    reviewedById: null,
                    reviewedAt: null,
                  }
                : {}),
            },
          });
        } else if (!latestEdu) {
          await tx.educationRecord.create({
            data: {
              userId: user.id,
              ...eduPayload,
              verificationStatus: VerificationStatus.PENDING,
            },
          });
        }
      }

      if (isRecruiter && (dto.companyName || user.ownedCompanies.length > 0)) {
        const existingComp = user.ownedCompanies[0];
        const compName = (dto.companyName ?? existingComp?.name ?? '').trim();

        if (existingComp && existingComp.verificationStatus !== VerificationStatus.APPROVED) {
          await tx.company.update({
            where: { id: existingComp.id },
            data: {
              ...(dto.companyName ? { name: compName } : {}),
              ...(dto.companyWebsite !== undefined ? { website: dto.companyWebsite } : {}),
              ...(dto.industry !== undefined ? { industry: dto.industry } : {}),
              ...(dto.companySize !== undefined
                ? { companySize: dto.companySize as CompanySize }
                : {}),
              ...(dto.headquarters !== undefined
                ? { headquarters: dto.headquarters }
                : {}),
              ...(isResubmit
                ? {
                    verificationStatus: VerificationStatus.PENDING,
                    rejectionReason: null,
                  }
                : {}),
            },
          });
        } else if (!existingComp && compName) {
          const base = toSlug(compName).slice(0, 100) || 'company';
          const existsSlug = await tx.company.findUnique({
            where: { slug: base },
            select: { id: true },
          });
          const slug = existsSlug ? withRandomSuffix(base) : base;

          await tx.company.create({
            data: {
              name: compName,
              slug,
              website: dto.companyWebsite ?? null,
              industry: dto.industry ?? null,
              companySize: (dto.companySize as CompanySize | undefined) ?? null,
              headquarters: dto.headquarters ?? null,
              ownerUserId: user.id,
              verificationStatus: VerificationStatus.PENDING,
              recruiters: {
                create: {
                  userId: user.id,
                  role: CompanyRecruiterRole.OWNER,
                  isActive: true,
                },
              },
            },
          });
        }
      }

      const shouldResetToPending =
        isResubmit ||
        existingVer?.status === VerificationStatus.CLARIFICATION_REQUIRED ||
        existingVer?.status === VerificationStatus.REJECTED;

      if (existingVer) {
        await tx.accountVerification.update({
          where: { id: existingVer.id },
          data: {
            primaryRole,
            details: mergedDetails as Prisma.InputJsonValue,
            documentUrl: nextDocUrl,
            ...(shouldResetToPending
              ? {
                  status: VerificationStatus.PENDING,
                  flaggedFields: [],
                  remarks: null,
                  reviewedById: null,
                  reviewedAt: null,
                  resubmittedAt: new Date(),
                  attemptCount: existingVer.attemptCount + 1,
                }
              : {}),
          },
        });
      } else {
        await tx.accountVerification.create({
          data: {
            userId: user.id,
            primaryRole,
            status:
              user.accountStatus === AccountStatus.ACTIVE
                ? VerificationStatus.APPROVED
                : VerificationStatus.PENDING,
            details: mergedDetails as Prisma.InputJsonValue,
            documentUrl: nextDocUrl,
            flaggedFields: [],
            attemptCount: 1,
          },
        });
      }
    });

    if (
      isResubmit ||
      existingVer?.status === VerificationStatus.CLARIFICATION_REQUIRED ||
      existingVer?.status === VerificationStatus.REJECTED
    ) {
      void this.notifyApprovers(
        user.id,
        user.fullName,
        primaryRole,
        true,
        resolvedCollegeId ?? user.educationRecords[0]?.collegeId ?? null,
      ).catch(() => undefined);
    } else if (!existingVer || hadNoDetailsBefore) {
      void this.notifyApprovers(
        user.id,
        user.fullName,
        primaryRole,
        false,
        resolvedCollegeId ?? user.educationRecords[0]?.collegeId ?? null,
      ).catch(() => undefined);
    }

    const updated = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: DOSSIER_USER_SELECT,
    });
    return this.formatDossierWithMeta(updated);
  }

  async listSignups(query: ListOnboardingSignupsQueryDto, actor: AuthUser) {
    const ctx = await this.assertCanManageSignups(actor);

    const { page, limit, search, verificationStatus, accountStatus, role } = query;

    const verificationWhere: Prisma.UserWhereInput | null = (() => {
      if (!verificationStatus) return null;
      if (verificationStatus === VerificationStatus.PENDING) {
        return {
          OR: [
            { accountVerification: { status: VerificationStatus.PENDING } },
            {
              accountVerification: null,
              accountStatus: AccountStatus.PENDING_VERIFICATION,
            },
          ],
        };
      }
      if (verificationStatus === VerificationStatus.APPROVED) {
        return {
          OR: [
            { accountVerification: { status: VerificationStatus.APPROVED } },
            {
              accountVerification: null,
              accountStatus: AccountStatus.ACTIVE,
            },
          ],
        };
      }
      return { accountVerification: { status: verificationStatus } };
    })();

    const where: Prisma.UserWhereInput = {
      AND: [
        { accountStatus: { not: AccountStatus.DELETED } },
        ...(!role
          ? [{ NOT: { roles: { some: { role: RoleType.SUPER_ADMIN } } } }]
          : []),
        ...(!ctx.isSuperAdmin
          ? [
              {
                NOT: {
                  accountVerification: {
                    primaryRole: {
                      in: [RoleType.COLLEGE_ADMIN, RoleType.ORG_ADMIN],
                    },
                  },
                },
              },
            ]
          : []),
        ...(accountStatus ? [{ accountStatus }] : []),
        ...(role
          ? [
              {
                OR: [
                  { roles: { some: { role } } },
                  { accountVerification: { primaryRole: role } },
                ],
              },
            ]
          : []),
        ...(verificationWhere ? [verificationWhere] : []),
        ...(search
          ? [
              {
                OR: [
                  { fullName: { contains: search.trim(), mode: 'insensitive' as const } },
                  { email: { contains: search.trim(), mode: 'insensitive' as const } },
                  { mobileNumber: { contains: search.trim(), mode: 'insensitive' as const } },
                ],
              },
            ]
          : []),
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        select: DOSSIER_USER_SELECT,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items: await this.formatDossiersWithMeta(rows),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getAdminDossier(targetUserId: string, actor: AuthUser) {
    const ctx = await this.assertCanManageSignups(actor);
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: DOSSIER_USER_SELECT,
    });
    if (!user) throw new NotFoundException('User not found.');

    const primaryRole = this.detectPrimaryRole(user);
    if (
      !ctx.isSuperAdmin &&
      (primaryRole === RoleType.COLLEGE_ADMIN || primaryRole === RoleType.ORG_ADMIN)
    ) {
      throw new ForbiddenException(
        'Only Super Admin can inspect College Admin or Organization Admin signups.',
      );
    }

    return this.formatDossierWithMeta(user);
  }

  async reviewSignup(
    targetUserId: string,
    dto: ReviewOnboardingDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    if (targetUserId === actor.id) {
      throw new BadRequestException('You cannot review your own account.');
    }

    const ctx = await this.assertCanManageSignups(actor);

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: DOSSIER_USER_SELECT,
    });
    if (!target) throw new NotFoundException('User not found.');

    const primaryRole = this.detectPrimaryRole(target);
    const targetRoles = new Set(target.roles.map((r) => r.role));
    if (
      !ctx.isSuperAdmin &&
      (primaryRole === RoleType.COLLEGE_ADMIN ||
        primaryRole === RoleType.ORG_ADMIN ||
        targetRoles.has(RoleType.SUPER_ADMIN) ||
        targetRoles.has(RoleType.ORG_ADMIN) ||
        targetRoles.has(RoleType.COLLEGE_ADMIN))
    ) {
      throw new ForbiddenException(
        'Only Super Admin can review College Admin or Organization Admin accounts.',
      );
    }

    const allowedSet = new Set<string>(ALLOWED_VERIFICATION_FIELD_KEYS);
    const cleanedFlagged = (dto.flaggedFields ?? [])
      .map((f) => f.trim())
      .filter((f) => allowedSet.has(f));

    if (dto.status === VerificationStatus.CLARIFICATION_REQUIRED) {
      if (cleanedFlagged.length === 0 && !dto.remarks?.trim()) {
        throw new BadRequestException(
          'Select at least one field to request or provide remarks for the user.',
        );
      }
    }

    if (dto.status === VerificationStatus.REJECTED && !dto.remarks?.trim()) {
      throw new BadRequestException(
        'Please provide a reason remark when rejecting a signup.',
      );
    }

    const storedDetails =
      target.accountVerification?.details &&
      typeof target.accountVerification.details === 'object' &&
      !Array.isArray(target.accountVerification.details)
        ? { ...(target.accountVerification.details as Record<string, unknown>) }
        : {};

    // Validate required institution name BEFORE creating College / Organization on approval
    if (dto.status === VerificationStatus.APPROVED) {
      if (primaryRole === RoleType.COLLEGE_ADMIN && target.ownedColleges.length === 0) {
        const cName =
          typeof storedDetails.collegeName === 'string'
            ? storedDetails.collegeName.trim()
            : '';
        if (cName.length < 2) {
          throw new BadRequestException(
            'College Name is required before approving a College Admin signup. Use "Request Details / Fix" to ask for the College Name.',
          );
        }
        if (
          typeof storedDetails.organizationId === 'string' &&
          storedDetails.organizationId.trim()
        ) {
          const parentOrg = await this.prisma.organization.findUnique({
            where: { id: storedDetails.organizationId.trim() },
            select: { id: true },
          });
          if (!parentOrg) {
            throw new BadRequestException(
              'Selected parent organization no longer exists.',
            );
          }
        }
      }

      if (primaryRole === RoleType.ORG_ADMIN && target.ownedOrganizations.length === 0) {
        const oName =
          typeof storedDetails.orgName === 'string'
            ? storedDetails.orgName.trim()
            : '';
        if (oName.length < 2) {
          throw new BadRequestException(
            'Organization Name is required before approving an Organization Admin signup. Use "Request Details / Fix" to ask for the Organization Name.',
          );
        }
      }
    }

    const isStudentOrAlumni =
      targetRoles.has(RoleType.STUDENT) || targetRoles.has(RoleType.ALUMNI);
    const defaultCollegeId =
      dto.status === VerificationStatus.APPROVED &&
      this.systemConfig.isSingleCollegeMode() &&
      isStudentOrAlumni
        ? await this.systemConfig.getDefaultCollegeId()
        : null;

    const { createdCollege, createdOrganization } = await this.prisma.$transaction(
      async (tx): Promise<{
        createdCollege: { id: string; name: string } | null;
        createdOrganization: { id: string; name: string } | null;
      }> => {
        let createdCollege: { id: string; name: string } | null = null;
        let createdOrganization: { id: string; name: string } | null = null;
      const now = new Date();
      const remarks = dto.remarks?.trim() || null;

      if (dto.status === VerificationStatus.APPROVED) {
        // 1. COLLEGE_ADMIN approval -> atomically create verified College + CollegeSettings + scoped role
        if (primaryRole === RoleType.COLLEGE_ADMIN) {
          let collegeId = target.ownedColleges[0]?.id ?? null;
          let collegeName = target.ownedColleges[0]?.name ?? '';

          if (!collegeId) {
            collegeName = String(storedDetails.collegeName).trim();
            const baseSlug = toSlug(collegeName).slice(0, 100);
            const slugExists = await tx.college.findUnique({
              where: { slug: baseSlug },
              select: { id: true },
            });
            const slug = slugExists ? withRandomSuffix(baseSlug) : baseSlug;

            const estYear =
              typeof storedDetails.establishmentYear === 'number'
                ? storedDetails.establishmentYear
                : typeof storedDetails.establishmentYear === 'string' &&
                    storedDetails.establishmentYear.trim() !== ''
                  ? Number(storedDetails.establishmentYear)
                  : null;

            const college = await tx.college.create({
              data: {
                name: collegeName,
                slug,
                organizationId:
                  typeof storedDetails.organizationId === 'string' &&
                  storedDetails.organizationId.trim()
                    ? storedDetails.organizationId.trim()
                    : null,
                ownerUserId: targetUserId,
                reviewedById: actor.id,
                reviewedAt: now,
                institutionType:
                  typeof storedDetails.institutionType === 'string'
                    ? storedDetails.institutionType.trim() || null
                    : null,
                establishmentYear:
                  estYear && Number.isFinite(estYear) ? estYear : null,
                address:
                  typeof storedDetails.collegeAddress === 'string'
                    ? storedDetails.collegeAddress.trim() || null
                    : null,
                city:
                  typeof storedDetails.collegeCity === 'string'
                    ? storedDetails.collegeCity.trim() || null
                    : null,
                state:
                  typeof storedDetails.collegeState === 'string'
                    ? storedDetails.collegeState.trim() || null
                    : null,
                country: 'India',
                website:
                  typeof storedDetails.collegeWebsite === 'string'
                    ? storedDetails.collegeWebsite.trim() || null
                    : null,
                description:
                  typeof storedDetails.collegeDescription === 'string'
                    ? storedDetails.collegeDescription.trim() || null
                    : null,
                verificationStatus: VerificationStatus.APPROVED,
                settings: { create: {} },
              },
              select: { id: true, name: true },
            });

            collegeId = college.id;
            collegeName = college.name;
            createdCollege = college;
            storedDetails.createdCollegeId = college.id;
          } else {
            await tx.college.update({
              where: { id: collegeId },
              data: {
                verificationStatus: VerificationStatus.APPROVED,
                reviewedById: actor.id,
                reviewedAt: now,
                rejectionReason: null,
              },
            });
          }

          const existingRole = await tx.userRole.findFirst({
            where: {
              userId: targetUserId,
              role: RoleType.COLLEGE_ADMIN,
              scopeType: ScopeType.COLLEGE,
              scopeId: collegeId,
            },
            select: { id: true },
          });
          if (!existingRole) {
            await tx.userRole.create({
              data: {
                userId: targetUserId,
                role: RoleType.COLLEGE_ADMIN,
                scopeType: ScopeType.COLLEGE,
                scopeId: collegeId,
              },
            });
          }
        }

        // 2. ORG_ADMIN approval -> atomically create verified Organization + scoped role
        if (primaryRole === RoleType.ORG_ADMIN) {
          let orgId = target.ownedOrganizations[0]?.id ?? null;

          if (!orgId) {
            const orgName = String(storedDetails.orgName).trim();
            const baseSlug = toSlug(orgName).slice(0, 100);
            const slugExists = await tx.organization.findUnique({
              where: { slug: baseSlug },
              select: { id: true },
            });
            const slug = slugExists ? withRandomSuffix(baseSlug) : baseSlug;

            const rawType = String(storedDetails.orgType ?? '').toUpperCase();
            const validTypes = new Set<string>(Object.values(OrganizationType));
            const orgType = validTypes.has(rawType)
              ? (rawType as OrganizationType)
              : OrganizationType.UNIVERSITY;

            const org = await tx.organization.create({
              data: {
                name: orgName,
                slug,
                type: orgType,
                ownerUserId: targetUserId,
                reviewedById: actor.id,
                reviewedAt: now,
                website:
                  typeof storedDetails.orgWebsite === 'string'
                    ? storedDetails.orgWebsite.trim() || null
                    : null,
                description:
                  typeof storedDetails.orgDescription === 'string'
                    ? storedDetails.orgDescription.trim() || null
                    : null,
                verificationStatus: VerificationStatus.APPROVED,
              },
              select: { id: true, name: true },
            });

            orgId = org.id;
            createdOrganization = org;
            storedDetails.createdOrganizationId = org.id;
          } else {
            await tx.organization.update({
              where: { id: orgId },
              data: {
                verificationStatus: VerificationStatus.APPROVED,
                reviewedById: actor.id,
                reviewedAt: now,
                rejectionReason: null,
              },
            });
          }

          const existingRole = await tx.userRole.findFirst({
            where: {
              userId: targetUserId,
              role: RoleType.ORG_ADMIN,
              scopeType: ScopeType.ORGANIZATION,
              scopeId: orgId,
            },
            select: { id: true },
          });
          if (!existingRole) {
            await tx.userRole.create({
              data: {
                userId: targetUserId,
                role: RoleType.ORG_ADMIN,
                scopeType: ScopeType.ORGANIZATION,
                scopeId: orgId,
              },
            });
          }
        }
      }

      await tx.accountVerification.upsert({
        where: { userId: targetUserId },
        update: {
          primaryRole,
          status: dto.status,
          details: storedDetails as Prisma.InputJsonValue,
          flaggedFields:
            dto.status === VerificationStatus.APPROVED ? [] : cleanedFlagged,
          remarks,
          reviewedById: actor.id,
          reviewedAt: now,
        },
        create: {
          userId: targetUserId,
          primaryRole,
          status: dto.status,
          details: storedDetails as Prisma.InputJsonValue,
          flaggedFields:
            dto.status === VerificationStatus.APPROVED ? [] : cleanedFlagged,
          remarks,
          reviewedById: actor.id,
          reviewedAt: now,
          attemptCount: 1,
        },
      });

      const latestEdu = target.educationRecords[0];

      if (dto.status === VerificationStatus.APPROVED) {
        await tx.user.update({
          where: { id: targetUserId },
          data: { accountStatus: AccountStatus.ACTIVE },
        });

        if (latestEdu && latestEdu.verificationStatus !== VerificationStatus.APPROVED) {
          await tx.educationRecord.update({
            where: { id: latestEdu.id },
            data: {
              verificationStatus: VerificationStatus.APPROVED,
              reviewedById: actor.id,
              reviewedAt: now,
              remarks: null,
            },
          });
        } else if (defaultCollegeId && !latestEdu) {
          await tx.educationRecord.create({
            data: {
              userId: targetUserId,
              collegeId: defaultCollegeId,
              isCurrentStudent: targetRoles.has(RoleType.STUDENT),
              verificationStatus: VerificationStatus.APPROVED,
              reviewedById: actor.id,
              reviewedAt: now,
            },
          });
        }
      } else if (
        latestEdu &&
        latestEdu.verificationStatus !== VerificationStatus.APPROVED
      ) {
        await tx.educationRecord.update({
          where: { id: latestEdu.id },
          data: {
            verificationStatus: dto.status,
            reviewedById: actor.id,
            reviewedAt: now,
            remarks,
          },
        });
      }

      return { createdCollege, createdOrganization };
    });

    if (createdCollege) {
      this.systemConfig.invalidateCache();
    }

    await this.auditService.log({
      actorUserId: actor.id,
      action: `ONBOARDING_${dto.status}`,
      entityType: 'AccountVerification',
      entityId: targetUserId,
      metadata: {
        primaryRole,
        status: dto.status,
        flaggedFields: cleanedFlagged,
        remarks: dto.remarks ?? null,
        createdCollegeId: createdCollege?.id ?? null,
        createdOrganizationId: createdOrganization?.id ?? null,
      },
      ipAddress,
    });

    const notifTitle =
      dto.status === VerificationStatus.APPROVED
        ? createdCollege
          ? 'College & Admin account approved!'
          : createdOrganization
            ? 'Organization & Admin account approved!'
            : 'Account approved!'
        : dto.status === VerificationStatus.CLARIFICATION_REQUIRED
          ? 'Additional details requested by admin'
          : 'Update on your account verification';

    const notifBody =
      dto.status === VerificationStatus.APPROVED
        ? createdCollege
          ? `Your college "${createdCollege.name}" has been created and verified. Open Admin Console to set up departments, courses, and batches.`
          : createdOrganization
            ? `Your organization "${createdOrganization.name}" has been created and verified. Open Admin Console to manage colleges.`
            : 'Your account has been approved. You can now access your workspace.'
        : dto.status === VerificationStatus.CLARIFICATION_REQUIRED
          ? `${dto.remarks?.trim() || 'Please update the requested fields and resubmit.'}${cleanedFlagged.length > 0 ? ` Fields: ${cleanedFlagged.join(', ')}.` : ''}`
          : dto.remarks?.trim() || 'Your verification was rejected.';

    void this.notificationsService
      .enqueueInApp({
        userId: targetUserId,
        type: NotificationType.SYSTEM,
        title: notifTitle,
        body: notifBody,
        data: {
          status: dto.status,
          flaggedFields: cleanedFlagged,
          remarks: dto.remarks ?? null,
          createdCollegeId: createdCollege?.id ?? null,
          createdOrganizationId: createdOrganization?.id ?? null,
        },
      })
      .catch(() => undefined);

    const updated = await this.prisma.user.findUniqueOrThrow({
      where: { id: targetUserId },
      select: DOSSIER_USER_SELECT,
    });
    return this.formatDossierWithMeta(updated);
  }

  // ==================== HELPERS ====================

  private async assertCanManageSignups(actor: AuthUser) {
    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    if (!isTopAdmin) {
      throw new ForbiddenException(
        'Only Super Admin (or College Admin in SINGLE_COLLEGE mode) can review account signups.',
      );
    }
    return ctx;
  }

  private detectPrimaryRole(user: {
    roles: Array<{ role: RoleType }>;
    accountVerification?: { primaryRole: RoleType } | null;
  }): RoleType {
    if (user.accountVerification?.primaryRole) {
      return user.accountVerification.primaryRole;
    }
    const names = new Set(user.roles.map((r) => r.role));
    for (const r of ROLE_PRIORITY) {
      if (names.has(r)) return r;
    }
    return user.roles[0]?.role ?? RoleType.ALUMNI;
  }

  private async formatDossierWithMeta(user: DossierUserRow) {
    const [hydrated] = await this.formatDossiersWithMeta([user]);
    return hydrated;
  }

  private async formatDossiersWithMeta(users: DossierUserRow[]) {
    const base = users.map((u) => this.formatDossier(u));
    const collegeIds = new Set<string>();
    const departmentIds = new Set<string>();
    const orgIds = new Set<string>();

    for (const item of base) {
      const cId =
        typeof item.details.collegeId === 'string'
          ? item.details.collegeId
          : null;
      const dId =
        typeof item.details.departmentId === 'string'
          ? item.details.departmentId
          : null;
      const oId =
        typeof item.details.organizationId === 'string'
          ? item.details.organizationId
          : null;
      if (cId) collegeIds.add(cId);
      if (dId) departmentIds.add(dId);
      if (oId) orgIds.add(oId);
    }

    const [colleges, departments, orgs] = await Promise.all([
      collegeIds.size > 0
        ? this.prisma.college.findMany({
            where: { id: { in: [...collegeIds] } },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as Array<{ id: string; name: string }>),
      departmentIds.size > 0
        ? this.prisma.department.findMany({
            where: { id: { in: [...departmentIds] } },
            select: { id: true, name: true, code: true },
          })
        : Promise.resolve(
            [] as Array<{ id: string; name: string; code: string | null }>,
          ),
      orgIds.size > 0
        ? this.prisma.organization.findMany({
            where: { id: { in: [...orgIds] } },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as Array<{ id: string; name: string }>),
    ]);

    const collegeMap = new Map(colleges.map((c) => [c.id, c.name] as const));
    const deptMap = new Map(
      departments.map(
        (d) => [d.id, d.code ? `${d.name} (${d.code})` : d.name] as const,
      ),
    );
    const orgMap = new Map(orgs.map((o) => [o.id, o.name] as const));

    return base.map((item) => {
      const cId =
        typeof item.details.collegeId === 'string'
          ? item.details.collegeId
          : null;
      const dId =
        typeof item.details.departmentId === 'string'
          ? item.details.departmentId
          : null;
      const oId =
        typeof item.details.organizationId === 'string'
          ? item.details.organizationId
          : null;
      const latestEdu = item.user.educationRecords?.[0] ?? null;

      return {
        ...item,
        resolvedAffiliationMeta: {
          collegeName: latestEdu?.college?.name ?? (cId ? (collegeMap.get(cId) ?? null) : null),
          departmentName:
            latestEdu?.department?.name ?? (dId ? (deptMap.get(dId) ?? null) : null),
          organizationName: oId ? (orgMap.get(oId) ?? null) : null,
        },
      };
    });
  }

  private formatDossier(user: DossierUserRow) {
    const primaryRole = this.detectPrimaryRole(user);
    const ver = user.accountVerification;
    const latestEdu = user.educationRecords[0] ?? null;
    const ownedCompany = user.ownedCompanies[0] ?? null;
    const ownedCollege = user.ownedColleges[0] ?? null;
    const ownedOrganization = user.ownedOrganizations[0] ?? null;

    const effectiveStatus: VerificationStatus =
      ver?.status ??
      (user.accountStatus === AccountStatus.ACTIVE
        ? VerificationStatus.APPROVED
        : VerificationStatus.PENDING);

    const rawDetails =
      ver?.details &&
      typeof ver.details === 'object' &&
      !Array.isArray(ver.details)
        ? (ver.details as Record<string, unknown>)
        : {};

    const details: Record<string, unknown> = {
      ...rawDetails,
      ...(latestEdu?.collegeId ? { collegeId: latestEdu.collegeId } : {}),
      ...(latestEdu?.departmentId ? { departmentId: latestEdu.departmentId } : {}),
      ...(latestEdu?.courseId ? { courseId: latestEdu.courseId } : {}),
      ...(latestEdu?.batchId ? { batchId: latestEdu.batchId } : {}),
      ...(latestEdu?.enrollmentNumber
        ? { enrollmentNumber: latestEdu.enrollmentNumber }
        : {}),
      ...(latestEdu?.startYear ? { startYear: latestEdu.startYear } : {}),
      ...(latestEdu?.endYear ? { endYear: latestEdu.endYear } : {}),
      ...(latestEdu ? { isCurrentStudent: latestEdu.isCurrentStudent } : {}),
      ...(user.profile?.currentCompany && !rawDetails.currentCompany
        ? { currentCompany: user.profile.currentCompany }
        : {}),
      ...(user.profile?.currentDesignation && !rawDetails.currentDesignation
        ? { currentDesignation: user.profile.currentDesignation }
        : {}),
      ...(user.profile?.currentLocation && !rawDetails.currentLocation
        ? { currentLocation: user.profile.currentLocation }
        : {}),
      ...(user.profile?.headline && !rawDetails.headline
        ? { headline: user.profile.headline }
        : {}),
      ...(user.profile?.linkedinUrl && !rawDetails.linkedinUrl
        ? { linkedinUrl: user.profile.linkedinUrl }
        : {}),
      ...(ownedCompany && !rawDetails.companyName
        ? { companyName: ownedCompany.name }
        : {}),
      ...(ownedCompany?.website && !rawDetails.companyWebsite
        ? { companyWebsite: ownedCompany.website }
        : {}),
      ...(ownedCompany?.industry && !rawDetails.industry
        ? { industry: ownedCompany.industry }
        : {}),
      ...(ownedCompany?.companySize && !rawDetails.companySize
        ? { companySize: ownedCompany.companySize }
        : {}),
      ...(ownedCompany?.headquarters && !rawDetails.headquarters
        ? { headquarters: ownedCompany.headquarters }
        : {}),
    };

    const documentUrl = ver?.documentUrl ?? latestEdu?.documentUrl ?? null;

    return {
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        mobileNumber: user.mobileNumber,
        accountStatus: user.accountStatus,
        createdAt: user.createdAt,
        roles: user.roles,
        profile: user.profile,
        educationRecords: user.educationRecords,
        ownedCompany,
        ownedCollege,
        ownedOrganization,
      },
      primaryRole,
      verificationStatus: effectiveStatus,
      details,
      documentUrl,
      flaggedFields: ver?.flaggedFields ?? [],
      remarks: ver?.remarks ?? latestEdu?.remarks ?? null,
      attemptCount: ver?.attemptCount ?? 1,
      submittedAt: ver?.submittedAt ?? user.createdAt,
      resubmittedAt: ver?.resubmittedAt ?? null,
      reviewedAt: ver?.reviewedAt ?? null,
      reviewedBy: ver?.reviewedBy ?? null,
    };
  }

  private async notifyApprovers(
    userId: string,
    fullName: string,
    primaryRole: RoleType,
    isResubmit: boolean,
    collegeId: string | null,
  ) {
    const approverIds: string[] = [];

    const isInstitutionAdminRole =
      primaryRole === RoleType.COLLEGE_ADMIN ||
      primaryRole === RoleType.ORG_ADMIN;

    if (!isInstitutionAdminRole && this.systemConfig.isSingleCollegeMode()) {
      const targetCollegeId =
        collegeId ?? (await this.systemConfig.getDefaultCollegeId());
      if (targetCollegeId) {
        const collegeAdmins = await this.prisma.userRole.findMany({
          where: {
            role: RoleType.COLLEGE_ADMIN,
            scopeType: ScopeType.COLLEGE,
            scopeId: targetCollegeId,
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

    const uniqueIds = [...new Set(approverIds)].filter((id) => id !== userId);
    await Promise.all(
      uniqueIds.map((approverId) =>
        this.notificationsService.enqueueInApp({
          userId: approverId,
          type: NotificationType.SYSTEM,
          title: isResubmit
            ? `${fullName} resubmitted verification details`
            : `New ${primaryRole} signup awaiting review`,
          body: isResubmit
            ? `${fullName} updated the requested verification fields and resubmitted for approval.`
            : `${fullName} registered as ${primaryRole}. Review submitted details in Approvals.`,
          data: { targetUserId: userId, primaryRole, isResubmit },
        }),
      ),
    );
  }
}

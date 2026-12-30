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
import {
  HierarchyScopeService,
  type HierarchyViewerContext,
} from '../../common/hierarchy/hierarchy-scope.service.js';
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

const CAMPUS_MEMBER_ROLES: RoleType[] = [
  RoleType.STUDENT,
  RoleType.ALUMNI,
  RoleType.PROFESSIONAL,
];

const PLATFORM_ONLY_ROLES: RoleType[] = [
  RoleType.SUPER_ADMIN,
  RoleType.ORG_ADMIN,
  RoleType.COLLEGE_ADMIN,
  RoleType.RECRUITER,
  RoleType.ADVERTISER,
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
  companyMemberships: {
    where: { isActive: true },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      role: true,
      company: {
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

interface SignupManagerScope {
  ctx: HierarchyViewerContext;
  /** True for SUPER_ADMIN, or default COLLEGE_ADMIN when APP_MODE=SINGLE_COLLEGE */
  isTopAdmin: boolean;
  /** Colleges where the actor can verify Student / Alumni / Campus Staff signups */
  verifiableCollegeIds: Set<string>;
}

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
    const prevPreDetails = this.extractDetailsRecord(existingVerPre?.details);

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

    let resolvedCollegeId = isExternalProfessional
      ? undefined
      : (dto.collegeId ??
          (typeof prevPreDetails.collegeId === 'string'
            ? prevPreDetails.collegeId
            : undefined));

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
    const prevDetails = this.extractDetailsRecord(existingVer?.details);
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
          // If an APPROVED company with the same name already exists, do not create a duplicate PENDING record.
          // When this recruiter is approved in reviewSignup(), they will be linked directly to that verified company.
          const existingApprovedCompany = await tx.company.findFirst({
            where: {
              name: { equals: compName, mode: 'insensitive' },
              verificationStatus: VerificationStatus.APPROVED,
            },
            select: { id: true },
          });

          if (!existingApprovedCompany) {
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

    const targetCollegeForNotif =
      !isCollegeAdminSignup && !isExternalProfessional
        ? (resolvedCollegeId ?? user.educationRecords[0]?.collegeId ?? null)
        : null;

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
        targetCollegeForNotif,
        effectiveAffiliation,
      ).catch(() => undefined);
    } else if (!existingVer || hadNoDetailsBefore) {
      void this.notifyApprovers(
        user.id,
        user.fullName,
        primaryRole,
        false,
        targetCollegeForNotif,
        effectiveAffiliation,
      ).catch(() => undefined);
    }

    const updated = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: DOSSIER_USER_SELECT,
    });
    return this.formatDossierWithMeta(updated);
  }

  async listSignups(query: ListOnboardingSignupsQueryDto, actor: AuthUser) {
    const scope = await this.resolveSignupManagerScope(actor);

    const {
      page,
      limit,
      search,
      verificationStatus,
      accountStatus,
      role,
      collegeId,
      queueScope,
    } = query;

    if (collegeId && !scope.isTopAdmin && !scope.verifiableCollegeIds.has(collegeId)) {
      throw new ForbiddenException(
        'You do not have permission to view signups for that college.',
      );
    }

    // College-scoped admins (MULTI_TENANT College Admin / Org Admin / authorized Moderator)
    // can ONLY view STUDENT, ALUMNI, and CAMPUS_STAFF (PROFESSIONAL) belonging to their colleges.
    if (!scope.isTopAdmin && role && !CAMPUS_MEMBER_ROLES.includes(role)) {
      return {
        items: [],
        meta: { total: 0, page, limit, totalPages: 0 },
      };
    }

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

    const andFilters: Prisma.UserWhereInput[] = [
      { accountStatus: { not: AccountStatus.DELETED } },
    ];

    if (!role) {
      andFilters.push({ NOT: { roles: { some: { role: RoleType.SUPER_ADMIN } } } });
    }

    const isSuperMultiTenant =
      scope.ctx.isSuperAdmin && !this.systemConfig.isSingleCollegeMode();

    const externalProUserIds = await this.getExternalProUserIds();

    if (isSuperMultiTenant && !collegeId) {
      const effectiveScope = queueScope ?? 'PLATFORM';

      if (effectiveScope === 'PLATFORM') {
        // Super Admin Platform Signups queue:
        // Strictly COLLEGE_ADMIN, ORG_ADMIN, RECRUITER, ADVERTISER, and EXTERNAL PROFESSIONAL.
        // Zero students, alumni, or campus staff appear here.
        const platformRoles: RoleType[] = [
          RoleType.COLLEGE_ADMIN,
          RoleType.ORG_ADMIN,
          RoleType.RECRUITER,
          RoleType.ADVERTISER,
        ];

        const platformOr: Prisma.UserWhereInput[] = [
          { accountVerification: { primaryRole: { in: platformRoles } } },
          { roles: { some: { role: { in: platformRoles } } } },
        ];
        if (externalProUserIds.length > 0) {
          platformOr.push({ id: { in: externalProUserIds } });
        }

        andFilters.push({ OR: platformOr });

        // If Super Admin explicitly filters by PROFESSIONAL on Platform queue, show ONLY external professionals
        if (role === RoleType.PROFESSIONAL) {
          if (externalProUserIds.length === 0) {
            return {
              items: [],
              meta: { total: 0, page, limit, totalPages: 0 },
            };
          }
          andFilters.push({ id: { in: externalProUserIds } });
        } else if (role === RoleType.STUDENT || role === RoleType.ALUMNI) {
          return {
            items: [],
            meta: { total: 0, page, limit, totalPages: 0 },
          };
        }
      } else {
        // effectiveScope === 'CAMPUS':
        // Backup queue for Super Admin showing ONLY Student / Alumni / Campus Staff
        // belonging to colleges that have NO separate active College Admin (e.g. Super Admin's own college)
        // or legacy signups missing a collegeId.
        const managedCollegeIds = await this.getActiveAdminCollegeIds();
        const delegatedCampusUserIds =
          managedCollegeIds.length > 0
            ? await this.getCampusUserIdsForColleges(managedCollegeIds)
            : [];

        andFilters.push(
          {
            NOT: {
              roles: { some: { role: { in: [...PLATFORM_ONLY_ROLES, RoleType.MODERATOR] } } },
            },
          },
          {
            NOT: {
              accountVerification: {
                primaryRole: { in: PLATFORM_ONLY_ROLES },
              },
            },
          },
          {
            OR: [
              { roles: { some: { role: { in: CAMPUS_MEMBER_ROLES } } } },
              { accountVerification: { primaryRole: { in: CAMPUS_MEMBER_ROLES } } },
            ],
          },
        );

        const excludedIds = [...new Set([...externalProUserIds, ...delegatedCampusUserIds])];
        if (excludedIds.length > 0) {
          andFilters.push({ id: { notIn: excludedIds } });
        }
      }
    } else if (scope.isTopAdmin) {
      // SINGLE_COLLEGE default College Admin (or Super Admin explicitly inspecting a single ?collegeId=...)
      if (!scope.ctx.isSuperAdmin) {
        andFilters.push({
          NOT: {
            accountVerification: {
              primaryRole: { in: [RoleType.COLLEGE_ADMIN, RoleType.ORG_ADMIN] },
            },
          },
        });
      }

      if (collegeId) {
        const collegeUserIds = await this.getCampusUserIdsForColleges([collegeId]);
        if (collegeUserIds.length === 0) {
          return {
            items: [],
            meta: { total: 0, page, limit, totalPages: 0 },
          };
        }
        andFilters.push({ id: { in: collegeUserIds } });
        if (externalProUserIds.length > 0) {
          andFilters.push({ id: { notIn: externalProUserIds } });
        }
      }
    } else {
      // MULTI_TENANT College Admin / Org Admin / authorized Moderator:
      // Strictly scoped to STUDENT, ALUMNI, and CAMPUS_STAFF (PROFESSIONAL) of their verifiable colleges
      const allowedCollegeIds = collegeId ? [collegeId] : [...scope.verifiableCollegeIds];
      if (allowedCollegeIds.length === 0) {
        return {
          items: [],
          meta: { total: 0, page, limit, totalPages: 0 },
        };
      }

      const campusUserIds = await this.getCampusUserIdsForColleges(allowedCollegeIds);
      if (campusUserIds.length === 0) {
        return {
          items: [],
          meta: { total: 0, page, limit, totalPages: 0 },
        };
      }

      andFilters.push(
        { id: { in: campusUserIds } },
        {
          NOT: {
            roles: { some: { role: { in: [...PLATFORM_ONLY_ROLES, RoleType.MODERATOR] } } },
          },
        },
        {
          NOT: {
            accountVerification: {
              primaryRole: { in: PLATFORM_ONLY_ROLES },
            },
          },
        },
        {
          OR: [
            { roles: { some: { role: { in: CAMPUS_MEMBER_ROLES } } } },
            { accountVerification: { primaryRole: { in: CAMPUS_MEMBER_ROLES } } },
          ],
        },
      );

      if (externalProUserIds.length > 0) {
        andFilters.push({ id: { notIn: externalProUserIds } });
      }
    }

    if (accountStatus) {
      andFilters.push({ accountStatus });
    }

    if (role) {
      andFilters.push({
        OR: [
          { roles: { some: { role } } },
          { accountVerification: { primaryRole: role } },
        ],
      });
    }

    if (verificationWhere) {
      andFilters.push(verificationWhere);
    }

    if (search) {
      const term = search.trim();
      andFilters.push({
        OR: [
          { fullName: { contains: term, mode: 'insensitive' } },
          { email: { contains: term, mode: 'insensitive' } },
          { mobileNumber: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.UserWhereInput = { AND: andFilters };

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
    const scope = await this.resolveSignupManagerScope(actor);
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: DOSSIER_USER_SELECT,
    });
    if (!user) throw new NotFoundException('User not found.');

    await this.assertCanReviewTargetUser(user, scope);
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

    const scope = await this.resolveSignupManagerScope(actor);

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: DOSSIER_USER_SELECT,
    });
    if (!target) throw new NotFoundException('User not found.');

    await this.assertCanReviewTargetUser(target, scope);

    const primaryRole = this.detectPrimaryRole(target);
    const targetRoles = new Set(target.roles.map((r) => r.role));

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

    const storedDetails = this.extractDetailsRecord(target.accountVerification?.details);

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

    const detailsCollegeId =
      typeof storedDetails.collegeId === 'string' && storedDetails.collegeId.trim()
        ? storedDetails.collegeId.trim()
        : null;
    const fallbackEduCollegeId = defaultCollegeId ?? detailsCollegeId;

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

            if (!collegeId) {
              const collegeName = String(storedDetails.collegeName).trim();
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

          // 3. RECRUITER approval -> 1st recruiter auto-verifies their Company (OWNER);
          //    subsequent recruiters from the same company attach to the existing APPROVED Company (RECRUITER)
          if (primaryRole === RoleType.RECRUITER) {
            const ownedComp = target.ownedCompanies[0] ?? null;
            const rawCompName =
              typeof storedDetails.companyName === 'string' && storedDetails.companyName.trim()
                ? storedDetails.companyName.trim()
                : (ownedComp?.name?.trim() ?? '');

            const existingApproved = rawCompName
              ? await tx.company.findFirst({
                  where: {
                    name: { equals: rawCompName, mode: 'insensitive' },
                    verificationStatus: VerificationStatus.APPROVED,
                  },
                  select: { id: true, name: true },
                })
              : null;

            let linkedCompanyId: string | null = null;
            let assignedRecruiterRole: CompanyRecruiterRole = CompanyRecruiterRole.OWNER;

            if (existingApproved && existingApproved.id !== ownedComp?.id) {
              linkedCompanyId = existingApproved.id;
              assignedRecruiterRole = CompanyRecruiterRole.RECRUITER;

              // Clean up unused duplicate pending company if created before the first recruiter was approved
              if (ownedComp && ownedComp.verificationStatus !== VerificationStatus.APPROVED) {
                const jobCount = await tx.job.count({ where: { companyId: ownedComp.id } });
                if (jobCount === 0) {
                  await tx.company.delete({ where: { id: ownedComp.id } });
                }
              }
            } else if (ownedComp) {
              linkedCompanyId = ownedComp.id;
              assignedRecruiterRole = CompanyRecruiterRole.OWNER;
              if (ownedComp.verificationStatus !== VerificationStatus.APPROVED) {
                await tx.company.update({
                  where: { id: ownedComp.id },
                  data: {
                    verificationStatus: VerificationStatus.APPROVED,
                    verifiedAt: now,
                    rejectionReason: null,
                  },
                });
              }
            } else if (rawCompName) {
              const base = toSlug(rawCompName).slice(0, 100) || 'company';
              const existsSlug = await tx.company.findUnique({
                where: { slug: base },
                select: { id: true },
              });
              const createdComp = await tx.company.create({
                data: {
                  name: rawCompName,
                  slug: existsSlug ? withRandomSuffix(base) : base,
                  website:
                    typeof storedDetails.companyWebsite === 'string'
                      ? storedDetails.companyWebsite.trim() || null
                      : null,
                  industry:
                    typeof storedDetails.industry === 'string'
                      ? storedDetails.industry.trim() || null
                      : null,
                  companySize:
                    typeof storedDetails.companySize === 'string' && storedDetails.companySize
                      ? (storedDetails.companySize as CompanySize)
                      : null,
                  headquarters:
                    typeof storedDetails.headquarters === 'string'
                      ? storedDetails.headquarters.trim() || null
                      : null,
                  ownerUserId: targetUserId,
                  verificationStatus: VerificationStatus.APPROVED,
                  verifiedAt: now,
                },
                select: { id: true },
              });
              linkedCompanyId = createdComp.id;
              assignedRecruiterRole = CompanyRecruiterRole.OWNER;
            }

            if (linkedCompanyId) {
              await tx.companyRecruiter.upsert({
                where: {
                  companyId_userId: { companyId: linkedCompanyId, userId: targetUserId },
                },
                update: { isActive: true },
                create: {
                  companyId: linkedCompanyId,
                  userId: targetUserId,
                  role: assignedRecruiterRole,
                  title:
                    typeof storedDetails.currentDesignation === 'string'
                      ? storedDetails.currentDesignation.trim() || null
                      : null,
                  isActive: true,
                },
              });
              storedDetails.linkedCompanyId = linkedCompanyId;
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
          } else if (isStudentOrAlumni && fallbackEduCollegeId && !latestEdu) {
            await tx.educationRecord.create({
              data: {
                userId: targetUserId,
                collegeId: fallbackEduCollegeId,
                departmentId:
                  typeof storedDetails.departmentId === 'string'
                    ? storedDetails.departmentId
                    : null,
                courseId:
                  typeof storedDetails.courseId === 'string'
                    ? storedDetails.courseId
                    : null,
                batchId:
                  typeof storedDetails.batchId === 'string'
                    ? storedDetails.batchId
                    : null,
                enrollmentNumber:
                  typeof storedDetails.enrollmentNumber === 'string'
                    ? storedDetails.enrollmentNumber
                    : null,
                startYear:
                  typeof storedDetails.startYear === 'number'
                    ? storedDetails.startYear
                    : null,
                endYear:
                  typeof storedDetails.endYear === 'number'
                    ? storedDetails.endYear
                    : null,
                isCurrentStudent: targetRoles.has(RoleType.STUDENT),
                documentUrl: target.accountVerification?.documentUrl ?? null,
                verificationStatus: VerificationStatus.APPROVED,
                reviewedById: actor.id,
                reviewedAt: now,
              },
            });
          }
        } else {
          if (latestEdu && latestEdu.verificationStatus !== VerificationStatus.APPROVED) {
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

          if (primaryRole === RoleType.RECRUITER) {
            const ownedComp = target.ownedCompanies[0] ?? null;
            if (ownedComp && ownedComp.verificationStatus !== VerificationStatus.APPROVED) {
              await tx.company.update({
                where: { id: ownedComp.id },
                data: {
                  verificationStatus: dto.status,
                  rejectionReason: remarks,
                },
              });
            }
          }
        }

        return { createdCollege, createdOrganization };
      },
    );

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

  // ==================== SCOPE & AUTHORIZATION HELPERS ====================

  private async resolveSignupManagerScope(actor: AuthUser): Promise<SignupManagerScope> {
    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    const verifiableCollegeIds =
      await this.hierarchyScope.getEducationVerifiableCollegeIds(ctx);

    if (!isTopAdmin && verifiableCollegeIds.size === 0) {
      throw new ForbiddenException(
        'You do not have permission to review account signups.',
      );
    }

    return { ctx, isTopAdmin, verifiableCollegeIds };
  }

  private async assertCanReviewTargetUser(
    target: DossierUserRow,
    scope: SignupManagerScope,
  ) {
    const primaryRole = this.detectPrimaryRole(target);
    const targetRoles = new Set(target.roles.map((r) => r.role));
    const details = this.extractDetailsRecord(target.accountVerification?.details);
    const targetCollegeId =
      target.educationRecords[0]?.collegeId ??
      (typeof details.collegeId === 'string' && details.collegeId.trim()
        ? details.collegeId.trim()
        : null);

    if (scope.ctx.isSuperAdmin) {
      // In MULTI_TENANT mode, campus members belonging to a college that already has
      // an active College Admin are handled exclusively by that College Admin.
      const isCampusMember =
        CAMPUS_MEMBER_ROLES.includes(primaryRole) &&
        !(primaryRole === RoleType.PROFESSIONAL && details.affiliation === 'EXTERNAL');

      if (
        !this.systemConfig.isSingleCollegeMode() &&
        isCampusMember &&
        targetCollegeId
      ) {
        const hasActiveCollegeAdmin = await this.prisma.userRole.findFirst({
          where: {
            role: RoleType.COLLEGE_ADMIN,
            scopeType: ScopeType.COLLEGE,
            scopeId: targetCollegeId,
            user: { accountStatus: AccountStatus.ACTIVE },
          },
          select: { id: true },
        });
        if (hasActiveCollegeAdmin) {
          throw new ForbiddenException(
            'This student, alumni, or campus staff belongs to a college managed by its own College Admin. Please have that College Admin review it.',
          );
        }
      }
      return;
    }

    // Never allow a non-Super-Admin to review another administrator account
    if (
      primaryRole === RoleType.COLLEGE_ADMIN ||
      primaryRole === RoleType.ORG_ADMIN ||
      targetRoles.has(RoleType.SUPER_ADMIN) ||
      targetRoles.has(RoleType.ORG_ADMIN) ||
      targetRoles.has(RoleType.COLLEGE_ADMIN)
    ) {
      throw new ForbiddenException(
        'Only Super Admin can review College Admin or Organization Admin accounts.',
      );
    }

    // SINGLE_COLLEGE mode default College Admin acts as top admin for Recruiter/Advertiser/External too
    if (scope.isTopAdmin) {
      return;
    }

    // MULTI_TENANT College Admin / Org Admin / authorized Moderator:
    // Strictly limited to STUDENT, ALUMNI, and CAMPUS_STAFF (PROFESSIONAL) of their college(s)
    if (!CAMPUS_MEMBER_ROLES.includes(primaryRole)) {
      throw new ForbiddenException(
        'College Admins can only review Student, Alumni, and Campus Staff signups for their college.',
      );
    }

    if (primaryRole === RoleType.PROFESSIONAL && details.affiliation === 'EXTERNAL') {
      throw new ForbiddenException(
        'External professionals are reviewed by Super Admin.',
      );
    }

    if (!targetCollegeId || !scope.verifiableCollegeIds.has(targetCollegeId)) {
      throw new ForbiddenException(
        'This user does not belong to a college you are authorized to manage.',
      );
    }
  }

  private async getActiveAdminCollegeIds(): Promise<string[]> {
    const rows = await this.prisma.userRole.findMany({
      where: {
        role: RoleType.COLLEGE_ADMIN,
        scopeType: ScopeType.COLLEGE,
        scopeId: { not: null },
        user: { accountStatus: AccountStatus.ACTIVE },
      },
      select: { scopeId: true },
    });
    return [
      ...new Set(rows.map((r) => r.scopeId).filter((id): id is string => Boolean(id))),
    ];
  }

  private async getExternalProUserIds(): Promise<string[]> {
    const rows = await this.prisma.accountVerification.findMany({
      where: {
        primaryRole: RoleType.PROFESSIONAL,
        details: { path: ['affiliation'], equals: 'EXTERNAL' },
      },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  private async getCampusUserIdsForColleges(collegeIds: string[]): Promise<string[]> {
    if (collegeIds.length === 0) return [];

    const [eduRows, verRows] = await Promise.all([
      this.prisma.educationRecord.findMany({
        where: { collegeId: { in: collegeIds } },
        select: { userId: true },
      }),
      this.prisma.accountVerification.findMany({
        where: {
          OR: collegeIds.map((cid) => ({
            details: { path: ['collegeId'], equals: cid },
          })),
        },
        select: { userId: true },
      }),
    ]);

    return [
      ...new Set([
        ...eduRows.map((r) => r.userId),
        ...verRows.map((r) => r.userId),
      ]),
    ];
  }

    private extractDetailsRecord(raw: unknown): Record<string, unknown> {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return { ...(raw as Record<string, unknown>) };
    }
    return {};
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
    const ownedCompany =
      user.ownedCompanies[0] ?? user.companyMemberships?.[0]?.company ?? null;
    const ownedCollege = user.ownedColleges[0] ?? null;
    const ownedOrganization = user.ownedOrganizations[0] ?? null;

    const effectiveStatus: VerificationStatus =
      ver?.status ??
      (user.accountStatus === AccountStatus.ACTIVE
        ? VerificationStatus.APPROVED
        : VerificationStatus.PENDING);

    const rawDetails = this.extractDetailsRecord(ver?.details);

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
    affiliation?: 'CAMPUS_STAFF' | 'EXTERNAL',
  ) {
    const approverIds: string[] = [];

    const isCampusMemberRole =
      primaryRole === RoleType.STUDENT ||
      primaryRole === RoleType.ALUMNI ||
      (primaryRole === RoleType.PROFESSIONAL && affiliation !== 'EXTERNAL');

    const isInstitutionAdminRole =
      primaryRole === RoleType.COLLEGE_ADMIN ||
      primaryRole === RoleType.ORG_ADMIN;

    // 1. Campus members (Student / Alumni / Campus Staff) -> notify that college's College Admins
    //    (and Moderators if canModeratorVerifyEducation is enabled) in BOTH Single & Multi-Tenant modes.
    if (isCampusMemberRole) {
      const targetCollegeId =
        collegeId ??
        (this.systemConfig.isSingleCollegeMode()
          ? await this.systemConfig.getDefaultCollegeId()
          : null);

      if (targetCollegeId) {
        const [collegeAdmins, settings] = await Promise.all([
          this.prisma.userRole.findMany({
            where: {
              role: RoleType.COLLEGE_ADMIN,
              scopeType: ScopeType.COLLEGE,
              scopeId: targetCollegeId,
            },
            select: { userId: true },
          }),
          this.hierarchyScope.getCollegeSettings(targetCollegeId),
        ]);
        approverIds.push(...collegeAdmins.map((r) => r.userId));

        if (settings.canModeratorVerifyEducation) {
          const mods = await this.prisma.userRole.findMany({
            where: {
              role: RoleType.MODERATOR,
              scopeType: ScopeType.COLLEGE,
              scopeId: targetCollegeId,
            },
            select: { userId: true },
          });
          approverIds.push(...mods.map((r) => r.userId));
        }
      }
    } else if (!isInstitutionAdminRole && this.systemConfig.isSingleCollegeMode()) {
      // In SINGLE_COLLEGE mode, Recruiter / Advertiser / External go to default College Admin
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

    // 2. Fallback to Super Admin (and primary path for College Admin, Org Admin, Recruiter, Advertiser, External)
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

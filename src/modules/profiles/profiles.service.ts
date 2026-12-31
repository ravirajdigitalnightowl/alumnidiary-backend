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
  ConnectionStatus,
  NotificationType,
  OrganizationType,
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
import { toSlug, withRandomSuffix } from '../../common/utils/slug.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  CreateEducationDto,
  CreateExperienceDto,
  CreateJourneyEntryDto,
  CreateSkillDto,
  ListPendingEducationQueryDto,
  ReorderJourneyEntriesDto,
  RoleDetailsInputDto,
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
  isAdvertiserOnly: boolean;
  isAuthorizedCollegeAdmin: boolean;
  authorizedCollegeIds: Set<string>;
}

export interface GranularPrivacyPrefs {
  biographyVisibility: ProfileVisibility;
  locationVisibility: ProfileVisibility;
  skillsVisibility: ProfileVisibility;
  linksVisibility: ProfileVisibility;
}

const DEFAULT_GRANULAR_PRIVACY: GranularPrivacyPrefs = {
  biographyVisibility: ProfileVisibility.PUBLIC,
  locationVisibility: ProfileVisibility.PUBLIC,
  skillsVisibility: ProfileVisibility.PUBLIC,
  linksVisibility: ProfileVisibility.PUBLIC,
};

const VALID_VISIBILITIES = new Set<string>(Object.values(ProfileVisibility));

const ROLE_PRIORITY: RoleType[] = [
  RoleType.SUPER_ADMIN,
  RoleType.ORG_ADMIN,
  RoleType.COLLEGE_ADMIN,
  RoleType.MODERATOR,
  RoleType.RECRUITER,
  RoleType.ADVERTISER,
  RoleType.STUDENT,
  RoleType.ALUMNI,
  RoleType.PROFESSIONAL,
];

const ROLE_LABELS: Record<RoleType, string> = {
  [RoleType.SUPER_ADMIN]: 'Super Admin',
  [RoleType.ORG_ADMIN]: 'Organization Admin',
  [RoleType.COLLEGE_ADMIN]: 'College Admin',
  [RoleType.MODERATOR]: 'Moderator',
  [RoleType.RECRUITER]: 'Recruiter',
  [RoleType.ADVERTISER]: 'Advertiser',
  [RoleType.STUDENT]: 'Student',
  [RoleType.ALUMNI]: 'Alumni',
  [RoleType.PROFESSIONAL]: 'Professional',
};

@Injectable()
export class ProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
    private readonly notificationsService: NotificationsService,
  ) {}

  // ==================== PROFILE & 4-TIER PRIVACY ====================

  async getProfile(targetUserId: string, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('directory', viewer, 'Member Profiles');

    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        fullName: true,
        email: true,
        mobileNumber: true,
        accountStatus: true,
        emailVerifiedAt: true,
        mobileVerifiedAt: true,
        createdAt: true,
        roles: { select: { role: true, scopeType: true, scopeId: true } },
        profile: true,
        privacySettings: true,
        accountVerification: {
          select: {
            primaryRole: true,
            status: true,
            details: true,
            documentUrl: true,
            flaggedFields: true,
            remarks: true,
            attemptCount: true,
            reviewedAt: true,
          },
        },
        educationRecords: {
          orderBy: [{ endYear: 'desc' }, { startYear: 'desc' }],
          include: {
            college: {
              select: {
                id: true,
                name: true,
                slug: true,
                logoUrl: true,
                city: true,
                state: true,
                organizationId: true,
              },
            },
            department: { select: { id: true, name: true, code: true } },
            course: { select: { id: true, name: true } },
            batch: { select: { id: true, graduationYear: true, label: true } },
          },
        },
        ownedCompanies: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            name: true,
            slug: true,
            industry: true,
            companySize: true,
            website: true,
            logoUrl: true,
            description: true,
            headquarters: true,
            verificationStatus: true,
            verifiedAt: true,
          },
        },
        companyMemberships: {
          where: { isActive: true },
          orderBy: { createdAt: 'desc' },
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
                logoUrl: true,
                description: true,
                headquarters: true,
                verificationStatus: true,
                verifiedAt: true,
              },
            },
          },
        },
        ownedColleges: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            name: true,
            slug: true,
            institutionType: true,
            establishmentYear: true,
            logoUrl: true,
            coverImageUrl: true,
            website: true,
            description: true,
            address: true,
            city: true,
            state: true,
            verificationStatus: true,
          },
        },
        ownedOrganizations: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            name: true,
            slug: true,
            type: true,
            logoUrl: true,
            website: true,
            description: true,
            verificationStatus: true,
          },
        },
        experiences: { orderBy: [{ isCurrent: 'desc' }, { startDate: 'desc' }] },
        skills: { orderBy: { skillName: 'asc' } },
        journeyEntries: { orderBy: [{ displayOrder: 'asc' }, { startDate: 'desc' }] },
      },
    });

    if (!user) throw new NotFoundException('Profile not found.');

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
      if (blocked) throw new ForbiddenException('This profile is unavailable.');
    }

    const verDetails = this.extractDetailsRecord(user.accountVerification?.details);
    const primaryRole = this.detectPrimaryRole(user);
    const affiliation = this.resolveAffiliation(primaryRole, verDetails);
    const roleLabel =
      primaryRole === RoleType.PROFESSIONAL && affiliation === 'CAMPUS_STAFF'
        ? 'Faculty / Staff'
        : primaryRole === RoleType.PROFESSIONAL && affiliation === 'EXTERNAL'
          ? 'External Professional'
          : ROLE_LABELS[primaryRole];
    const affiliationLabel =
      primaryRole === RoleType.PROFESSIONAL
        ? affiliation === 'CAMPUS_STAFF'
          ? 'Faculty / Staff'
          : 'External'
        : null;

    const assignedCollegeId =
      user.roles.find(
        (r) =>
          (r.role === RoleType.COLLEGE_ADMIN || r.role === RoleType.MODERATOR) &&
          r.scopeType === ScopeType.COLLEGE &&
          r.scopeId,
      )?.scopeId ?? null;
    const assignedOrgId =
      user.roles.find(
        (r) =>
          r.role === RoleType.ORG_ADMIN &&
          r.scopeType === ScopeType.ORGANIZATION &&
          r.scopeId,
      )?.scopeId ?? null;

    const staffCollegeId =
      typeof verDetails.collegeId === 'string' && verDetails.collegeId.trim()
        ? verDetails.collegeId.trim()
        : null;
    const staffDeptId =
      typeof verDetails.departmentId === 'string' && verDetails.departmentId.trim()
        ? verDetails.departmentId.trim()
        : null;

    const [managedCollegeFallback, managedOrgFallback, staffCollege, staffDept] =
      await Promise.all([
        !user.ownedColleges[0] && assignedCollegeId
          ? this.prisma.college.findUnique({
              where: { id: assignedCollegeId },
              select: {
                id: true,
                name: true,
                slug: true,
                institutionType: true,
                establishmentYear: true,
                logoUrl: true,
                coverImageUrl: true,
                website: true,
                description: true,
                address: true,
                city: true,
                state: true,
                verificationStatus: true,
              },
            })
          : Promise.resolve(null),
        !user.ownedOrganizations[0] && assignedOrgId
          ? this.prisma.organization.findUnique({
              where: { id: assignedOrgId },
              select: {
                id: true,
                name: true,
                slug: true,
                type: true,
                logoUrl: true,
                website: true,
                description: true,
                verificationStatus: true,
              },
            })
          : Promise.resolve(null),
        staffCollegeId && primaryRole === RoleType.PROFESSIONAL && affiliation === 'CAMPUS_STAFF'
          ? this.prisma.college.findUnique({
              where: { id: staffCollegeId },
              select: { id: true, name: true, slug: true, logoUrl: true, organizationId: true },
            })
          : Promise.resolve(null),
        staffDeptId && primaryRole === RoleType.PROFESSIONAL && affiliation === 'CAMPUS_STAFF'
          ? this.prisma.department.findUnique({
              where: { id: staffDeptId },
              select: { id: true, name: true, code: true },
            })
          : Promise.resolve(null),
      ]);

    const managedCollege = user.ownedColleges[0] ?? managedCollegeFallback ?? null;
    const managedOrganization = user.ownedOrganizations[0] ?? managedOrgFallback ?? null;
    const managedCompany =
      user.ownedCompanies[0] ?? user.companyMemberships?.[0]?.company ?? null;

    const targetInstitutions: { collegeId: string; organizationId: string | null }[] =
      user.educationRecords.map((r) => ({
        collegeId: r.collegeId,
        organizationId: r.college.organizationId,
      }));
    if (staffCollege) {
      targetInstitutions.push({
        collegeId: staffCollege.id,
        organizationId: staffCollege.organizationId,
      });
    }

    const ctx = await this.buildViewerContext(viewer, targetUserId, targetInstitutions);

    const dbPrivacy = user.privacySettings ?? {
      emailVisibility: ProfileVisibility.PRIVATE,
      mobileVisibility: ProfileVisibility.PRIVATE,
      employmentVisibility: ProfileVisibility.MEMBERS_ONLY,
      allowCollegeDataAccess: false,
      allowRecruiterSearch: true,
    };
    const granular = this.extractGranularPrivacy(verDetails);
    const mergedPrivacy = {
      emailVisibility: dbPrivacy.emailVisibility,
      mobileVisibility: dbPrivacy.mobileVisibility,
      employmentVisibility: dbPrivacy.employmentVisibility,
      allowCollegeDataAccess: dbPrivacy.allowCollegeDataAccess,
      allowRecruiterSearch: dbPrivacy.allowRecruiterSearch,
      ...granular,
    };

    const profileVisibility = user.profile?.profileVisibility ?? ProfileVisibility.PUBLIC;
    const canViewFullProfile = this.canView(profileVisibility, ctx);

    const isVerified =
      user.accountStatus === AccountStatus.ACTIVE &&
      (primaryRole === RoleType.STUDENT || primaryRole === RoleType.ALUMNI
        ? user.educationRecords.some((r) => r.verificationStatus === VerificationStatus.APPROVED)
        : true);

    const isAuthorizedForStaffCollege = Boolean(
      staffCollege && ctx.authorizedCollegeIds.has(staffCollege.id),
    );

    const publicInstitution = this.buildPublicInstitutionSummary({
      primaryRole,
      affiliation,
      staffCollege,
      staffDept,
      managedCollege,
      managedOrganization,
      managedCompany,
      verDetails,
    });

    // Tier 1 (public campus/batch anchor) vs Tier 2 (private roll no., remarks, proof doc)
    const visibleEducation = user.educationRecords
      .filter((record) => {
        if (ctx.isOwner || ctx.isSuperAdmin) return true;
        if (ctx.authorizedCollegeIds.has(record.collegeId)) return true;
        return record.verificationStatus === VerificationStatus.APPROVED;
      })
      .map((record) => {
        const showInstitutionalMeta =
          ctx.isOwner || ctx.isSuperAdmin || ctx.authorizedCollegeIds.has(record.collegeId);
        return {
          id: record.id,
          collegeId: record.collegeId,
          departmentId: record.departmentId,
          courseId: record.courseId,
          batchId: record.batchId,
          college: {
            id: record.college.id,
            name: record.college.name,
            slug: record.college.slug,
            logoUrl: record.college.logoUrl,
            city: record.college.city,
            state: record.college.state,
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
                remarks: record.remarks,
                documentUrl: record.documentUrl,
              }
            : {}),
        };
      });

    const canSeePrivateRoleDetails =
      ctx.isOwner || ctx.isSuperAdmin || isAuthorizedForStaffCollege;
    const roleDetails = this.buildRoleDetails({
      primaryRole,
      affiliation,
      verDetails,
      verificationDocUrl: canSeePrivateRoleDetails
        ? (user.accountVerification?.documentUrl ?? null)
        : null,
      profile: user.profile,
      managedCompany,
      managedCollege,
      managedOrganization,
      staffCollege,
      staffDept,
      showAlwaysPrivate: canSeePrivateRoleDetails,
    });

    const collegeConsentActive =
      ctx.isAuthorizedCollegeAdmin &&
      !ctx.isAdvertiserOnly &&
      mergedPrivacy.allowCollegeDataAccess;

    const canViewEmail =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      collegeConsentActive ||
      this.canView(mergedPrivacy.emailVisibility, ctx);

    const canViewMobile =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      collegeConsentActive ||
      this.canView(mergedPrivacy.mobileVisibility, ctx);

    const canViewEmployment =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      collegeConsentActive ||
      (canViewFullProfile && this.canView(mergedPrivacy.employmentVisibility, ctx));

    const canViewBio =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      (canViewFullProfile && this.canView(mergedPrivacy.biographyVisibility, ctx));

    const canViewLocation =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      collegeConsentActive ||
      (canViewFullProfile && this.canView(mergedPrivacy.locationVisibility, ctx));

    const canViewSkills =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      (canViewFullProfile && this.canView(mergedPrivacy.skillsVisibility, ctx));

    const canViewLinks =
      ctx.isOwner ||
      ctx.isSuperAdmin ||
      (canViewFullProfile && this.canView(mergedPrivacy.linksVisibility, ctx));

    const visibleJourney = canViewFullProfile
      ? user.journeyEntries.filter((entry) => this.canView(entry.visibility, ctx))
      : [];

    // Even when profileVisibility === PRIVATE, Tier 1 (Always Public) fields remain visible
    if (!canViewFullProfile) {
      return {
        id: user.id,
        fullName: user.fullName,
        primaryRole,
        roleLabel,
        affiliation,
        affiliationLabel,
        isVerified,
        isRestricted: true,
        profileVisibility,
        publicInstitution,
        profile: {
          profileImageUrl: user.profile?.profileImageUrl ?? null,
          headline: null,
        },
        educationRecords: visibleEducation,
        ...(collegeConsentActive ? { email: user.email, mobileNumber: user.mobileNumber } : {}),
        ...(ctx.isOwner || ctx.isSuperAdmin
          ? {
              accountStatus: user.accountStatus,
              roleDetails,
              documentUrl:
                user.accountVerification?.documentUrl ??
                user.educationRecords[0]?.documentUrl ??
                null,
            }
          : {}),
      };
    }

    return {
      id: user.id,
      fullName: user.fullName,
      primaryRole,
      roleLabel,
      affiliation,
      affiliationLabel,
      isVerified,
      isRestricted: false,
      memberSince: user.createdAt,
      publicInstitution,
      ...(canViewEmail ? { email: user.email } : {}),
      ...(canViewMobile ? { mobileNumber: user.mobileNumber } : {}),
      ...(ctx.isOwner || ctx.isSuperAdmin
        ? {
            accountStatus: user.accountStatus,
            emailVerifiedAt: user.emailVerifiedAt,
            mobileVerifiedAt: user.mobileVerifiedAt,
            verificationStatus: user.accountVerification?.status ?? null,
            documentUrl:
              user.accountVerification?.documentUrl ??
              user.educationRecords[0]?.documentUrl ??
              null,
          }
        : {}),
      profile: {
        headline: user.profile?.headline ?? null,
        biography: canViewBio ? (user.profile?.biography ?? null) : null,
        profileImageUrl: user.profile?.profileImageUrl ?? null,
        coverImageUrl: user.profile?.coverImageUrl ?? null,
        currentLocation: canViewLocation ? (user.profile?.currentLocation ?? null) : null,
        currentCompany: canViewEmployment ? (user.profile?.currentCompany ?? null) : null,
        currentDesignation: canViewEmployment
          ? (user.profile?.currentDesignation ?? null)
          : null,
        websiteUrl: canViewLinks ? (user.profile?.websiteUrl ?? null) : null,
        linkedinUrl: canViewLinks ? (user.profile?.linkedinUrl ?? null) : null,
        profileVisibility,
        ...(ctx.isOwner || ctx.isSuperAdmin
          ? { completionPercent: user.profile?.completionPercent ?? 0 }
          : {}),
      },
      roleDetails:
        canSeePrivateRoleDetails ||
        primaryRole === RoleType.ADVERTISER ||
        primaryRole === RoleType.RECRUITER ||
        primaryRole === RoleType.COLLEGE_ADMIN ||
        primaryRole === RoleType.ORG_ADMIN
          ? roleDetails
          : undefined,
      ...(ctx.isOwner
        ? {
            privacySettings: mergedPrivacy,
            privacyMatrix: {
              alwaysPublic: this.getAlwaysPublicList(primaryRole, affiliation),
              alwaysPrivate: [
                'Verification proof documents (ID cards, degree, GST, authorization letters)',
                'Enrollment / Roll Number',
                'Employee / Faculty ID',
                'Admin review remarks & flagged fields',
                'Passwords, active sessions, OTPs, billing orders & blocked list',
              ],
            },
          }
        : {}),
      educationRecords: visibleEducation,
      experiences: canViewEmployment ? user.experiences : [],
      skills: canViewSkills ? user.skills : [],
      journeyEntries: visibleJourney,
    };
  }

  async updateProfile(targetUserId: string, dto: UpdateProfileDto, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        mobileNumber: true,
        roles: { select: { role: true, scopeType: true, scopeId: true } },
        accountVerification: {
          select: { id: true, primaryRole: true, status: true, details: true, documentUrl: true },
        },
        ownedCompanies: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, name: true, verificationStatus: true },
        },
        companyMemberships: {
          where: { isActive: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            role: true,
            company: { select: { id: true, name: true, verificationStatus: true } },
          },
        },
        ownedColleges: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, name: true } },
        ownedOrganizations: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, name: true },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found.');

    if (
      dto.mobileNumber !== undefined &&
      dto.mobileNumber &&
      dto.mobileNumber !== user.mobileNumber
    ) {
      const taken = await this.prisma.user.findFirst({
        where: { mobileNumber: dto.mobileNumber, id: { not: targetUserId } },
        select: { id: true },
      });
      if (taken) {
        throw new ConflictException(
          'That mobile number is already registered with another account.',
        );
      }
    }

    const primaryRole = this.detectPrimaryRole(user);
    const rd = dto.roleDetails;
    const prevDetails = this.extractDetailsRecord(user.accountVerification?.details);
    const nextDetails: Record<string, unknown> = { ...prevDetails };

    if (rd && primaryRole === RoleType.PROFESSIONAL && (rd.collegeId || rd.departmentId)) {
      const effAff = rd.affiliation ?? this.resolveAffiliation(primaryRole, prevDetails);
      if (effAff === 'CAMPUS_STAFF') {
        const effCollegeId =
          rd.collegeId !== undefined
            ? rd.collegeId
            : typeof prevDetails.collegeId === 'string'
              ? prevDetails.collegeId
              : null;
        if (rd.departmentId && !effCollegeId) {
          throw new BadRequestException('Select a college before choosing a department.');
        }
        if (effCollegeId) {
          await this.validateCollegeHierarchy({
            collegeId: effCollegeId,
            departmentId: rd.departmentId ?? undefined,
          });
        }
      }
    }

    const assignedCollegeId =
      user.roles.find(
        (r) =>
          r.role === RoleType.COLLEGE_ADMIN &&
          r.scopeType === ScopeType.COLLEGE &&
          r.scopeId,
      )?.scopeId ?? null;
    const assignedOrgId =
      user.roles.find(
        (r) =>
          r.role === RoleType.ORG_ADMIN &&
          r.scopeType === ScopeType.ORGANIZATION &&
          r.scopeId,
      )?.scopeId ?? null;

    await this.prisma.$transaction(async (tx) => {
      if (dto.fullName !== undefined || dto.mobileNumber !== undefined) {
        await tx.user.update({
          where: { id: targetUserId },
          data: {
            ...(dto.fullName !== undefined ? { fullName: dto.fullName.trim() } : {}),
            ...(dto.mobileNumber !== undefined ? { mobileNumber: dto.mobileNumber } : {}),
          },
        });
      }

      if (rd) {
        const syncKeys: Array<keyof RoleDetailsInputDto> = [
          'affiliation',
          'collegeId',
          'departmentId',
          'employeeId',
          'joiningYear',
          'companyName',
          'companyWebsite',
          'industry',
          'companySize',
          'headquarters',
          'companyDescription',
          'companyLogoUrl',
          'businessName',
          'businessCategory',
          'businessWebsite',
          'campaignPurpose',
          'collegeName',
          'institutionType',
          'establishmentYear',
          'collegeAddress',
          'collegeCity',
          'collegeState',
          'collegeWebsite',
          'collegeDescription',
          'collegeLogoUrl',
          'collegeCoverUrl',
          'orgName',
          'orgType',
          'orgWebsite',
          'orgDescription',
          'orgLogoUrl',
        ];
        for (const k of syncKeys) {
          if (rd[k] !== undefined) {
            if (rd[k] === null) delete nextDetails[k];
            else nextDetails[k] = rd[k];
          }
        }

        if (primaryRole === RoleType.RECRUITER) {
          const membership = user.companyMemberships?.[0] ?? null;
          const existingComp =
            user.ownedCompanies[0] ??
            (membership?.role === CompanyRecruiterRole.OWNER ? membership.company : null);
          const hasAnyLinkedCompany = Boolean(existingComp || membership?.company);

          if (existingComp) {
            await tx.company.update({
              where: { id: existingComp.id },
              data: {
                ...(rd.companyName !== undefined ? { name: rd.companyName.trim() } : {}),
                ...(rd.industry !== undefined ? { industry: rd.industry } : {}),
                ...(rd.companySize !== undefined
                  ? { companySize: rd.companySize as CompanySize | null }
                  : {}),
                ...(rd.headquarters !== undefined ? { headquarters: rd.headquarters } : {}),
                ...(rd.companyWebsite !== undefined ? { website: rd.companyWebsite } : {}),
                ...(rd.companyDescription !== undefined
                  ? { description: rd.companyDescription }
                  : {}),
                ...(rd.companyLogoUrl !== undefined ? { logoUrl: rd.companyLogoUrl } : {}),
              },
            });
          } else if (!hasAnyLinkedCompany && rd.companyName?.trim()) {
            const base = toSlug(rd.companyName.trim()).slice(0, 100) || 'company';
            const existsSlug = await tx.company.findUnique({
              where: { slug: base },
              select: { id: true },
            });
            await tx.company.create({
              data: {
                name: rd.companyName.trim(),
                slug: existsSlug ? withRandomSuffix(base) : base,
                industry: rd.industry ?? null,
                companySize: (rd.companySize as CompanySize | null) ?? null,
                headquarters: rd.headquarters ?? null,
                website: rd.companyWebsite ?? null,
                description: rd.companyDescription ?? null,
                logoUrl: rd.companyLogoUrl ?? null,
                ownerUserId: targetUserId,
                verificationStatus: VerificationStatus.PENDING,
                recruiters: {
                  create: {
                    userId: targetUserId,
                    role: CompanyRecruiterRole.OWNER,
                    isActive: true,
                  },
                },
              },
            });
          }
        }

        const targetCollegeId = user.ownedColleges[0]?.id ?? assignedCollegeId;
        if (primaryRole === RoleType.COLLEGE_ADMIN && targetCollegeId) {
          await tx.college.update({
            where: { id: targetCollegeId },
            data: {
              ...(rd.collegeName !== undefined ? { name: rd.collegeName.trim() } : {}),
              ...(rd.institutionType !== undefined ? { institutionType: rd.institutionType } : {}),
              ...(rd.establishmentYear !== undefined
                ? { establishmentYear: rd.establishmentYear }
                : {}),
              ...(rd.collegeAddress !== undefined ? { address: rd.collegeAddress } : {}),
              ...(rd.collegeCity !== undefined ? { city: rd.collegeCity } : {}),
              ...(rd.collegeState !== undefined ? { state: rd.collegeState } : {}),
              ...(rd.collegeWebsite !== undefined ? { website: rd.collegeWebsite } : {}),
              ...(rd.collegeDescription !== undefined
                ? { description: rd.collegeDescription }
                : {}),
              ...(rd.collegeLogoUrl !== undefined ? { logoUrl: rd.collegeLogoUrl } : {}),
              ...(rd.collegeCoverUrl !== undefined ? { coverImageUrl: rd.collegeCoverUrl } : {}),
            },
          });
        }

        const targetOrgId = user.ownedOrganizations[0]?.id ?? assignedOrgId;
        if (primaryRole === RoleType.ORG_ADMIN && targetOrgId) {
          await tx.organization.update({
            where: { id: targetOrgId },
            data: {
              ...(rd.orgName !== undefined ? { name: rd.orgName.trim() } : {}),
              ...(rd.orgType !== undefined ? { type: rd.orgType as OrganizationType } : {}),
              ...(rd.orgWebsite !== undefined ? { website: rd.orgWebsite } : {}),
              ...(rd.orgDescription !== undefined ? { description: rd.orgDescription } : {}),
              ...(rd.orgLogoUrl !== undefined ? { logoUrl: rd.orgLogoUrl } : {}),
            },
          });
        }

        const nextDocUrl =
          rd.documentUrl !== undefined
            ? rd.documentUrl
            : (user.accountVerification?.documentUrl ?? null);

        if (user.accountVerification) {
          await tx.accountVerification.update({
            where: { id: user.accountVerification.id },
            data: {
              details: nextDetails as Prisma.InputJsonValue,
              documentUrl: nextDocUrl,
            },
          });
        } else {
          await tx.accountVerification.create({
            data: {
              userId: targetUserId,
              primaryRole,
              status: VerificationStatus.APPROVED,
              details: nextDetails as Prisma.InputJsonValue,
              documentUrl: nextDocUrl,
              flaggedFields: [],
              attemptCount: 1,
            },
          });
        }
      }

      const profileUpdateData: Prisma.UserProfileUpdateInput = {
        ...(dto.headline !== undefined ? { headline: dto.headline } : {}),
        ...(dto.biography !== undefined ? { biography: dto.biography } : {}),
        ...(dto.profileImageUrl !== undefined ? { profileImageUrl: dto.profileImageUrl } : {}),
        ...(dto.coverImageUrl !== undefined ? { coverImageUrl: dto.coverImageUrl } : {}),
        ...(dto.currentLocation !== undefined ? { currentLocation: dto.currentLocation } : {}),
        ...(dto.currentCompany !== undefined ? { currentCompany: dto.currentCompany } : {}),
        ...(dto.currentDesignation !== undefined
          ? { currentDesignation: dto.currentDesignation }
          : {}),
        ...(dto.websiteUrl !== undefined ? { websiteUrl: dto.websiteUrl } : {}),
        ...(dto.linkedinUrl !== undefined ? { linkedinUrl: dto.linkedinUrl } : {}),
        ...(dto.profileVisibility !== undefined
          ? { profileVisibility: dto.profileVisibility }
          : {}),
      };

      if (rd?.companyName && primaryRole === RoleType.RECRUITER && dto.currentCompany === undefined) {
        profileUpdateData.currentCompany = rd.companyName.trim();
      }
      if (rd?.businessName && primaryRole === RoleType.ADVERTISER && dto.currentCompany === undefined) {
        profileUpdateData.currentCompany = rd.businessName;
      }

      await tx.userProfile.upsert({
        where: { userId: targetUserId },
        create: {
          userId: targetUserId,
          ...(profileUpdateData as Omit<Prisma.UserProfileUncheckedCreateInput, 'userId'>),
        },
        update: profileUpdateData,
      });
    });

    await this.recalculateCompletionPercent(targetUserId);
    return this.getProfile(targetUserId, actor);
  }

  async updatePrivacySettings(
    targetUserId: string,
    dto: UpdatePrivacySettingsDto,
    actor: AuthUser,
  ) {
    if (actor.id !== targetUserId) {
      throw new ForbiddenException('Only the account owner can modify privacy settings.');
    }

    const dbPayload: Prisma.UserPrivacySettingsUpdateInput = {
      ...(dto.emailVisibility !== undefined ? { emailVisibility: dto.emailVisibility } : {}),
      ...(dto.mobileVisibility !== undefined ? { mobileVisibility: dto.mobileVisibility } : {}),
      ...(dto.employmentVisibility !== undefined
        ? { employmentVisibility: dto.employmentVisibility }
        : {}),
      ...(dto.allowCollegeDataAccess !== undefined
        ? { allowCollegeDataAccess: dto.allowCollegeDataAccess }
        : {}),
      ...(dto.allowRecruiterSearch !== undefined
        ? { allowRecruiterSearch: dto.allowRecruiterSearch }
        : {}),
    };

    const hasGranular =
      dto.biographyVisibility !== undefined ||
      dto.locationVisibility !== undefined ||
      dto.skillsVisibility !== undefined ||
      dto.linksVisibility !== undefined;

    return this.prisma.$transaction(async (tx) => {
      const privacyRow = await tx.userPrivacySettings.upsert({
        where: { userId: targetUserId },
        create: {
          userId: targetUserId,
          ...(dbPayload as Omit<Prisma.UserPrivacySettingsUncheckedCreateInput, 'userId'>),
        },
        update: dbPayload,
      });

      const userMeta = await tx.user.findUnique({
        where: { id: targetUserId },
        select: {
          roles: { select: { role: true } },
          accountVerification: { select: { id: true, primaryRole: true, details: true } },
        },
      });

      const prevDetails = this.extractDetailsRecord(userMeta?.accountVerification?.details);
      const prevGranular = this.extractGranularPrivacy(prevDetails);

      const nextGranular: GranularPrivacyPrefs = {
        biographyVisibility: dto.biographyVisibility ?? prevGranular.biographyVisibility,
        locationVisibility: dto.locationVisibility ?? prevGranular.locationVisibility,
        skillsVisibility: dto.skillsVisibility ?? prevGranular.skillsVisibility,
        linksVisibility: dto.linksVisibility ?? prevGranular.linksVisibility,
      };

             if (hasGranular) {
        const nextDetails: Record<string, unknown> = {
          ...prevDetails,
          privacyPrefs: nextGranular,
        };

        if (userMeta?.accountVerification) {
          await tx.accountVerification.update({
            where: { id: userMeta.accountVerification.id },
            data: { details: nextDetails as Prisma.InputJsonValue },
          });
        } else {
          const primaryRole = userMeta
            ? this.detectPrimaryRole({ roles: userMeta.roles, accountVerification: null })
            : RoleType.ALUMNI;
          await tx.accountVerification.create({
            data: {
              userId: targetUserId,
              primaryRole,
              status: VerificationStatus.APPROVED,
              details: nextDetails as Prisma.InputJsonValue,
              flaggedFields: [],
              attemptCount: 1,
            },
          });
        }
      }

      return {
        emailVisibility: privacyRow.emailVisibility,
        mobileVisibility: privacyRow.mobileVisibility,
        employmentVisibility: privacyRow.employmentVisibility,
        allowCollegeDataAccess: privacyRow.allowCollegeDataAccess,
        allowRecruiterSearch: privacyRow.allowRecruiterSearch,
        ...nextGranular,
      };
    });
  }

  // ==================== EDUCATION & VERIFICATION ====================

  async addEducation(targetUserId: string, dto: CreateEducationDto, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    let resolvedCollegeId = dto.collegeId;
    if (!resolvedCollegeId && this.systemConfig.isSingleCollegeMode()) {
      resolvedCollegeId = (await this.systemConfig.getDefaultCollegeId()) ?? undefined;
    }
    if (!resolvedCollegeId) throw new BadRequestException('collegeId is required.');

    await this.validateCollegeHierarchy({
      collegeId: resolvedCollegeId,
      departmentId: dto.departmentId ?? undefined,
      courseId: dto.courseId ?? undefined,
      batchId: dto.batchId ?? undefined,
    });

    if (dto.startYear && dto.endYear && dto.endYear < dto.startYear) {
      throw new BadRequestException('End year cannot be earlier than start year.');
    }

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
            ...(dto.documentUrl !== undefined ? { documentUrl: dto.documentUrl } : {}),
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
            documentUrl: dto.documentUrl ?? null,
            verificationStatus: VerificationStatus.PENDING,
          },
          include: educationInclude,
        });

    if (dto.documentUrl) {
      await this.prisma.accountVerification.updateMany({
        where: { userId: targetUserId },
        data: { documentUrl: dto.documentUrl },
      });
    }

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
    if (!existing) throw new NotFoundException('Education record not found.');

    const nextCollegeId = dto.collegeId ?? existing.collegeId;
    const nextDepartmentId =
      dto.departmentId !== undefined ? dto.departmentId : existing.departmentId;
    const nextCourseId =
      dto.courseId !== undefined ? dto.courseId : existing.courseId;
    const nextBatchId =
      dto.batchId !== undefined ? dto.batchId : existing.batchId;

    await this.validateCollegeHierarchy({
      collegeId: nextCollegeId,
      departmentId: nextDepartmentId ?? undefined,
      courseId: nextCourseId ?? undefined,
      batchId: nextBatchId ?? undefined,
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

    const updated = await this.prisma.educationRecord.update({
      where: { id: recordId },
      data: {
        ...(dto.collegeId !== undefined ? { collegeId: dto.collegeId } : {}),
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
          : {}),
        ...(dto.documentUrl !== undefined ? { documentUrl: dto.documentUrl } : {}),
        ...(shouldResetVerification
          ? {
              verificationStatus: VerificationStatus.PENDING,
              reviewedById: null,
              reviewedAt: null,
              remarks: null,
            }
          : {}),
      },
      include: {
        college: { select: { id: true, name: true, slug: true } },
        department: { select: { id: true, name: true, code: true } },
        course: { select: { id: true, name: true } },
        batch: { select: { id: true, graduationYear: true, label: true } },
      },
    });

    if (dto.documentUrl) {
      await this.prisma.accountVerification.updateMany({
        where: { userId: targetUserId },
        data: { documentUrl: dto.documentUrl },
      });
    }

    await this.recalculateCompletionPercent(targetUserId);
    return updated;
  }

  async deleteEducation(targetUserId: string, recordId: string, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);

    const existing = await this.prisma.educationRecord.findFirst({
      where: { id: recordId, userId: targetUserId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Education record not found.');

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

    if (!record) throw new NotFoundException('Education record not found.');

    this.hierarchyScope.assertNotSelfAction(
      record.userId,
      actor.id,
      'You cannot verify your own education record.',
    );

    const authorized = await this.hierarchyScope.canVerifyEducation(actor, record.collegeId);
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
          where: { id: record.userId, accountStatus: AccountStatus.PENDING_VERIFICATION },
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
        data: { educationRecordId: record.id, collegeId: record.collegeId, status: dto.status },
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
    if (!existing) throw new NotFoundException('Experience record not found.');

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
    if (!existing) throw new NotFoundException('Experience record not found.');

    await this.prisma.professionalExperience.delete({ where: { id: recordId } });
    await this.recalculateCompletionPercent(targetUserId);
    return { deleted: true, id: recordId };
  }

  async addSkill(targetUserId: string, dto: CreateSkillDto, actor: AuthUser) {
    this.assertOwnerOrSuperAdmin(targetUserId, actor);
    const skillName = dto.skillName.trim();

    const exists = await this.prisma.userSkill.findFirst({
      where: { userId: targetUserId, skillName: { equals: skillName, mode: 'insensitive' } },
      select: { id: true },
    });
    if (exists) throw new ConflictException('Skill already exists on your profile.');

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
    if (!existing) throw new NotFoundException('Skill not found.');

    await this.prisma.userSkill.delete({ where: { id: skillId } });
    await this.recalculateCompletionPercent(targetUserId);
    return { deleted: true, id: skillId };
  }

  // ==================== MY JOURNEY TIMELINE ====================

  async getJourney(targetUserId: string, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('directory', viewer, 'Member Profiles');

    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        profile: { select: { profileVisibility: true } },
        educationRecords: {
          select: { collegeId: true, college: { select: { organizationId: true } } },
        },
        journeyEntries: { orderBy: [{ displayOrder: 'asc' }, { startDate: 'desc' }] },
      },
    });

    if (!user) throw new NotFoundException('User not found.');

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
      if (blocked) throw new ForbiddenException('This profile is unavailable.');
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
    if (!this.canView(profileVisibility, ctx)) return [];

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
    if (!existing) throw new NotFoundException('Journey entry not found.');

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
        this.prisma.journeyEntry.update({ where: { id }, data: { displayOrder: index } }),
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
    if (!existing) throw new NotFoundException('Journey entry not found.');

    await this.prisma.journeyEntry.delete({ where: { id: entryId } });
    await this.recalculateCompletionPercent(targetUserId);
    return { deleted: true, id: entryId };
  }

  // ==================== HELPERS ====================

  private detectPrimaryRole(user: {
    roles: Array<{ role: RoleType }>;
    accountVerification?: { primaryRole: RoleType } | null;
  }): RoleType {
    const names = new Set(user.roles.map((r) => r.role));
    for (const r of ROLE_PRIORITY) {
      if (names.has(r)) return r;
    }
    return user.accountVerification?.primaryRole ?? RoleType.ALUMNI;
  }

  private resolveAffiliation(
    primaryRole: RoleType,
    details: Record<string, unknown>,
  ): 'CAMPUS_STAFF' | 'EXTERNAL' | null {
    if (primaryRole !== RoleType.PROFESSIONAL) return null;
    if (details.affiliation === 'EXTERNAL') return 'EXTERNAL';
    if (details.affiliation === 'CAMPUS_STAFF') return 'CAMPUS_STAFF';
    if (
      !details.collegeId &&
      !details.departmentId &&
      !details.employeeId &&
      (details.currentCompany || details.currentLocation)
    ) {
      return 'EXTERNAL';
    }
    return 'CAMPUS_STAFF';
  }

  private extractDetailsRecord(raw: unknown): Record<string, unknown> {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return { ...(raw as Record<string, unknown>) };
    }
    return {};
  }

  private extractGranularPrivacy(details: Record<string, unknown>): GranularPrivacyPrefs {
    const raw =
      details.privacyPrefs &&
      typeof details.privacyPrefs === 'object' &&
      !Array.isArray(details.privacyPrefs)
        ? (details.privacyPrefs as Record<string, unknown>)
        : {};

    const pick = (key: keyof GranularPrivacyPrefs): ProfileVisibility => {
      const val = typeof raw[key] === 'string' ? (raw[key] as string) : '';
      return VALID_VISIBILITIES.has(val)
        ? (val as ProfileVisibility)
        : DEFAULT_GRANULAR_PRIVACY[key];
    };

    return {
      biographyVisibility: pick('biographyVisibility'),
      locationVisibility: pick('locationVisibility'),
      skillsVisibility: pick('skillsVisibility'),
      linksVisibility: pick('linksVisibility'),
    };
  }

  private getAlwaysPublicList(
    primaryRole: RoleType,
    affiliation: 'CAMPUS_STAFF' | 'EXTERNAL' | null,
  ): string[] {
    const base = ['Full Name', 'Profile Photo', 'Role Badge', 'Verified Status'];
    if (primaryRole === RoleType.STUDENT || primaryRole === RoleType.ALUMNI) {
      return [...base, 'Verified College Name', 'Graduation Batch / Year'];
    }
    if (primaryRole === RoleType.PROFESSIONAL && affiliation === 'CAMPUS_STAFF') {
      return [...base, 'College & Department Name'];
    }
    if (primaryRole === RoleType.COLLEGE_ADMIN) {
      return [...base, 'Managed College Name & Location'];
    }
    if (primaryRole === RoleType.ORG_ADMIN) {
      return [...base, 'Managed Organization Name'];
    }
    if (primaryRole === RoleType.RECRUITER) {
      return [...base, 'Verified Company Name & Logo'];
    }
    if (primaryRole === RoleType.ADVERTISER) {
      return [...base, 'Brand / Business Name & Category'];
    }
    return base;
  }

  private buildPublicInstitutionSummary(input: {
    primaryRole: RoleType;
    affiliation: 'CAMPUS_STAFF' | 'EXTERNAL' | null;
    staffCollege: { id: string; name: string; slug: string; logoUrl: string | null } | null;
    staffDept: { id: string; name: string; code: string | null } | null;
    managedCollege: {
      id: string;
      name: string;
      slug: string;
      institutionType: string | null;
      establishmentYear: number | null;
      logoUrl: string | null;
      coverImageUrl: string | null;
      website: string | null;
      description: string | null;
      address: string | null;
      city: string | null;
      state: string | null;
      verificationStatus: VerificationStatus;
    } | null;
    managedOrganization: {
      id: string;
      name: string;
      slug: string;
      type: OrganizationType;
      logoUrl: string | null;
      website: string | null;
      description: string | null;
      verificationStatus: VerificationStatus;
    } | null;
    managedCompany: {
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
    } | null;
    verDetails: Record<string, unknown>;
  }) {
    if (input.primaryRole === RoleType.COLLEGE_ADMIN && input.managedCollege) {
      return { kind: 'COLLEGE' as const, ...input.managedCollege };
    }
    if (input.primaryRole === RoleType.ORG_ADMIN && input.managedOrganization) {
      return { kind: 'ORGANIZATION' as const, ...input.managedOrganization };
    }
    if (input.primaryRole === RoleType.RECRUITER && input.managedCompany) {
      return { kind: 'COMPANY' as const, ...input.managedCompany };
    }
    if (input.primaryRole === RoleType.ADVERTISER) {
      const bName =
        typeof input.verDetails.businessName === 'string'
          ? input.verDetails.businessName
          : null;
      if (!bName) return null;
      return {
        kind: 'BRAND' as const,
        name: bName,
        businessCategory:
          typeof input.verDetails.businessCategory === 'string'
            ? input.verDetails.businessCategory
            : null,
        website:
          typeof input.verDetails.businessWebsite === 'string'
            ? input.verDetails.businessWebsite
            : null,
      };
    }
    if (
      input.primaryRole === RoleType.PROFESSIONAL &&
      input.affiliation === 'CAMPUS_STAFF' &&
      input.staffCollege
    ) {
      return {
        kind: 'CAMPUS_STAFF' as const,
        college: input.staffCollege,
        department: input.staffDept,
        joiningYear:
          typeof input.verDetails.joiningYear === 'number'
            ? input.verDetails.joiningYear
            : null,
      };
    }
    return null;
  }

  private buildRoleDetails(input: {
    primaryRole: RoleType;
    affiliation: 'CAMPUS_STAFF' | 'EXTERNAL' | null;
    verDetails: Record<string, unknown>;
    verificationDocUrl: string | null;
    profile: {
      currentCompany: string | null;
      currentDesignation: string | null;
      currentLocation: string | null;
      websiteUrl: string | null;
      linkedinUrl: string | null;
    } | null;
    managedCompany: {
      id: string;
      name: string;
      industry: string | null;
      companySize: CompanySize | null;
      website: string | null;
      logoUrl: string | null;
      description: string | null;
      headquarters: string | null;
      verificationStatus: VerificationStatus;
    } | null;
    managedCollege: {
      id: string;
      name: string;
      institutionType: string | null;
      establishmentYear: number | null;
      logoUrl: string | null;
      coverImageUrl: string | null;
      website: string | null;
      description: string | null;
      address: string | null;
      city: string | null;
      state: string | null;
      verificationStatus: VerificationStatus;
    } | null;
    managedOrganization: {
      id: string;
      name: string;
      type: OrganizationType;
      logoUrl: string | null;
      website: string | null;
      description: string | null;
      verificationStatus: VerificationStatus;
    } | null;
    staffCollege: { id: string; name: string } | null;
    staffDept: { id: string; name: string; code: string | null } | null;
    showAlwaysPrivate: boolean;
  }) {
    const d = input.verDetails;
    const str = (key: string) => (typeof d[key] === 'string' ? (d[key] as string) : null);
    const num = (key: string) => (typeof d[key] === 'number' ? (d[key] as number) : null);

    return {
      ...(input.primaryRole === RoleType.PROFESSIONAL
        ? {
            affiliation: input.affiliation,
            collegeId: str('collegeId'),
            collegeName: input.staffCollege?.name ?? null,
            departmentId: str('departmentId'),
            departmentName: input.staffDept?.name ?? null,
            joiningYear: num('joiningYear'),
            ...(input.showAlwaysPrivate ? { employeeId: str('employeeId') } : {}),
          }
        : {}),
      ...(input.primaryRole === RoleType.RECRUITER
        ? {
            companyId: input.managedCompany?.id ?? null,
            companyName: input.managedCompany?.name ?? str('companyName'),
            industry: input.managedCompany?.industry ?? str('industry'),
            companySize: input.managedCompany?.companySize ?? str('companySize'),
            headquarters: input.managedCompany?.headquarters ?? str('headquarters'),
            companyWebsite:
              input.managedCompany?.website ??
              str('companyWebsite') ??
              input.profile?.websiteUrl ??
              null,
            companyDescription:
              input.managedCompany?.description ?? str('companyDescription'),
            companyLogoUrl: input.managedCompany?.logoUrl ?? str('companyLogoUrl'),
            companyVerificationStatus: input.managedCompany?.verificationStatus ?? null,
          }
        : {}),
      ...(input.primaryRole === RoleType.ADVERTISER
        ? {
            businessName: str('businessName') ?? input.profile?.currentCompany ?? null,
            businessCategory: str('businessCategory'),
            businessWebsite: str('businessWebsite') ?? input.profile?.websiteUrl ?? null,
            ...(input.showAlwaysPrivate ? { campaignPurpose: str('campaignPurpose') } : {}),
          }
        : {}),
      ...(input.primaryRole === RoleType.COLLEGE_ADMIN
        ? {
            collegeId: input.managedCollege?.id ?? null,
            collegeName: input.managedCollege?.name ?? str('collegeName'),
            institutionType: input.managedCollege?.institutionType ?? str('institutionType'),
            establishmentYear:
              input.managedCollege?.establishmentYear ?? num('establishmentYear'),
            collegeAddress: input.managedCollege?.address ?? str('collegeAddress'),
            collegeCity: input.managedCollege?.city ?? str('collegeCity'),
            collegeState: input.managedCollege?.state ?? str('collegeState'),
            collegeWebsite: input.managedCollege?.website ?? str('collegeWebsite'),
            collegeDescription:
              input.managedCollege?.description ?? str('collegeDescription'),
            collegeLogoUrl: input.managedCollege?.logoUrl ?? str('collegeLogoUrl'),
            collegeCoverUrl:
              input.managedCollege?.coverImageUrl ?? str('collegeCoverUrl'),
            collegeVerificationStatus: input.managedCollege?.verificationStatus ?? null,
          }
        : {}),
      ...(input.primaryRole === RoleType.ORG_ADMIN
        ? {
            organizationId: input.managedOrganization?.id ?? null,
            orgName: input.managedOrganization?.name ?? str('orgName'),
            orgType: input.managedOrganization?.type ?? str('orgType'),
            orgWebsite: input.managedOrganization?.website ?? str('orgWebsite'),
            orgDescription: input.managedOrganization?.description ?? str('orgDescription'),
            orgLogoUrl: input.managedOrganization?.logoUrl ?? str('orgLogoUrl'),
            orgVerificationStatus: input.managedOrganization?.verificationStatus ?? null,
          }
        : {}),
      ...(input.showAlwaysPrivate ? { documentUrl: input.verificationDocUrl } : {}),
    };
  }

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }

  private isAdvertiserOnly(actor: AuthUser): boolean {
    const roles = new Set(actor.roles.map((r) => r.role));
    return (
      roles.has(RoleType.ADVERTISER) &&
      !roles.has(RoleType.SUPER_ADMIN) &&
      !roles.has(RoleType.ORG_ADMIN) &&
      !roles.has(RoleType.COLLEGE_ADMIN) &&
      !roles.has(RoleType.MODERATOR)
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
        isAdvertiserOnly: false,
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
      isAdvertiserOnly: this.isAdvertiserOnly(viewer),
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
    if (!college) throw new BadRequestException('Selected college not found.');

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
        select: { id: true, departmentId: true },
      });
      if (!course) throw new BadRequestException('Course does not belong to this college.');
      if (dto.departmentId && course.departmentId && course.departmentId !== dto.departmentId) {
        throw new BadRequestException('Selected course does not belong to the chosen department.');
      }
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
    const [user, eduRows, expCount, skillCount, journeyCount] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          roles: { select: { role: true, scopeType: true, scopeId: true } },
          profile: true,
          accountVerification: { select: { primaryRole: true, details: true, documentUrl: true } },
          ownedCompanies: { take: 1, orderBy: { createdAt: 'desc' } },
          companyMemberships: {
            where: { isActive: true },
            take: 1,
            orderBy: { createdAt: 'desc' },
            include: { company: true },
          },
          ownedColleges: { take: 1, orderBy: { createdAt: 'desc' } },
          ownedOrganizations: { take: 1, orderBy: { createdAt: 'desc' } },
        },
      }),
      this.prisma.educationRecord.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: {
          departmentId: true,
          courseId: true,
          batchId: true,
          enrollmentNumber: true,
          documentUrl: true,
        },
      }),
      this.prisma.professionalExperience.count({ where: { userId } }),
      this.prisma.userSkill.count({ where: { userId } }),
      this.prisma.journeyEntry.count({ where: { userId } }),
    ]);

    if (!user) return 0;

    const p = user.profile;
    const d = this.extractDetailsRecord(user.accountVerification?.details);
    const primaryRole = this.detectPrimaryRole(user);
    const affiliation = this.resolveAffiliation(primaryRole, d);
    const latestEdu = eduRows[0] ?? null;
    const hasDoc = Boolean(user.accountVerification?.documentUrl || latestEdu?.documentUrl);

    let score = 0;

    if (primaryRole === RoleType.STUDENT) {
      if (p?.profileImageUrl) score += 10;
      if (p?.headline) score += 10;
      if (p?.biography) score += 10;
      if (p?.currentLocation) score += 5;
      if (latestEdu) score += 15;
      if (latestEdu?.departmentId || latestEdu?.courseId || latestEdu?.batchId) score += 10;
      if (latestEdu?.enrollmentNumber) score += 10;
      if (skillCount > 0) score += 15;
      if (journeyCount > 0 || expCount > 0) score += 15;
    } else if (primaryRole === RoleType.ALUMNI) {
      if (p?.profileImageUrl) score += 10;
      if (p?.headline) score += 10;
      if (p?.biography) score += 10;
      if (p?.currentLocation) score += 5;
      if (latestEdu) score += 15;
      if (p?.currentCompany || p?.currentDesignation || expCount > 0) score += 20;
      if (skillCount > 0) score += 10;
      if (p?.linkedinUrl) score += 5;
      if (journeyCount > 0) score += 15;
    } else if (primaryRole === RoleType.PROFESSIONAL && affiliation === 'CAMPUS_STAFF') {
      if (p?.profileImageUrl) score += 10;
      if (p?.headline) score += 15;
      if (p?.biography) score += 10;
      if (p?.currentDesignation) score += 15;
      if (d.collegeId) score += 10;
      if (d.departmentId) score += 10;
      if (d.employeeId) score += 10;
      if (p?.linkedinUrl) score += 5;
      if (hasDoc) score += 15;
    } else if (primaryRole === RoleType.RECRUITER) {
      const comp = user.ownedCompanies[0] ?? user.companyMemberships?.[0]?.company ?? null;
      if (p?.profileImageUrl) score += 10;
      if (p?.currentDesignation) score += 10;
      if (p?.biography) score += 10;
      if (p?.linkedinUrl) score += 10;
      if (comp?.name || d.companyName) score += 15;
      if (comp?.industry || d.industry) score += 10;
      if (comp?.companySize || d.companySize) score += 10;
      if (comp?.headquarters || d.headquarters) score += 10;
      if (comp?.website || d.companyWebsite) score += 10;
      if (comp?.logoUrl || d.companyLogoUrl) score += 5;
    } else if (primaryRole === RoleType.ADVERTISER) {
      if (p?.profileImageUrl) score += 10;
      if (p?.currentDesignation) score += 10;
      if (p?.biography) score += 10;
      if (p?.currentLocation) score += 10;
      if (d.businessName) score += 20;
      if (d.businessCategory) score += 15;
      if (d.businessWebsite || p?.websiteUrl) score += 10;
      if (d.campaignPurpose) score += 15;
    } else if (primaryRole === RoleType.COLLEGE_ADMIN) {
      const assignedColId =
        user.roles.find(
          (r) =>
            r.role === RoleType.COLLEGE_ADMIN &&
            r.scopeType === ScopeType.COLLEGE &&
            r.scopeId,
        )?.scopeId ?? null;
      const col =
        user.ownedColleges[0] ??
        (assignedColId
          ? await this.prisma.college.findUnique({ where: { id: assignedColId } })
          : null);
      if (p?.profileImageUrl) score += 10;
      if (p?.currentDesignation) score += 10;
      if (p?.biography) score += 10;
      if (col?.name || d.collegeName) score += 15;
      if (col?.institutionType || d.institutionType) score += 10;
      if (col?.city || d.collegeCity) score += 10;
      if (col?.website || d.collegeWebsite) score += 10;
      if (col?.description || d.collegeDescription) score += 15;
      if (col?.logoUrl || d.collegeLogoUrl) score += 10;
    } else if (primaryRole === RoleType.ORG_ADMIN) {
      const assignedOrgId =
        user.roles.find(
          (r) =>
            r.role === RoleType.ORG_ADMIN &&
            r.scopeType === ScopeType.ORGANIZATION &&
            r.scopeId,
        )?.scopeId ?? null;
      const org =
        user.ownedOrganizations[0] ??
        (assignedOrgId
          ? await this.prisma.organization.findUnique({ where: { id: assignedOrgId } })
          : null);
      if (p?.profileImageUrl) score += 10;
      if (p?.currentDesignation) score += 10;
      if (p?.biography) score += 10;
      if (org?.name || d.orgName) score += 25;
      if (org?.type || d.orgType) score += 15;
      if (org?.website || d.orgWebsite) score += 15;
      if (org?.description || d.orgDescription) score += 15;
    } else {
      if (p?.profileImageUrl) score += 10;
      if (p?.headline) score += 15;
      if (p?.biography) score += 15;
      if (p?.currentLocation) score += 10;
      if (p?.currentCompany || p?.currentDesignation) score += 15;
      if (expCount > 0) score += 15;
      if (skillCount > 0) score += 10;
      if (p?.linkedinUrl || journeyCount > 0) score += 10;
    }

    score = Math.min(100, Math.max(0, score));

    await this.prisma.userProfile.upsert({
      where: { userId },
      create: { userId, completionPercent: score },
      update: { completionPercent: score },
    });

    return score;
  }
}

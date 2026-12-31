import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  AccountStatus,
  ConnectionStatus,
  Prisma,
  ProfileVisibility,
  RoleType,
  ScopeType,
  VerificationStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { DirectorySearchQueryDto } from './dto/network.dto.js';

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
export class DirectoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async searchAlumni(query: DirectorySearchQueryDto, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('directory', viewer, 'Alumni Directory');

    const {
      page,
      limit,
      search,
      organizationId,
      collegeId,
      departmentId,
      courseId,
      batchId,
      graduationYear,
      company,
      location,
      skill,
      isCurrentStudent,
      verificationStatus,
    } = query;

    if (collegeId) {
      const college = await this.prisma.college.findUnique({
        where: { id: collegeId },
        select: { id: true },
      });
      if (!college) throw new NotFoundException('College not found.');
    }

    const isSuperAdmin = viewer ? this.isSuperAdmin(viewer) : false;
    const isAdvertiserOnly = viewer ? this.isAdvertiserOnly(viewer) : false;
    const adminCollegeIds = viewer ? await this.getAdminCollegeIds(viewer) : [];
    const adminCollegeSet = new Set(adminCollegeIds);

    const canFilterUnverified =
      isSuperAdmin || Boolean(collegeId && adminCollegeSet.has(collegeId));

    if (
      verificationStatus &&
      verificationStatus !== VerificationStatus.APPROVED &&
      !canFilterUnverified
    ) {
      throw new ForbiddenException(
        'Only authorized college administrators can filter unverified records.',
      );
    }

    const effectiveEduStatus = verificationStatus ?? VerificationStatus.APPROVED;

    const { blockedIds, connectedIds, relatedIds } = viewer
      ? await this.getViewerRelations(viewer.id)
      : { blockedIds: [] as string[], connectedIds: [] as string[], relatedIds: [] as string[] };
    const connectedSet = new Set(connectedIds);

    const andConditions: Prisma.UserWhereInput[] = [
      { accountStatus: AccountStatus.ACTIVE },
    ];

    if (query.excludeRelated && viewer) {
      const excluded = [...new Set([viewer.id, ...blockedIds, ...relatedIds])];
      andConditions.push({ id: { notIn: excluded } });
    } else if (blockedIds.length > 0) {
      andConditions.push({ id: { notIn: blockedIds } });
    }

    if (!isSuperAdmin) {
      if (!viewer) {
        andConditions.push({
          profile: { is: { profileVisibility: ProfileVisibility.PUBLIC } },
        });
      } else {
        const visibilityOr: Prisma.UserWhereInput[] = [
          { id: viewer.id },
          {
            profile: {
              is: {
                profileVisibility: {
                  in: [ProfileVisibility.PUBLIC, ProfileVisibility.MEMBERS_ONLY],
                },
              },
            },
          },
        ];
        if (connectedIds.length > 0) {
          visibilityOr.push({
            AND: [
              { id: { in: connectedIds } },
              {
                profile: {
                  is: { profileVisibility: ProfileVisibility.CONNECTIONS_ONLY },
                },
              },
            ],
          });
        }
        andConditions.push({ OR: visibilityOr });
      }
    }

    if (viewer && this.isRecruiterOnly(viewer)) {
      andConditions.push({
        privacySettings: { is: { allowRecruiterSearch: true } },
      });
    }

    const hasEducationFilter = Boolean(
      organizationId ||
        collegeId ||
        departmentId ||
        courseId ||
        batchId ||
        graduationYear !== undefined ||
        isCurrentStudent !== undefined ||
        verificationStatus,
    );

    if (hasEducationFilter) {
      const eduFilter: Prisma.EducationRecordWhereInput = {
        verificationStatus: effectiveEduStatus,
        ...(collegeId ? { collegeId } : {}),
        ...(organizationId ? { college: { organizationId } } : {}),
        ...(departmentId ? { departmentId } : {}),
        ...(courseId ? { courseId } : {}),
        ...(batchId ? { batchId } : {}),
        ...(isCurrentStudent !== undefined ? { isCurrentStudent } : {}),
        ...(graduationYear !== undefined
          ? { OR: [{ batch: { graduationYear } }, { endYear: graduationYear }] }
          : {}),
      };
      andConditions.push({ educationRecords: { some: eduFilter } });
    }

    if (location) {
      const hiddenLocationIds = !isSuperAdmin
        ? await this.getHiddenPrefUserIds('locationVisibility', viewer, connectedIds)
        : [];
      andConditions.push({
        profile: { is: { currentLocation: { contains: location.trim(), mode: 'insensitive' } } },
        ...(hiddenLocationIds.length > 0 ? { id: { notIn: hiddenLocationIds } } : {}),
      });
    }

    if (skill) {
      const hiddenSkillIds = !isSuperAdmin
        ? await this.getHiddenPrefUserIds('skillsVisibility', viewer, connectedIds)
        : [];
      andConditions.push({
        skills: { some: { skillName: { contains: skill.trim(), mode: 'insensitive' } } },
        ...(hiddenSkillIds.length > 0 ? { id: { notIn: hiddenSkillIds } } : {}),
      });
    }

    if (company) {
      const companyMatch: Prisma.UserWhereInput = {
        profile: { is: { currentCompany: { contains: company.trim(), mode: 'insensitive' } } },
      };

      if (isSuperAdmin) {
        andConditions.push(companyMatch);
      } else {
        const empOr: Prisma.UserWhereInput[] = [
          { privacySettings: { is: { employmentVisibility: ProfileVisibility.PUBLIC } } },
        ];

        if (viewer) {
          empOr.push({ id: viewer.id });
          empOr.push({
            privacySettings: { is: { employmentVisibility: ProfileVisibility.MEMBERS_ONLY } },
          });
          if (connectedIds.length > 0) {
            empOr.push({
              AND: [
                { id: { in: connectedIds } },
                {
                  privacySettings: {
                    is: { employmentVisibility: ProfileVisibility.CONNECTIONS_ONLY },
                  },
                },
              ],
            });
          }
          if (adminCollegeIds.length > 0 && !isAdvertiserOnly) {
            empOr.push({
              AND: [
                { privacySettings: { is: { allowCollegeDataAccess: true } } },
                { educationRecords: { some: { collegeId: { in: adminCollegeIds } } } },
              ],
            });
          }
        }

        andConditions.push({ AND: [companyMatch, { OR: empOr }] });
      }
    }

    if (search) {
      const term = search.trim();
      const hiddenSkillIds = !isSuperAdmin
        ? await this.getHiddenPrefUserIds('skillsVisibility', viewer, connectedIds)
        : [];
      andConditions.push({
        OR: [
          { fullName: { contains: term, mode: 'insensitive' } },
          { profile: { is: { headline: { contains: term, mode: 'insensitive' } } } },
          {
            AND: [
              { skills: { some: { skillName: { contains: term, mode: 'insensitive' } } } },
              ...(hiddenSkillIds.length > 0 ? [{ id: { notIn: hiddenSkillIds } }] : []),
            ],
          },
        ],
      });
    }

    const where: Prisma.UserWhereInput = { AND: andConditions };

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { fullName: 'asc' },
        select: {
          id: true,
          fullName: true,
          roles: { select: { role: true } },
          accountVerification: { select: { primaryRole: true, details: true } },
          profile: {
            select: {
              headline: true,
              profileImageUrl: true,
              currentLocation: true,
              currentCompany: true,
              currentDesignation: true,
              profileVisibility: true,
            },
          },
          privacySettings: {
            select: {
              employmentVisibility: true,
              allowCollegeDataAccess: true,
            },
          },
          educationRecords: {
            orderBy: [{ endYear: 'desc' }, { startYear: 'desc' }],
            select: {
              collegeId: true,
              startYear: true,
              endYear: true,
              isCurrentStudent: true,
              verificationStatus: true,
              college: { select: { id: true, name: true, slug: true, logoUrl: true } },
              department: { select: { id: true, name: true, code: true } },
              course: { select: { id: true, name: true } },
              batch: { select: { id: true, graduationYear: true, label: true } },
            },
          },
          skills: { take: 10, orderBy: { skillName: 'asc' }, select: { skillName: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    const userIds = users.map((u) => u.id);
    const [followingSet, connectionMap] =
      viewer && userIds.length > 0
        ? await this.getViewerRelationshipMaps(viewer.id, userIds)
        : [
            new Set<string>(),
            new Map<string, { status: string; connectionId: string }>(),
          ];

    const items = users.map((u) => {
      const primaryRole = this.detectPrimaryRole(u);
      const details = this.extractDetails(u.accountVerification?.details);
      const roleLabel =
        primaryRole === RoleType.PROFESSIONAL && details.affiliation === 'CAMPUS_STAFF'
          ? 'Faculty / Staff'
          : ROLE_LABELS[primaryRole];

      const sharesAdminCollege =
        !isAdvertiserOnly &&
        u.educationRecords.some((er) => adminCollegeSet.has(er.collegeId));
      const collegeConsent =
        sharesAdminCollege && Boolean(u.privacySettings?.allowCollegeDataAccess);

      const empVis = u.privacySettings?.employmentVisibility ?? ProfileVisibility.MEMBERS_ONLY;
      const locVis = this.readGranularVisibility(details, 'locationVisibility', ProfileVisibility.PUBLIC);
      const skillVis = this.readGranularVisibility(details, 'skillsVisibility', ProfileVisibility.PUBLIC);

      const canViewLevel = (vis: ProfileVisibility): boolean => {
        if (isSuperAdmin || viewer?.id === u.id) return true;
        if (vis === ProfileVisibility.PUBLIC) return true;
        if (vis === ProfileVisibility.MEMBERS_ONLY) return Boolean(viewer);
        if (vis === ProfileVisibility.CONNECTIONS_ONLY) return connectedSet.has(u.id);
        return false;
      };

      const canSeeEmployment = collegeConsent || canViewLevel(empVis);
      const canSeeLocation = collegeConsent || canViewLevel(locVis);
      const canSeeSkills = canViewLevel(skillVis);

      const visibleEducation = u.educationRecords
        .filter(
          (er) =>
            isSuperAdmin ||
            viewer?.id === u.id ||
            adminCollegeSet.has(er.collegeId) ||
            er.verificationStatus === VerificationStatus.APPROVED,
        )
        .map((er) => ({
          college: er.college,
          department: er.department,
          course: er.course,
          batch: er.batch,
          startYear: er.startYear,
          endYear: er.endYear,
          isCurrentStudent: er.isCurrentStudent,
          ...(isSuperAdmin || viewer?.id === u.id || adminCollegeSet.has(er.collegeId)
            ? { verificationStatus: er.verificationStatus }
            : {}),
        }));

      return {
        id: u.id,
        fullName: u.fullName,
        primaryRole,
        roleLabel,
        headline: u.profile?.headline ?? null,
        profileImageUrl: u.profile?.profileImageUrl ?? null,
        currentLocation: canSeeLocation ? (u.profile?.currentLocation ?? null) : null,
        currentCompany: canSeeEmployment ? (u.profile?.currentCompany ?? null) : null,
        currentDesignation: canSeeEmployment ? (u.profile?.currentDesignation ?? null) : null,
        collegeName: visibleEducation[0]?.college?.name ?? null,
        graduationYear:
          visibleEducation[0]?.batch?.graduationYear ??
          visibleEducation[0]?.endYear ??
          null,
        education: visibleEducation,
        skills: canSeeSkills ? u.skills.map((s) => s.skillName) : [],
        ...(viewer
          ? {
              isFollowing: followingSet.has(u.id),
              connectionStatus:
                viewer.id === u.id
                  ? 'SELF'
                  : (connectionMap.get(u.id)?.status ?? 'NONE'),
              connectionId:
                viewer.id === u.id
                  ? null
                  : (connectionMap.get(u.id)?.connectionId ?? null),
            }
          : {}),
      };
    });

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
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

  private extractDetails(raw: unknown): Record<string, unknown> {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
    return {};
  }

  private readGranularVisibility(
    details: Record<string, unknown>,
    key: 'locationVisibility' | 'skillsVisibility',
    fallback: ProfileVisibility,
  ): ProfileVisibility {
    const prefs =
      details.privacyPrefs &&
      typeof details.privacyPrefs === 'object' &&
      !Array.isArray(details.privacyPrefs)
        ? (details.privacyPrefs as Record<string, unknown>)
        : {};
    const val = prefs[key];
    if (
      val === ProfileVisibility.PUBLIC ||
      val === ProfileVisibility.MEMBERS_ONLY ||
      val === ProfileVisibility.CONNECTIONS_ONLY ||
      val === ProfileVisibility.PRIVATE
    ) {
      return val;
    }
    return fallback;
  }

  private async getHiddenPrefUserIds(
    key: 'locationVisibility' | 'skillsVisibility',
    viewer: AuthUser | null,
    connectedIds: string[],
  ): Promise<string[]> {
    const hiddenLevels: string[] = [ProfileVisibility.PRIVATE];
    if (!viewer) {
      hiddenLevels.push(ProfileVisibility.MEMBERS_ONLY, ProfileVisibility.CONNECTIONS_ONLY);
    }

    const rows = await this.prisma.accountVerification.findMany({
      where: {
        OR: hiddenLevels.map((lvl) => ({
          details: { path: ['privacyPrefs', key], equals: lvl },
        })),
      },
      select: { userId: true, details: true },
    });

    const connectedSet = new Set(connectedIds);
    const out: string[] = [];
    for (const r of rows) {
      if (viewer && r.userId === viewer.id) continue;
      const d = this.extractDetails(r.details);
      const vis = this.readGranularVisibility(d, key, ProfileVisibility.PUBLIC);
      if (vis === ProfileVisibility.PRIVATE) out.push(r.userId);
      else if (vis === ProfileVisibility.CONNECTIONS_ONLY && !connectedSet.has(r.userId)) out.push(r.userId);
      else if (vis === ProfileVisibility.MEMBERS_ONLY && !viewer) out.push(r.userId);
    }
    return out;
  }

  private isSuperAdmin(viewer: AuthUser): boolean {
    return viewer.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }

  private isRecruiterOnly(viewer: AuthUser): boolean {
    const roles = new Set(viewer.roles.map((r) => r.role));
    return (
      roles.has(RoleType.RECRUITER) &&
      !roles.has(RoleType.SUPER_ADMIN) &&
      !roles.has(RoleType.ORG_ADMIN) &&
      !roles.has(RoleType.COLLEGE_ADMIN) &&
      !roles.has(RoleType.MODERATOR) &&
      !roles.has(RoleType.ALUMNI) &&
      !roles.has(RoleType.STUDENT) &&
      !roles.has(RoleType.PROFESSIONAL)
    );
  }

  private isAdvertiserOnly(viewer: AuthUser): boolean {
    const roles = new Set(viewer.roles.map((r) => r.role));
    return (
      roles.has(RoleType.ADVERTISER) &&
      !roles.has(RoleType.SUPER_ADMIN) &&
      !roles.has(RoleType.ORG_ADMIN) &&
      !roles.has(RoleType.COLLEGE_ADMIN) &&
      !roles.has(RoleType.MODERATOR)
    );
  }

  private async getAdminCollegeIds(viewer: AuthUser): Promise<string[]> {
    const directCollegeIds = viewer.roles
      .filter(
        (r) =>
          (r.role === RoleType.COLLEGE_ADMIN || r.role === RoleType.MODERATOR) &&
          r.scopeType === ScopeType.COLLEGE &&
          r.scopeId,
      )
      .map((r) => r.scopeId as string);

    const orgIds = viewer.roles
      .filter(
        (r) =>
          r.role === RoleType.ORG_ADMIN &&
          r.scopeType === ScopeType.ORGANIZATION &&
          r.scopeId,
      )
      .map((r) => r.scopeId as string);

    if (orgIds.length === 0) return directCollegeIds;

    const orgColleges = await this.prisma.college.findMany({
      where: { organizationId: { in: orgIds } },
      select: { id: true },
    });

    return [...new Set([...directCollegeIds, ...orgColleges.map((c) => c.id)])];
  }

  private async getViewerRelations(viewerId: string) {
    const rows = await this.prisma.userConnection.findMany({
      where: { OR: [{ requesterId: viewerId }, { addresseeId: viewerId }] },
      select: { requesterId: true, addresseeId: true, status: true },
    });

    const blockedIds: string[] = [];
    const connectedIds: string[] = [];
    const relatedIds: string[] = [];

    for (const r of rows) {
      const peerId = r.requesterId === viewerId ? r.addresseeId : r.requesterId;
      relatedIds.push(peerId);
      if (r.status === ConnectionStatus.BLOCKED) blockedIds.push(peerId);
      else if (r.status === ConnectionStatus.ACCEPTED) connectedIds.push(peerId);
    }

    return { blockedIds, connectedIds, relatedIds };
  }

  private async getViewerRelationshipMaps(
    viewerId: string,
    targetUserIds: string[],
  ): Promise<[Set<string>, Map<string, { status: string; connectionId: string }>]> {
    const [follows, connections] = await Promise.all([
      this.prisma.userFollow.findMany({
        where: { followerId: viewerId, followingId: { in: targetUserIds } },
        select: { followingId: true },
      }),
      this.prisma.userConnection.findMany({
        where: {
          status: { in: [ConnectionStatus.ACCEPTED, ConnectionStatus.PENDING] },
          OR: [
            { requesterId: viewerId, addresseeId: { in: targetUserIds } },
            { addresseeId: viewerId, requesterId: { in: targetUserIds } },
          ],
        },
        select: { id: true, requesterId: true, addresseeId: true, status: true },
      }),
    ]);

    const followingSet = new Set(follows.map((f) => f.followingId));
    const connectionMap = new Map<string, { status: string; connectionId: string }>();

    for (const c of connections) {
      const peerId = c.requesterId === viewerId ? c.addresseeId : c.requesterId;
      if (c.status === ConnectionStatus.ACCEPTED) {
        connectionMap.set(peerId, { status: 'CONNECTED', connectionId: c.id });
      } else if (
        c.status === ConnectionStatus.PENDING &&
        connectionMap.get(peerId)?.status !== 'CONNECTED'
      ) {
        connectionMap.set(peerId, {
          status: c.requesterId === viewerId ? 'PENDING_SENT' : 'PENDING_RECEIVED',
          connectionId: c.id,
        });
      }
    }

    return [followingSet, connectionMap];
  }
}

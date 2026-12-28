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
import { DirectorySearchQueryDto } from './dto/network.dto.js';

@Injectable()
export class DirectoryService {
  constructor(private readonly prisma: PrismaService) {}

  async searchAlumni(query: DirectorySearchQueryDto, viewer: AuthUser | null) {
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
      if (!college) {
        throw new NotFoundException('College not found.');
      }
    }

    const isSuperAdmin = viewer ? this.isSuperAdmin(viewer) : false;
    const adminCollegeIds = viewer ? await this.getAdminCollegeIds(viewer) : [];
    const adminCollegeSet = new Set(adminCollegeIds);

    // Only Super Admin or authorized admin for the requested college can filter unverified records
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
      : {
          blockedIds: [] as string[],
          connectedIds: [] as string[],
          relatedIds: [] as string[],
        };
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

    // Profile visibility boundary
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

    // Respect allowRecruiterSearch for recruiter-only viewers
    if (viewer && this.isRecruiterOnly(viewer)) {
      andConditions.push({
        privacySettings: { is: { allowRecruiterSearch: true } },
      });
    }

    // Education filters (organization, college, department, course, batch, graduationYear)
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
          ? {
              OR: [
                { batch: { graduationYear } },
                { endYear: graduationYear },
              ],
            }
          : {}),
      };
      andConditions.push({ educationRecords: { some: eduFilter } });
    }

    if (location) {
      andConditions.push({
        profile: {
          is: { currentLocation: { contains: location.trim(), mode: 'insensitive' } },
        },
      });
    }

    if (skill) {
      andConditions.push({
        skills: {
          some: { skillName: { contains: skill.trim(), mode: 'insensitive' } },
        },
      });
    }

    // Anti-inference protection: company filter only matches users whose employment is visible to viewer
    if (company) {
      const companyMatch: Prisma.UserWhereInput = {
        profile: {
          is: { currentCompany: { contains: company.trim(), mode: 'insensitive' } },
        },
      };

      if (isSuperAdmin) {
        andConditions.push(companyMatch);
      } else {
        const empOr: Prisma.UserWhereInput[] = [
          {
            privacySettings: {
              is: { employmentVisibility: ProfileVisibility.PUBLIC },
            },
          },
        ];

        if (viewer) {
          empOr.push({ id: viewer.id });
          empOr.push({
            privacySettings: {
              is: { employmentVisibility: ProfileVisibility.MEMBERS_ONLY },
            },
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
          if (adminCollegeIds.length > 0) {
            empOr.push({
              AND: [
                { privacySettings: { is: { allowCollegeDataAccess: true } } },
                {
                  educationRecords: {
                    some: { collegeId: { in: adminCollegeIds } },
                  },
                },
              ],
            });
          }
        }

        andConditions.push({ AND: [companyMatch, { OR: empOr }] });
      }
    }

    if (search) {
      const term = search.trim();
      andConditions.push({
        OR: [
          { fullName: { contains: term, mode: 'insensitive' } },
          { profile: { is: { headline: { contains: term, mode: 'insensitive' } } } },
          { skills: { some: { skillName: { contains: term, mode: 'insensitive' } } } },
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
          skills: {
            take: 10,
            orderBy: { skillName: 'asc' },
            select: { skillName: true },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    // Batch-fetch viewer's follow & connection status (no N+1)
    const userIds = users.map((u) => u.id);
    const [followingSet, connectionMap] =
      viewer && userIds.length > 0
        ? await this.getViewerRelationshipMaps(viewer.id, userIds)
        : [
            new Set<string>(),
            new Map<string, { status: string; connectionId: string }>(),
          ];

    const items = users.map((u) => {
      const sharesAdminCollege = u.educationRecords.some((er) =>
        adminCollegeSet.has(er.collegeId),
      );
      const empVis =
        u.privacySettings?.employmentVisibility ?? ProfileVisibility.MEMBERS_ONLY;

      const canSeeEmployment =
        isSuperAdmin ||
        viewer?.id === u.id ||
        empVis === ProfileVisibility.PUBLIC ||
        (Boolean(viewer) && empVis === ProfileVisibility.MEMBERS_ONLY) ||
        (empVis === ProfileVisibility.CONNECTIONS_ONLY && connectedSet.has(u.id)) ||
        (sharesAdminCollege && Boolean(u.privacySettings?.allowCollegeDataAccess));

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
        headline: u.profile?.headline ?? null,
        profileImageUrl: u.profile?.profileImageUrl ?? null,
        currentLocation: u.profile?.currentLocation ?? null,
        currentCompany: canSeeEmployment ? (u.profile?.currentCompany ?? null) : null,
        currentDesignation: canSeeEmployment ? (u.profile?.currentDesignation ?? null) : null,
        education: visibleEducation,
        skills: u.skills.map((s) => s.skillName),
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

    if (orgIds.length === 0) {
      return directCollegeIds;
    }

    const orgColleges = await this.prisma.college.findMany({
      where: { organizationId: { in: orgIds } },
      select: { id: true },
    });

    return [...new Set([...directCollegeIds, ...orgColleges.map((c) => c.id)])];
  }

  private async getViewerRelations(viewerId: string) {
    const rows = await this.prisma.userConnection.findMany({
      where: {
        OR: [{ requesterId: viewerId }, { addresseeId: viewerId }],
      },
      select: { requesterId: true, addresseeId: true, status: true },
    });

    const blockedIds: string[] = [];
    const connectedIds: string[] = [];
    const relatedIds: string[] = [];

    for (const r of rows) {
      const peerId = r.requesterId === viewerId ? r.addresseeId : r.requesterId;
      relatedIds.push(peerId);
      if (r.status === ConnectionStatus.BLOCKED) {
        blockedIds.push(peerId);
      } else if (r.status === ConnectionStatus.ACCEPTED) {
        connectedIds.push(peerId);
      }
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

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
  ProfileVisibility,
  RoleType,
  ScopeType,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimePushService } from '../notifications/realtime-push.service.js';
import { ListFollowsQueryDto } from './dto/network.dto.js';

const USER_SUMMARY_SELECT = {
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
    },
  },
} as const;

@Injectable()
export class NetworkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly realtimePush: RealtimePushService,
  ) {}

  // ==================== FOLLOW / UNFOLLOW ====================

  async followUser(targetUserId: string, actor: AuthUser) {
    if (targetUserId === actor.id) {
      throw new BadRequestException('You cannot follow yourself.');
    }

    await this.assertActiveUserExists(targetUserId);
    await this.assertNotBlocked(actor.id, targetUserId);

    const existing = await this.prisma.userFollow.findUnique({
      where: {
        followerId_followingId: {
          followerId: actor.id,
          followingId: targetUserId,
        },
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('You are already following this user.');
    }

    const follow = await this.prisma.userFollow.create({
      data: {
        followerId: actor.id,
        followingId: targetUserId,
      },
    });

    void this.notificationsService
      .enqueueInApp(
        {
          userId: targetUserId,
          type: NotificationType.SYSTEM,
          title: 'New follower',
          body: `${actor.fullName} started following you.`,
          data: {
            kind: 'NEW_FOLLOWER',
            actorId: actor.id,
            actorName: actor.fullName,
            followId: follow.id,
          },
        },
        `follow:${actor.id}:${targetUserId}`,
      )
      .catch(() => undefined);

    return { following: true, followId: follow.id, targetUserId };
  }

  async unfollowUser(targetUserId: string, actor: AuthUser) {
    const deleted = await this.prisma.userFollow.deleteMany({
      where: {
        followerId: actor.id,
        followingId: targetUserId,
      },
    });

    return { following: false, removed: deleted.count > 0, targetUserId };
  }

  async listFollowers(query: ListFollowsQueryDto, actor: AuthUser) {
    const targetUserId = query.userId ?? actor.id;
    const { page, limit, search } = query;

    if (targetUserId !== actor.id) {
      await this.assertNotBlocked(actor.id, targetUserId);
    }

    const blockedIds = await this.getBlockedUserIds(actor.id);
    const connectedIds = await this.getAcceptedConnectionIds(actor.id);

    const where = {
      followingId: targetUserId,
      follower: {
        accountStatus: AccountStatus.ACTIVE,
        ...(blockedIds.length > 0 ? { id: { notIn: blockedIds } } : {}),
        ...(search ? { fullName: { contains: search, mode: 'insensitive' as const } } : {}),
      },
    };

    const [rows, total] = await Promise.all([
      this.prisma.userFollow.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { follower: { select: USER_SUMMARY_SELECT } },
      }),
      this.prisma.userFollow.count({ where }),
    ]);

    return {
      items: rows.map((row) => ({
        followedAt: row.createdAt,
        user: this.sanitizeUserCard(row.follower, actor, connectedIds),
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listFollowing(query: ListFollowsQueryDto, actor: AuthUser) {
    const targetUserId = query.userId ?? actor.id;
    const { page, limit, search } = query;

    if (targetUserId !== actor.id) {
      await this.assertNotBlocked(actor.id, targetUserId);
    }

    const blockedIds = await this.getBlockedUserIds(actor.id);
    const connectedIds = await this.getAcceptedConnectionIds(actor.id);

    const where = {
      followerId: targetUserId,
      following: {
        accountStatus: AccountStatus.ACTIVE,
        ...(blockedIds.length > 0 ? { id: { notIn: blockedIds } } : {}),
        ...(search ? { fullName: { contains: search, mode: 'insensitive' as const } } : {}),
      },
    };

    const [rows, total] = await Promise.all([
      this.prisma.userFollow.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { following: { select: USER_SUMMARY_SELECT } },
      }),
      this.prisma.userFollow.count({ where }),
    ]);

    return {
      items: rows.map((row) => ({
        followedAt: row.createdAt,
        user: this.sanitizeUserCard(row.following, actor, connectedIds),
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ==================== CONNECTIONS ====================

  async sendConnectionRequest(addresseeId: string, actor: AuthUser) {
    if (addresseeId === actor.id) {
      throw new BadRequestException('You cannot connect with yourself.');
    }

    await this.assertActiveUserExists(addresseeId);

    const existingRows = await this.prisma.userConnection.findMany({
      where: {
        OR: [
          { requesterId: actor.id, addresseeId },
          { requesterId: addresseeId, addresseeId: actor.id },
        ],
      },
    });

    if (existingRows.some((r) => r.status === ConnectionStatus.BLOCKED)) {
      throw new ForbiddenException('Unable to send a connection request to this user.');
    }

    const acceptedRow = existingRows.find(
      (r) => r.status === ConnectionStatus.ACCEPTED,
    );
    if (acceptedRow) {
      throw new ConflictException('You are already connected with this user.');
    }

    const pendingRow = existingRows.find(
      (r) => r.status === ConnectionStatus.PENDING,
    );
    if (pendingRow) {
      if (pendingRow.requesterId === actor.id) {
        throw new ConflictException('Connection request already sent.');
      }
      throw new ConflictException(
        'This user has already sent you a connection request. Please accept or reject it.',
      );
    }

    const rejectedIds = existingRows
      .filter((r) => r.status === ConnectionStatus.REJECTED)
      .map((r) => r.id);

    if (rejectedIds.length > 0) {
      await this.prisma.userConnection.deleteMany({
        where: { id: { in: rejectedIds } },
      });
    }

    const created = await this.prisma.userConnection.create({
      data: {
        requesterId: actor.id,
        addresseeId,
        status: ConnectionStatus.PENDING,
      },
    });

    void this.notificationsService
      .enqueueInApp({
        userId: addresseeId,
        type: NotificationType.SYSTEM,
        title: 'New connection request',
        body: `${actor.fullName} sent you a connection request.`,
        data: {
          kind: 'CONNECTION_REQUEST',
          connectionId: created.id,
          requesterId: actor.id,
          requesterName: actor.fullName,
        },
      })
      .catch(() => undefined);

    return created;
  }

  async acceptConnection(connectionId: string, actor: AuthUser) {
    const connection = await this.prisma.userConnection.findUnique({
      where: { id: connectionId },
    });

    if (!connection) {
      throw new NotFoundException('Connection request not found.');
    }
    if (connection.addresseeId !== actor.id) {
      throw new ForbiddenException('Only the recipient can accept this connection request.');
    }
    if (connection.status !== ConnectionStatus.PENDING) {
      throw new BadRequestException(`Cannot accept a request with status ${connection.status}.`);
    }

    const updated = await this.prisma.userConnection.update({
      where: { id: connectionId },
      data: { status: ConnectionStatus.ACCEPTED },
    });

    this.realtimePush.emitBadgesRefresh(actor.id, 'connection:accepted');

    void this.notificationsService
      .enqueueInApp({
        userId: connection.requesterId,
        type: NotificationType.SYSTEM,
        title: 'Connection request accepted',
        body: `${actor.fullName} accepted your connection request.`,
        data: {
          kind: 'CONNECTION_ACCEPTED',
          connectionId: updated.id,
          userId: actor.id,
          userName: actor.fullName,
        },
      })
      .catch(() => undefined);

    return updated;
  }

  async rejectConnection(connectionId: string, actor: AuthUser) {
    const connection = await this.prisma.userConnection.findUnique({
      where: { id: connectionId },
    });

    if (!connection) {
      throw new NotFoundException('Connection request not found.');
    }
    if (connection.addresseeId !== actor.id) {
      throw new ForbiddenException('Only the recipient can reject this connection request.');
    }
    if (connection.status !== ConnectionStatus.PENDING) {
      throw new BadRequestException(`Cannot reject a request with status ${connection.status}.`);
    }

    const updated = await this.prisma.userConnection.update({
      where: { id: connectionId },
      data: { status: ConnectionStatus.REJECTED },
    });

    this.realtimePush.emitBadgesRefresh(actor.id, 'connection:rejected');
    return updated;
  }

  async removeConnection(connectionId: string, actor: AuthUser) {
    const connection = await this.prisma.userConnection.findUnique({
      where: { id: connectionId },
    });

    if (!connection) {
      throw new NotFoundException('Connection record not found.');
    }
    if (connection.status === ConnectionStatus.BLOCKED) {
      throw new ForbiddenException('Use the unblock endpoint to remove a block.');
    }
    if (connection.status === ConnectionStatus.PENDING && connection.requesterId !== actor.id) {
      throw new ForbiddenException('Only the sender can withdraw a pending request.');
    }
    if (connection.requesterId !== actor.id && connection.addresseeId !== actor.id) {
      throw new ForbiddenException('You are not part of this connection.');
    }
    if (connection.status === ConnectionStatus.REJECTED) {
      throw new NotFoundException('Connection record not found.');
    }

    await this.prisma.userConnection.delete({ where: { id: connectionId } });

    if (connection.status === ConnectionStatus.PENDING) {
      this.realtimePush.emitBadgesRefresh(
        connection.addresseeId,
        'connection:withdrawn',
      );
    }

    return { removed: true, connectionId };
  }

  async listConnections(query: PaginationQueryDto, actor: AuthUser) {
    const { page, limit, search } = query;
    const searchFilter = search
      ? { fullName: { contains: search, mode: 'insensitive' as const } }
      : undefined;

    const where = {
      status: ConnectionStatus.ACCEPTED,
      OR: [
        {
          requesterId: actor.id,
          addressee: { accountStatus: AccountStatus.ACTIVE, ...searchFilter },
        },
        {
          addresseeId: actor.id,
          requester: { accountStatus: AccountStatus.ACTIVE, ...searchFilter },
        },
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.userConnection.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: {
          requester: { select: USER_SUMMARY_SELECT },
          addressee: { select: USER_SUMMARY_SELECT },
        },
      }),
      this.prisma.userConnection.count({ where }),
    ]);

    const connectedIds = new Set(
      rows.map((r) => (r.requesterId === actor.id ? r.addresseeId : r.requesterId)),
    );

    return {
      items: rows.map((r) => {
        const peer = r.requesterId === actor.id ? r.addressee : r.requester;
        return {
          connectionId: r.id,
          connectedAt: r.updatedAt,
          user: this.sanitizeUserCard(peer, actor, connectedIds),
        };
      }),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listIncomingRequests(query: PaginationQueryDto, actor: AuthUser) {
    const { page, limit } = query;
    const where = {
      addresseeId: actor.id,
      status: ConnectionStatus.PENDING,
      requester: { accountStatus: AccountStatus.ACTIVE },
    };

    const [rows, total] = await Promise.all([
      this.prisma.userConnection.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { requester: { select: USER_SUMMARY_SELECT } },
      }),
      this.prisma.userConnection.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        connectionId: r.id,
        requestedAt: r.createdAt,
        user: this.sanitizeUserCard(r.requester, actor, new Set()),
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listSentRequests(query: PaginationQueryDto, actor: AuthUser) {
    const { page, limit } = query;
    const where = {
      requesterId: actor.id,
      status: ConnectionStatus.PENDING,
      addressee: { accountStatus: AccountStatus.ACTIVE },
    };

    const [rows, total] = await Promise.all([
      this.prisma.userConnection.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { addressee: { select: USER_SUMMARY_SELECT } },
      }),
      this.prisma.userConnection.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        connectionId: r.id,
        requestedAt: r.createdAt,
        user: this.sanitizeUserCard(r.addressee, actor, new Set()),
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ==================== BLOCK / UNBLOCK & RELATIONSHIP ====================

  async blockUser(targetUserId: string, actor: AuthUser) {
    if (targetUserId === actor.id) {
      throw new BadRequestException('You cannot block yourself.');
    }

    await this.assertActiveUserExists(targetUserId);

    await this.prisma.$transaction(async (tx) => {
      // Remove follow relationships in both directions
      await tx.userFollow.deleteMany({
        where: {
          OR: [
            { followerId: actor.id, followingId: targetUserId },
            { followerId: targetUserId, followingId: actor.id },
          ],
        },
      });

      // Remove any non-blocked reverse connection row (preserve if the other user also blocked us)
      await tx.userConnection.deleteMany({
        where: {
          requesterId: targetUserId,
          addresseeId: actor.id,
          status: { not: ConnectionStatus.BLOCKED },
        },
      });

      // Record actor -> target as BLOCKED (independent per user for mutual blocks)
      await tx.userConnection.upsert({
        where: {
          requesterId_addresseeId: {
            requesterId: actor.id,
            addresseeId: targetUserId,
          },
        },
        create: {
          requesterId: actor.id,
          addresseeId: targetUserId,
          status: ConnectionStatus.BLOCKED,
        },
        update: {
          status: ConnectionStatus.BLOCKED,
        },
      });
    });

    return { blocked: true, targetUserId };
  }

  async unblockUser(targetUserId: string, actor: AuthUser) {
    const result = await this.prisma.userConnection.deleteMany({
      where: {
        requesterId: actor.id,
        addresseeId: targetUserId,
        status: ConnectionStatus.BLOCKED,
      },
    });

    return { blocked: false, removed: result.count > 0, targetUserId };
  }

  async listBlockedUsers(query: PaginationQueryDto, actor: AuthUser) {
    const { page, limit } = query;
    const where = {
      requesterId: actor.id,
      status: ConnectionStatus.BLOCKED,
    };

    const [rows, total] = await Promise.all([
      this.prisma.userConnection.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: {
          addressee: {
            select: {
              id: true,
              fullName: true,
              profile: { select: { profileImageUrl: true, headline: true } },
            },
          },
        },
      }),
      this.prisma.userConnection.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        blockedAt: r.updatedAt,
        user: {
          id: r.addressee.id,
          fullName: r.addressee.fullName,
          profileImageUrl: r.addressee.profile?.profileImageUrl ?? null,
          headline: r.addressee.profile?.headline ?? null,
        },
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getRelationshipStatus(targetUserId: string, actor: AuthUser) {
    if (targetUserId === actor.id) {
      return { isSelf: true, isFollowing: false, connectionStatus: 'SELF', isBlockedByMe: false };
    }

    const [follow, connectionRows] = await Promise.all([
      this.prisma.userFollow.findUnique({
        where: {
          followerId_followingId: {
            followerId: actor.id,
            followingId: targetUserId,
          },
        },
        select: { id: true },
      }),
      this.prisma.userConnection.findMany({
        where: {
          OR: [
            { requesterId: actor.id, addresseeId: targetUserId },
            { requesterId: targetUserId, addresseeId: actor.id },
          ],
        },
      }),
    ]);

    const blockedByMe = connectionRows.some(
      (r) => r.status === ConnectionStatus.BLOCKED && r.requesterId === actor.id,
    );
    const blockedByOther = connectionRows.some(
      (r) => r.status === ConnectionStatus.BLOCKED && r.requesterId === targetUserId,
    );

    if (blockedByMe || blockedByOther) {
      return {
        isSelf: false,
        isFollowing: false,
        isBlockedByMe: blockedByMe,
        isUnavailable: blockedByOther,
        connectionStatus: 'BLOCKED',
        connectionId: null,
      };
    }

    const acceptedRow = connectionRows.find(
      (r) => r.status === ConnectionStatus.ACCEPTED,
    );
    const pendingRow = connectionRows.find(
      (r) => r.status === ConnectionStatus.PENDING,
    );
    const active = acceptedRow ?? pendingRow ?? null;

    let connectionStatus: string = 'NONE';
    if (active?.status === ConnectionStatus.ACCEPTED) {
      connectionStatus = 'CONNECTED';
    } else if (active?.status === ConnectionStatus.PENDING) {
      connectionStatus =
        active.requesterId === actor.id ? 'PENDING_SENT' : 'PENDING_RECEIVED';
    }

    return {
      isSelf: false,
      isFollowing: Boolean(follow),
      isBlockedByMe: false,
      isUnavailable: false,
      connectionStatus,
      connectionId: active ? active.id : null,
    };
  }

  // ==================== HELPERS ====================

  private async assertActiveUserExists(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, accountStatus: true },
    });

    if (
      !user ||
      user.accountStatus === AccountStatus.SUSPENDED ||
      user.accountStatus === AccountStatus.DELETED
    ) {
      throw new NotFoundException('User not found.');
    }
  }

  private async assertNotBlocked(userA: string, userB: string) {
    const block = await this.prisma.userConnection.findFirst({
      where: {
        status: ConnectionStatus.BLOCKED,
        OR: [
          { requesterId: userA, addresseeId: userB },
          { requesterId: userB, addresseeId: userA },
        ],
      },
      select: { id: true },
    });

    if (block) {
      throw new ForbiddenException('Action not allowed for this user.');
    }
  }

  private async getBlockedUserIds(actorId: string): Promise<string[]> {
    const blocks = await this.prisma.userConnection.findMany({
      where: {
        status: ConnectionStatus.BLOCKED,
        OR: [{ requesterId: actorId }, { addresseeId: actorId }],
      },
      select: { requesterId: true, addresseeId: true },
    });

    return blocks.map((b) => (b.requesterId === actorId ? b.addresseeId : b.requesterId));
  }

  private async getAcceptedConnectionIds(actorId: string): Promise<Set<string>> {
    const rows = await this.prisma.userConnection.findMany({
      where: {
        status: ConnectionStatus.ACCEPTED,
        OR: [{ requesterId: actorId }, { addresseeId: actorId }],
      },
      select: { requesterId: true, addresseeId: true },
    });

    return new Set(rows.map((r) => (r.requesterId === actorId ? r.addresseeId : r.requesterId)));
  }

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }

  private sanitizeUserCard(
    user: {
      id: string;
      fullName: string;
      profile: {
        headline: string | null;
        profileImageUrl: string | null;
        currentLocation: string | null;
        currentCompany: string | null;
        currentDesignation: string | null;
        profileVisibility: ProfileVisibility;
      } | null;
      privacySettings: {
        employmentVisibility: ProfileVisibility;
      } | null;
    },
    actor: AuthUser,
    connectedIds: Set<string>,
  ) {
    const isOwner = user.id === actor.id;
    const isSuperAdmin = this.isSuperAdmin(actor);
    const isConnected = connectedIds.has(user.id);
    const empVisibility =
      user.privacySettings?.employmentVisibility ?? ProfileVisibility.MEMBERS_ONLY;

    const canSeeEmployment =
      isOwner ||
      isSuperAdmin ||
      empVisibility === ProfileVisibility.PUBLIC ||
      empVisibility === ProfileVisibility.MEMBERS_ONLY ||
      (empVisibility === ProfileVisibility.CONNECTIONS_ONLY && isConnected);

    return {
      id: user.id,
      fullName: user.fullName,
      headline: user.profile?.headline ?? null,
      profileImageUrl: user.profile?.profileImageUrl ?? null,
      currentLocation: user.profile?.currentLocation ?? null,
      currentCompany: canSeeEmployment ? (user.profile?.currentCompany ?? null) : null,
      currentDesignation: canSeeEmployment ? (user.profile?.currentDesignation ?? null) : null,
    };
  }
}

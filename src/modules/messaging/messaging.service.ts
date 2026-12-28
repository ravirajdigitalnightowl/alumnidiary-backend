import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  AccountStatus,
  ConnectionStatus,
  MessageType,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import {
  ListConversationsQueryDto,
  ListMessagesQueryDto,
  SendMessageDto,
} from './dto/messaging.dto.js';

export interface SocketAuthUser {
  id: string;
  fullName: string;
  expMs: number | null;
}

export interface PeerProfileSummary {
  id: string;
  fullName: string;
  headline: string | null;
  profileImageUrl: string | null;
  currentCompany: string | null;
  currentDesignation: string | null;
}

export interface ConversationSummary {
  id: string;
  peer: PeerProfileSummary;
  lastMessageText: string | null;
  lastMessageAt: Date | null;
  lastMessageById: string | null;
  unreadCount: number;
  isConnected: boolean;
  canMessage: boolean;
  isBlocked: boolean;
  blockedByMe: boolean;
  blockedByOther: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface MessageView {
  id: string;
  conversationId: string;
  senderId: string;
  type: MessageType;
  content: string;
  attachmentUrl: string | null;
  attachmentName: string | null;
  readAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListMessagesResult {
  items: MessageView[];
  nextCursor: string | null;
  hasMore: boolean;
  canMessage: boolean;
  isBlocked: boolean;
  blockedByMe: boolean;
  blockedByOther: boolean;
}

export interface SendMessageResult {
  message: MessageView;
  recipientId: string;
  senderName: string;
  previewText: string;
}

export interface MarkReadResult {
  conversationId: string;
  updatedCount: number;
  readAt: Date;
  peerUserId: string;
}

export interface DeleteMessageResult {
  deleted: true;
  messageId: string;
  conversationId: string;
  peerUserId: string;
}

export interface UnreadMessagesCount {
  totalUnread: number;
  conversationsWithUnread: number;
}

export interface ConversationAccessResult {
  conversationId: string;
  peerUserId: string;
  isConnected: boolean;
  peerActive: boolean;
  isBlocked: boolean;
  blockedByMe: boolean;
  blockedByOther: boolean;
}

const PEER_SELECT = {
  id: true,
  fullName: true,
  accountStatus: true,
  profile: {
    select: {
      headline: true,
      profileImageUrl: true,
      currentCompany: true,
      currentDesignation: true,
    },
  },
} satisfies Prisma.UserSelect;

type PeerRow = Prisma.UserGetPayload<{ select: typeof PEER_SELECT }>;

@Injectable()
export class MessagingService {
  private readonly jwtAccessSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {
    this.jwtAccessSecret = this.configService.getOrThrow<string>('JWT_ACCESS_SECRET');
  }

  // ==================== SOCKET AUTH ====================

  async verifySocketAccess(rawToken: string | undefined): Promise<SocketAuthUser> {
    if (!rawToken || !rawToken.trim()) {
      throw new UnauthorizedException('Missing access token.');
    }

    let payload: { sub?: string; sid?: string; sessionId?: string; exp?: number };
    try {
      payload = await this.jwtService.verifyAsync(rawToken.trim(), {
        secret: this.jwtAccessSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired access token.');
    }

    const userId = payload.sub;
    if (!userId || typeof userId !== 'string') {
      throw new UnauthorizedException('Malformed token payload.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, fullName: true, accountStatus: true },
    });
    if (!user || user.accountStatus !== AccountStatus.ACTIVE) {
      throw new UnauthorizedException('Account is inactive or suspended.');
    }

    const sessionId = payload.sid ?? payload.sessionId;
    if (sessionId && typeof sessionId === 'string') {
      const session = await this.prisma.userSession.findUnique({
        where: { id: sessionId },
        select: { userId: true, revokedAt: true, expiresAt: true },
      });
      if (
        !session ||
        session.userId !== user.id ||
        session.revokedAt !== null ||
        session.expiresAt <= new Date()
      ) {
        throw new UnauthorizedException('Session has been revoked or expired.');
      }
    }

    return {
      id: user.id,
      fullName: user.fullName,
      expMs: typeof payload.exp === 'number' ? payload.exp * 1000 : null,
    };
  }

  // ==================== CONVERSATIONS ====================

  async getOrCreateConversation(peerUserId: string, actor: AuthUser): Promise<ConversationSummary> {
    if (peerUserId === actor.id) {
      throw new BadRequestException('You cannot start a conversation with yourself.');
    }

    const peer = await this.prisma.user.findUnique({
      where: { id: peerUserId },
      select: PEER_SELECT,
    });
    if (!peer || peer.accountStatus !== AccountStatus.ACTIVE) {
      throw new NotFoundException('User not found.');
    }

    const rel = await this.getRelationshipState(actor.id, peerUserId);
    const [participantOneId, participantTwoId] = this.canonicalPair(actor.id, peerUserId);

    let conversation = await this.prisma.conversation.findUnique({
      where: { participantOneId_participantTwoId: { participantOneId, participantTwoId } },
    });

    if (!conversation) {
      if (rel.isBlocked) {
        throw new ForbiddenException('Messaging is unavailable for this user.');
      }
      try {
        conversation = await this.prisma.conversation.create({
          data: { participantOneId, participantTwoId },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          conversation = await this.prisma.conversation.findUniqueOrThrow({
            where: { participantOneId_participantTwoId: { participantOneId, participantTwoId } },
          });
        } else {
          throw err;
        }
      }
    }

    const unreadCount = rel.isBlocked
      ? 0
      : await this.prisma.message.count({
          where: {
            conversationId: conversation.id,
            senderId: { not: actor.id },
            readAt: null,
            deletedAt: null,
          },
        });

    return {
      id: conversation.id,
      peer: this.mapPeer(peer),
      lastMessageText: conversation.lastMessageText,
      lastMessageAt: conversation.lastMessageAt,
      lastMessageById: conversation.lastMessageById,
      unreadCount,
      isConnected: rel.isAccepted,
      canMessage: !rel.isBlocked && peer.accountStatus === AccountStatus.ACTIVE,
      isBlocked: rel.isBlocked,
      blockedByMe: rel.blockedByMe,
      blockedByOther: rel.blockedByOther,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    };
  }

  async listConversations(
    query: ListConversationsQueryDto,
    actor: AuthUser,
  ): Promise<{
    items: ConversationSummary[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const { page, limit, search } = query;
    const term = search?.trim();

    const where: Prisma.ConversationWhereInput = {
      AND: [
        {
          OR: [
            { participantOneId: actor.id },
            { participantTwoId: actor.id },
          ],
        },
        ...(term
          ? [
              {
                OR: [
                  {
                    participantOneId: { not: actor.id },
                    participantOne: { fullName: { contains: term, mode: 'insensitive' as const } },
                  },
                  {
                    participantTwoId: { not: actor.id },
                    participantTwo: { fullName: { contains: term, mode: 'insensitive' as const } },
                  },
                ],
              },
            ]
          : []),
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [
          { lastMessageAt: { sort: 'desc', nulls: 'last' } },
          { updatedAt: 'desc' },
        ],
        include: {
          participantOne: { select: PEER_SELECT },
          participantTwo: { select: PEER_SELECT },
        },
      }),
      this.prisma.conversation.count({ where }),
    ]);

    if (rows.length === 0) {
      return { items: [], meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
    }

    const convIds = rows.map((r) => r.id);
    const peerIds = rows.map((r) =>
      r.participantOneId === actor.id ? r.participantTwoId : r.participantOneId,
    );

    const [unreadGrouped, peerRelMap] = await Promise.all([
      this.prisma.message.groupBy({
        by: ['conversationId'],
        where: {
          conversationId: { in: convIds },
          senderId: { not: actor.id },
          readAt: null,
          deletedAt: null,
        },
        _count: { _all: true },
      }),
      this.getPeerRelationshipsMap(actor.id, peerIds),
    ]);

    const unreadMap = new Map(unreadGrouped.map((u) => [u.conversationId, u._count._all] as const));

    const items: ConversationSummary[] = rows.map((c) => {
      const peer = c.participantOneId === actor.id ? c.participantTwo : c.participantOne;
      const rel = peerRelMap.get(peer.id) ?? {
        isBlocked: false,
        blockedByMe: false,
        blockedByOther: false,
        isAccepted: false,
      };
      const canMessage = !rel.isBlocked && peer.accountStatus === AccountStatus.ACTIVE;
      return {
        id: c.id,
        peer: this.mapPeer(peer),
        lastMessageText: c.lastMessageText,
        lastMessageAt: c.lastMessageAt,
        lastMessageById: c.lastMessageById,
        unreadCount: rel.isBlocked ? 0 : (unreadMap.get(c.id) ?? 0),
        isConnected: rel.isAccepted,
        canMessage,
        isBlocked: rel.isBlocked,
        blockedByMe: rel.blockedByMe,
        blockedByOther: rel.blockedByOther,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      };
    });

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getConversationById(conversationId: string, actor: AuthUser): Promise<ConversationSummary> {
    const access = await this.assertConversationAccess(conversationId, actor.id, false);

    const [conv, peer, unreadCount] = await Promise.all([
      this.prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } }),
      this.prisma.user.findUniqueOrThrow({
        where: { id: access.peerUserId },
        select: PEER_SELECT,
      }),
      this.prisma.message.count({
        where: {
          conversationId,
          senderId: { not: actor.id },
          readAt: null,
          deletedAt: null,
        },
      }),
    ]);

    return {
      id: conv.id,
      peer: this.mapPeer(peer),
      lastMessageText: conv.lastMessageText,
      lastMessageAt: conv.lastMessageAt,
      lastMessageById: conv.lastMessageById,
      unreadCount: access.isBlocked ? 0 : unreadCount,
      isConnected: access.isConnected,
      canMessage: !access.isBlocked && access.peerActive,
      isBlocked: access.isBlocked,
      blockedByMe: access.blockedByMe,
      blockedByOther: access.blockedByOther,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
    };
  }

  // ==================== MESSAGES ====================

  async listMessages(
    conversationId: string,
    query: ListMessagesQueryDto,
    actor: AuthUser,
  ): Promise<ListMessagesResult> {
    const access = await this.assertConversationAccess(conversationId, actor.id, false);
    const limit = query.limit ?? 30;

    let cursorFilter: Prisma.MessageWhereInput = {};
    if (query.before) {
      const cursorMsg = await this.prisma.message.findFirst({
        where: { id: query.before, conversationId },
        select: { id: true, createdAt: true },
      });
      if (!cursorMsg) {
        throw new BadRequestException('Invalid pagination cursor for this conversation.');
      }
      cursorFilter = {
        OR: [
          { createdAt: { lt: cursorMsg.createdAt } },
          { createdAt: cursorMsg.createdAt, id: { lt: cursorMsg.id } },
        ],
      };
    }

    const rows = await this.prisma.message.findMany({
      where: { conversationId, ...cursorFilter },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    // Reverse to chronological order (oldest -> newest) for chat rendering
    sliced.reverse();

    return {
      items: sliced.map((m) => this.mapMessage(m)),
      nextCursor: hasMore && sliced.length > 0 ? sliced[0].id : null,
      hasMore,
      canMessage: !access.isBlocked && access.peerActive,
      isBlocked: access.isBlocked,
      blockedByMe: access.blockedByMe,
      blockedByOther: access.blockedByOther,
    };
  }

  async sendMessage(
    conversationId: string,
    dto: SendMessageDto,
    sender: { id: string; fullName: string },
  ): Promise<SendMessageResult> {
    const access = await this.assertConversationAccess(conversationId, sender.id, true);

    const type = dto.type ?? MessageType.TEXT;
    const content = (dto.content ?? '').trim();
    const attachmentUrl = dto.attachmentUrl?.trim() || null;
    const attachmentName = dto.attachmentName?.trim() || null;

    if (type === MessageType.TEXT && !content) {
      throw new BadRequestException('Message content cannot be empty.');
    }
    if (type !== MessageType.TEXT) {
      if (!attachmentUrl) {
        throw new BadRequestException(`attachmentUrl is required for ${type} messages.`);
      }
      if (!/^https?:\/\//i.test(attachmentUrl)) {
        throw new BadRequestException('attachmentUrl must use http or https protocol.');
      }
    }

    const previewText =
      type === MessageType.TEXT
        ? content.slice(0, 120)
        : type === MessageType.IMAGE
          ? content
            ? `Photo: ${content.slice(0, 100)}`
            : 'Sent an image'
          : attachmentName
            ? `File: ${attachmentName.slice(0, 100)}`
            : 'Sent a file';

    const created = await this.prisma.$transaction(async (tx) => {
      const msg = await tx.message.create({
        data: {
          conversationId,
          senderId: sender.id,
          type,
          content,
          attachmentUrl,
          attachmentName,
        },
      });

      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          lastMessageText: previewText,
          lastMessageAt: msg.createdAt,
          lastMessageById: sender.id,
        },
      });

      return msg;
    });

    return {
      message: this.mapMessage(created),
      recipientId: access.peerUserId,
      senderName: sender.fullName,
      previewText,
    };
  }

  async markConversationRead(
    conversationId: string,
    userId: string,
  ): Promise<MarkReadResult> {
    const access = await this.assertConversationAccess(conversationId, userId, false);
    const readAt = new Date();

    const updated = await this.prisma.message.updateMany({
      where: {
        conversationId,
        senderId: { not: userId },
        readAt: null,
        deletedAt: null,
      },
      data: { readAt },
    });

    return {
      conversationId,
      updatedCount: updated.count,
      readAt,
      peerUserId: access.peerUserId,
    };
  }

  async deleteMessage(messageId: string, userId: string): Promise<DeleteMessageResult> {
    const existing = await this.prisma.message.findUnique({
      where: { id: messageId },
      include: {
        conversation: { select: { id: true, participantOneId: true, participantTwoId: true } },
      },
    });
    if (!existing) throw new NotFoundException('Message not found.');
    if (existing.senderId !== userId) {
      throw new ForbiddenException('You can only delete your own messages.');
    }

    const peerUserId =
      existing.conversation.participantOneId === userId
        ? existing.conversation.participantTwoId
        : existing.conversation.participantOneId;

    if (existing.deletedAt) {
      return { deleted: true, messageId, conversationId: existing.conversationId, peerUserId };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.message.update({
        where: { id: messageId },
        data: {
          deletedAt: new Date(),
          content: '',
          attachmentUrl: null,
          attachmentName: null,
        },
      });

      const latest = await tx.message.findFirst({
        where: { conversationId: existing.conversationId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, type: true, content: true, attachmentName: true, deletedAt: true },
      });

      let nextPreview: string | null = null;
      if (latest) {
        if (latest.deletedAt) nextPreview = 'Message deleted';
        else if (latest.type === MessageType.TEXT) nextPreview = latest.content.slice(0, 120);
        else if (latest.type === MessageType.IMAGE) nextPreview = latest.content ? `Photo: ${latest.content.slice(0, 100)}` : 'Sent an image';
        else nextPreview = latest.attachmentName ? `File: ${latest.attachmentName.slice(0, 100)}` : 'Sent a file';
      }

      await tx.conversation.update({
        where: { id: existing.conversationId },
        data: { lastMessageText: nextPreview },
      });
    });

    return {
      deleted: true,
      messageId,
      conversationId: existing.conversationId,
      peerUserId,
    };
  }

  async getUnreadCount(userId: string): Promise<UnreadMessagesCount> {
    const blockedPeerIds = await this.getBlockedPeerIds(userId);
    const convs = await this.prisma.conversation.findMany({
      where: {
        AND: [
          { OR: [{ participantOneId: userId }, { participantTwoId: userId }] },
          ...(blockedPeerIds.length > 0
            ? [
                {
                  participantOneId: { notIn: blockedPeerIds },
                  participantTwoId: { notIn: blockedPeerIds },
                },
              ]
            : []),
        ],
      },
      select: { id: true },
    });

    if (convs.length === 0) {
      return { totalUnread: 0, conversationsWithUnread: 0 };
    }

    const grouped = await this.prisma.message.groupBy({
      by: ['conversationId'],
      where: {
        conversationId: { in: convs.map((c) => c.id) },
        senderId: { not: userId },
        readAt: null,
        deletedAt: null,
      },
      _count: { _all: true },
    });

    const totalUnread = grouped.reduce((sum, g) => sum + g._count._all, 0);
    return { totalUnread, conversationsWithUnread: grouped.length };
  }

  // ==================== PRESENCE & ACCESS HELPERS ====================

  async getAcceptedConnectionUserIds(userId: string): Promise<string[]> {
    const [rows, convs] = await Promise.all([
      this.prisma.userConnection.findMany({
        where: {
          OR: [{ requesterId: userId }, { addresseeId: userId }],
          status: { in: [ConnectionStatus.ACCEPTED, ConnectionStatus.BLOCKED] },
        },
        select: { requesterId: true, addresseeId: true, status: true },
      }),
      this.prisma.conversation.findMany({
        where: {
          OR: [{ participantOneId: userId }, { participantTwoId: userId }],
        },
        select: { participantOneId: true, participantTwoId: true },
      }),
    ]);

    const blocked = new Set<string>();
    const peers = new Set<string>();
    for (const r of rows) {
      const peerId = r.requesterId === userId ? r.addresseeId : r.requesterId;
      if (r.status === ConnectionStatus.BLOCKED) blocked.add(peerId);
      else if (r.status === ConnectionStatus.ACCEPTED) peers.add(peerId);
    }
    for (const c of convs) {
      const peerId =
        c.participantOneId === userId ? c.participantTwoId : c.participantOneId;
      peers.add(peerId);
    }

    return [...peers].filter((id) => !blocked.has(id));
  }

  async filterAllowedOnlinePeers(requesterId: string, candidateIds: string[]): Promise<string[]> {
    const unique = [...new Set(candidateIds)].slice(0, 50);
    if (unique.length === 0) return [];
    const blocked = new Set(await this.getBlockedPeerIds(requesterId));
    return unique.filter((id) => !blocked.has(id));
  }

  async assertConversationAccess(
    conversationId: string,
    userId: string,
    requireAcceptedConnection: boolean,
  ): Promise<ConversationAccessResult> {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true, participantOneId: true, participantTwoId: true },
    });
    if (!conv) throw new NotFoundException('Conversation not found.');

    const isParticipant =
      conv.participantOneId === userId || conv.participantTwoId === userId;
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant in this conversation.');
    }

    const peerUserId =
      conv.participantOneId === userId ? conv.participantTwoId : conv.participantOneId;

    const [peer, rel] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: peerUserId },
        select: { accountStatus: true },
      }),
      this.getRelationshipState(userId, peerUserId),
    ]);

    const peerActive = peer?.accountStatus === AccountStatus.ACTIVE;

    // Reading old messages is allowed even when blocked; sending & typing are strictly forbidden
    if (requireAcceptedConnection) {
      if (rel.isBlocked) {
        throw new ForbiddenException(
          'This conversation is read-only because messaging is blocked.',
        );
      }
      if (!peerActive) {
        throw new ForbiddenException('Recipient account is not active.');
      }
    }

    return {
      conversationId: conv.id,
      peerUserId,
      isConnected: rel.isAccepted,
      peerActive,
      isBlocked: rel.isBlocked,
      blockedByMe: rel.blockedByMe,
      blockedByOther: rel.blockedByOther,
    };
  }

  private canonicalPair(a: string, b: string): [string, string] {
    return a < b ? [a, b] : [b, a];
  }

  private async getRelationshipState(
    viewerId: string,
    peerId: string,
  ): Promise<{
    isBlocked: boolean;
    blockedByMe: boolean;
    blockedByOther: boolean;
    isAccepted: boolean;
  }> {
    const rows = await this.prisma.userConnection.findMany({
      where: {
        OR: [
          { requesterId: viewerId, addresseeId: peerId },
          { requesterId: peerId, addresseeId: viewerId },
        ],
      },
      select: { requesterId: true, status: true },
    });

    const blockedByMe = rows.some(
      (r) => r.status === ConnectionStatus.BLOCKED && r.requesterId === viewerId,
    );
    const blockedByOther = rows.some(
      (r) => r.status === ConnectionStatus.BLOCKED && r.requesterId === peerId,
    );
    const isBlocked = blockedByMe || blockedByOther;
    const isAccepted =
      !isBlocked && rows.some((r) => r.status === ConnectionStatus.ACCEPTED);
    return { isBlocked, blockedByMe, blockedByOther, isAccepted };
  }

  private async getBlockedPeerIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.userConnection.findMany({
      where: {
        status: ConnectionStatus.BLOCKED,
        OR: [{ requesterId: userId }, { addresseeId: userId }],
      },
      select: { requesterId: true, addresseeId: true },
    });
    return [
      ...new Set(rows.map((r) => (r.requesterId === userId ? r.addresseeId : r.requesterId))),
    ];
  }

  private async getPeerRelationshipsMap(
    viewerId: string,
    peerIds: string[],
  ): Promise<
    Map<
      string,
      {
        isBlocked: boolean;
        blockedByMe: boolean;
        blockedByOther: boolean;
        isAccepted: boolean;
      }
    >
  > {
    const map = new Map<
      string,
      {
        isBlocked: boolean;
        blockedByMe: boolean;
        blockedByOther: boolean;
        isAccepted: boolean;
      }
    >();
    if (peerIds.length === 0) return map;

    const rows = await this.prisma.userConnection.findMany({
      where: {
        OR: [
          { requesterId: viewerId, addresseeId: { in: peerIds } },
          { requesterId: { in: peerIds }, addresseeId: viewerId },
        ],
        status: { in: [ConnectionStatus.ACCEPTED, ConnectionStatus.BLOCKED] },
      },
      select: { requesterId: true, addresseeId: true, status: true },
    });

    for (const r of rows) {
      const peerId = r.requesterId === viewerId ? r.addresseeId : r.requesterId;
      const cur = map.get(peerId) ?? {
        isBlocked: false,
        blockedByMe: false,
        blockedByOther: false,
        isAccepted: false,
      };
      if (r.status === ConnectionStatus.BLOCKED) {
        if (r.requesterId === viewerId) cur.blockedByMe = true;
        else cur.blockedByOther = true;
        cur.isBlocked = true;
        cur.isAccepted = false;
      } else if (r.status === ConnectionStatus.ACCEPTED && !cur.isBlocked) {
        cur.isAccepted = true;
      }
      map.set(peerId, cur);
    }

    return map;
  }

  private mapPeer(peer: PeerRow): PeerProfileSummary {
    return {
      id: peer.id,
      fullName: peer.fullName,
      headline: peer.profile?.headline ?? null,
      profileImageUrl: peer.profile?.profileImageUrl ?? null,
      currentCompany: peer.profile?.currentCompany ?? null,
      currentDesignation: peer.profile?.currentDesignation ?? null,
    };
  }

  private mapMessage(m: {
    id: string;
    conversationId: string;
    senderId: string;
    type: MessageType;
    content: string;
    attachmentUrl: string | null;
    attachmentName: string | null;
    readAt: Date | null;
    deletedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }): MessageView {
    return {
      id: m.id,
      conversationId: m.conversationId,
      senderId: m.senderId,
      type: m.type,
      content: m.deletedAt ? '' : m.content,
      attachmentUrl: m.deletedAt ? null : m.attachmentUrl,
      attachmentName: m.deletedAt ? null : m.attachmentName,
      readAt: m.readAt,
      deletedAt: m.deletedAt,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    };
  }
}

import { Logger } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { MessageType, NotificationType } from '../../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimePushService } from '../notifications/realtime-push.service.js';
import {
  MessagingService,
  type MessageView,
  type SocketAuthUser,
} from './messaging.service.js';
import type {
  WsAckResponse,
  WsJoinConversationPayload,
  WsMarkReadPayload,
  WsSendMessagePayload,
  WsTypingPayload,
} from './dto/messaging.dto.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TIMEOUT_MS = 2_147_483_647;

function resolveAllowedOrigins(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
) {
  const configured = (process.env.FRONTEND_URLS || 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!origin || configured.includes(origin)) {
    callback(null, true);
  } else {
    callback(new Error('Origin not allowed by CORS'));
  }
}

@SkipThrottle()
@WebSocketGateway({
  namespace: '/messaging',
  cors: {
    origin: resolveAllowedOrigins,
    credentials: true,
  },
})
export class MessagingGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(MessagingGateway.name);

  // Single-instance in-memory presence tracker (swap with @socket.io/redis-adapter when scaling horizontally)
  private readonly onlineSockets = new Map<string, Set<string>>();
  private readonly expiryTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly messagingService: MessagingService,
    private readonly notificationsService: NotificationsService,
    private readonly realtimePush: RealtimePushService,
  ) {}

  // ==================== LIFECYCLE & HANDSHAKE AUTH ====================

  afterInit(server: Server) {
    // Register connection-level auth middleware synchronously so unauthenticated sockets cannot send messages
    server.use((socket: Socket, next: (err?: Error) => void) => {
      const token = this.extractToken(socket);
      void this.messagingService
        .verifySocketAccess(token)
        .then((user) => {
          (socket.data as { user?: SocketAuthUser }).user = user;
          next();
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : 'UNAUTHORIZED';
          next(new Error(msg));
        });
    });
    this.realtimePush.attachServer(server);
    this.logger.log('Messaging Socket.IO gateway initialized on namespace /messaging');
  }

  async handleConnection(socket: Socket) {
    const user = this.getSocketUser(socket);
    if (!user) {
      socket.disconnect(true);
      return;
    }

    await socket.join(`user:${user.id}`);

    const existing = this.onlineSockets.get(user.id) ?? new Set<string>();
    const wasOffline = existing.size === 0;
    existing.add(socket.id);
    this.onlineSockets.set(user.id, existing);

    // Auto-disconnect socket when access token expires
    if (user.expMs) {
      const delay = Math.min(Math.max(user.expMs - Date.now(), 1_000), MAX_TIMEOUT_MS);
      const timer = setTimeout(() => {
        socket.emit('auth:expired', {
          message: 'Access token expired. Reconnect with a fresh token.',
        });
        socket.disconnect(true);
      }, delay);
      timer.unref?.();
      this.expiryTimers.set(socket.id, timer);
    }

    if (wasOffline) {
      void this.broadcastPresenceToConnections(user.id, true);
    }
  }

  handleDisconnect(socket: Socket) {
    const timer = this.expiryTimers.get(socket.id);
    if (timer) {
      clearTimeout(timer);
      this.expiryTimers.delete(socket.id);
    }

    const user = this.getSocketUser(socket);
    if (!user) return;

    const sockets = this.onlineSockets.get(user.id);
    if (!sockets) return;

    sockets.delete(socket.id);
    if (sockets.size === 0) {
      this.onlineSockets.delete(user.id);
      void this.broadcastPresenceToConnections(user.id, false);
    }
  }

  // ==================== SOCKET EVENTS ====================

  @SubscribeMessage('conversation:join')
  async handleJoinConversation(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: WsJoinConversationPayload,
  ): Promise<WsAckResponse<{ conversationId: string }>> {
    try {
      const user = this.requireSocketUser(socket);
      const conversationId = this.requireUuid(payload?.conversationId, 'conversationId');
      await this.messagingService.assertConversationAccess(conversationId, user.id, false);
      await socket.join(`conv:${conversationId}`);
      return { ok: true, data: { conversationId } };
    } catch (err) {
      return this.toAckError(err);
    }
  }

  @SubscribeMessage('conversation:leave')
  async handleLeaveConversation(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: WsJoinConversationPayload,
  ): Promise<WsAckResponse<{ conversationId: string }>> {
    try {
      this.requireSocketUser(socket);
      const conversationId = this.requireUuid(payload?.conversationId, 'conversationId');
      await socket.leave(`conv:${conversationId}`);
      return { ok: true, data: { conversationId } };
    } catch (err) {
      return this.toAckError(err);
    }
  }

  @SubscribeMessage('message:send')
  async handleSendMessage(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: WsSendMessagePayload,
  ): Promise<WsAckResponse<MessageView>> {
    try {
      const user = this.requireSocketUser(socket);
      const conversationId = this.requireUuid(payload?.conversationId, 'conversationId');

      const allowedTypes = new Set<string>([MessageType.TEXT, MessageType.IMAGE, MessageType.FILE]);
      const msgType =
        payload?.type && allowedTypes.has(payload.type) ? payload.type : MessageType.TEXT;

      if (payload?.content !== undefined && typeof payload.content !== 'string') {
        return { ok: false, error: 'content must be a string.' };
      }
      if ((payload?.content?.length ?? 0) > 4000) {
        return { ok: false, error: 'content exceeds maximum length (4000 chars).' };
      }

      // Persist FIRST before broadcasting to prevent lost messages on restart
      const result = await this.messagingService.sendMessage(
        conversationId,
        {
          type: msgType,
          content: payload?.content,
          attachmentUrl:
            typeof payload?.attachmentUrl === 'string' ? payload.attachmentUrl : undefined,
          attachmentName:
            typeof payload?.attachmentName === 'string' ? payload.attachmentName : undefined,
        },
        user,
      );

      // Sender's calling socket receives ack; all other tabs of sender + all recipient sockets receive message:new
      socket
        .to(`conv:${conversationId}`)
        .to(`user:${result.recipientId}`)
        .to(`user:${user.id}`)
        .emit('message:new', result.message);

      this.realtimePush.emitBadgesRefresh(result.recipientId, 'message:new');

      if (!this.isUserOnline(result.recipientId)) {
        void this.notificationsService
          .enqueueInApp({
            userId: result.recipientId,
            type: NotificationType.NEW_MESSAGE,
            title: `New message from ${result.senderName}`,
            body: result.previewText,
            data: {
              conversationId,
              messageId: result.message.id,
              senderId: user.id,
            },
          })
          .catch(() => undefined);
      }

      return { ok: true, data: result.message };
    } catch (err) {
      return this.toAckError(err);
    }
  }

  @SubscribeMessage('message:read')
  async handleMarkRead(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: WsMarkReadPayload,
  ): Promise<WsAckResponse<{ conversationId: string; updatedCount: number; readAt: string }>> {
    try {
      const user = this.requireSocketUser(socket);
      const conversationId = this.requireUuid(payload?.conversationId, 'conversationId');
      const res = await this.messagingService.markConversationRead(conversationId, user.id);

      if (res.updatedCount > 0) {
        this.emitMessagesRead(
          conversationId,
          res.peerUserId,
          user.id,
          res.readAt,
          res.updatedCount,
        );
      }

      return {
        ok: true,
        data: {
          conversationId,
          updatedCount: res.updatedCount,
          readAt: res.readAt.toISOString(),
        },
      };
    } catch (err) {
      return this.toAckError(err);
    }
  }

  @SubscribeMessage('typing:start')
  async handleTypingStart(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: WsTypingPayload,
  ): Promise<WsAckResponse> {
    return this.relayTyping(socket, payload, true);
  }

  @SubscribeMessage('typing:stop')
  async handleTypingStop(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: WsTypingPayload,
  ): Promise<WsAckResponse> {
    return this.relayTyping(socket, payload, false);
  }

  // ==================== SHARED EMITTERS (FOR REST CONTROLLER SYNC) ====================

  isUserOnline(userId: string): boolean {
    const set = this.onlineSockets.get(userId);
    return Boolean(set && set.size > 0);
  }

  emitNewMessage(
    conversationId: string,
    recipientId: string,
    senderId: string,
    message: MessageView,
    senderName: string,
    previewText: string,
  ) {
    this.server
      ?.to(`conv:${conversationId}`)
      .to(`user:${recipientId}`)
      .to(`user:${senderId}`)
      .emit('message:new', message);

    this.realtimePush.emitBadgesRefresh(recipientId, 'message:new');

    if (!this.isUserOnline(recipientId)) {
      void this.notificationsService
        .enqueueInApp({
          userId: recipientId,
          type: NotificationType.NEW_MESSAGE,
          title: `New message from ${senderName}`,
          body: previewText,
          data: { conversationId, messageId: message.id, senderId },
        })
        .catch(() => undefined);
    }
  }

  emitMessagesRead(
    conversationId: string,
    peerUserId: string,
    readerId: string,
    readAt: Date,
    updatedCount: number,
  ) {
    this.server
      ?.to(`conv:${conversationId}`)
      .to(`user:${peerUserId}`)
      .emit('message:read', {
        conversationId,
        readerId,
        readAt: readAt.toISOString(),
        updatedCount,
      });

    this.realtimePush.emitBadgesRefresh(readerId, 'message:read');
  }

  emitMessageDeleted(
    conversationId: string,
    peerUserId: string,
    senderId: string,
    messageId: string,
  ) {
    this.server
      ?.to(`conv:${conversationId}`)
      .to(`user:${peerUserId}`)
      .to(`user:${senderId}`)
      .emit('message:deleted', { conversationId, messageId });

    this.realtimePush.emitBadgesRefresh(peerUserId, 'message:deleted');
  }

  // ==================== HELPERS ====================

  private async relayTyping(
    socket: Socket,
    payload: WsTypingPayload,
    isTyping: boolean,
  ): Promise<WsAckResponse> {
    try {
      const user = this.requireSocketUser(socket);
      const conversationId = this.requireUuid(payload?.conversationId, 'conversationId');
      const access = await this.messagingService.assertConversationAccess(
        conversationId,
        user.id,
        true,
      );

      this.server?.to(`user:${access.peerUserId}`).emit('typing:update', {
        conversationId,
        userId: user.id,
        isTyping,
      });
      return { ok: true };
    } catch (err) {
      return this.toAckError(err);
    }
  }

  private async broadcastPresenceToConnections(userId: string, online: boolean) {
    try {
      const peerIds = await this.messagingService.getAcceptedConnectionUserIds(userId);
      if (peerIds.length === 0) return;

      const rooms = peerIds.map((id) => `user:${id}`);
      this.server?.to(rooms).emit('presence:update', {
        userId,
        online,
        lastSeenAt: online ? null : new Date().toISOString(),
      });
    } catch (err) {
      this.logger.warn(
        `Failed presence broadcast for ${userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private extractToken(socket: Socket): string | undefined {
    const authToken = (socket.handshake.auth as Record<string, unknown> | undefined)?.token;
    if (typeof authToken === 'string' && authToken.trim()) {
      return authToken.replace(/^Bearer\s+/i, '').trim();
    }
    const header = socket.handshake.headers?.authorization;
    if (typeof header === 'string' && /^Bearer\s+/i.test(header)) {
      return header.replace(/^Bearer\s+/i, '').trim();
    }
    return undefined;
  }

  private getSocketUser(socket: Socket): SocketAuthUser | undefined {
    return (socket.data as { user?: SocketAuthUser }).user;
  }

  private requireSocketUser(socket: Socket): SocketAuthUser {
    const user = this.getSocketUser(socket);
    if (!user) throw new Error('UNAUTHORIZED');
    return user;
  }

  private requireUuid(val: unknown, fieldName: string): string {
    if (typeof val !== 'string' || !UUID_REGEX.test(val)) {
      throw new Error(`Invalid ${fieldName} UUID.`);
    }
    return val;
  }

  private toAckError<T = never>(err: unknown): WsAckResponse<T> {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Request failed.',
    };
  }
}

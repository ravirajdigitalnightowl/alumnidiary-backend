import { Injectable, Logger } from '@nestjs/common';
import type { Server } from 'socket.io';
import type { NotificationType } from '../../generated/prisma/client.js';

export interface RealtimeNotificationPayload {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data: unknown;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
}

@Injectable()
export class RealtimePushService {
  private readonly logger = new Logger(RealtimePushService.name);
  private server: Server | null = null;

  attachServer(server: Server) {
    this.server = server;
    this.logger.log('Attached Socket.IO /messaging server to RealtimePushService');
  }

  emitToUser(userId: string, event: string, payload: unknown) {
    if (!this.server || !userId) return;
    this.server.to(`user:${userId}`).emit(event, payload);
  }

  emitToUsers(userIds: string[], event: string, payload: unknown) {
    if (!this.server || userIds.length === 0) return;
    const rooms = [...new Set(userIds)].map((id) => `user:${id}`);
    this.server.to(rooms).emit(event, payload);
  }

  emitNotification(userId: string, notification: RealtimeNotificationPayload) {
    this.emitToUser(userId, 'notification:new', notification);
    this.emitBadgesRefresh(userId, 'notification:new');
  }

  emitBadgesRefresh(userId: string, reason = 'update') {
    this.emitToUser(userId, 'badges:refresh', {
      reason,
      at: new Date().toISOString(),
    });
  }
}

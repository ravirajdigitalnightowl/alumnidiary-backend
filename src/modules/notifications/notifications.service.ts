import { getQueueToken } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import {
  type CreateInAppJobData,
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
  type SendEmailJobData,
  type SendSmsJobData,
} from './notifications.constants.js';
import { NotificationsDeliveryService } from './notifications.delivery.js';
import { ListNotificationsQueryDto } from './dto/notification.dto.js';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: NotificationsDeliveryService,
    @Optional()
    @Inject(getQueueToken(NOTIFICATIONS_QUEUE))
    private readonly queue?: Queue,
  ) {}

  // ==================== QUEUE / INLINE PRODUCERS ====================

  async enqueueEmail(data: SendEmailJobData, deduplicationId?: string) {
    if (this.queue) {
      return this.queue.add(NOTIFICATION_JOBS.SEND_EMAIL, data, {
        ...(deduplicationId ? { deduplication: { id: deduplicationId, ttl: 60_000 } } : {}),
      });
    }

    setImmediate(() => {
      void this.delivery.deliverEmail(data).catch((err: unknown) => {
        this.logger.error(
          `Inline email failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    });
    return { queued: true, mode: 'inline' };
  }

  async enqueueSms(data: SendSmsJobData, deduplicationId?: string) {
    if (this.queue) {
      return this.queue.add(NOTIFICATION_JOBS.SEND_SMS, data, {
        ...(deduplicationId ? { deduplication: { id: deduplicationId, ttl: 60_000 } } : {}),
      });
    }

    setImmediate(() => {
      void this.delivery.deliverSms(data).catch((err: unknown) => {
        this.logger.error(
          `Inline SMS failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    });
    return { queued: true, mode: 'inline' };
  }

  async enqueueInApp(data: CreateInAppJobData, deduplicationId?: string) {
    if (this.queue) {
      return this.queue.add(NOTIFICATION_JOBS.CREATE_IN_APP, data, {
        ...(deduplicationId ? { deduplication: { id: deduplicationId, ttl: 60_000 } } : {}),
      });
    }

    setImmediate(() => {
      void this.delivery.deliverInApp(data).catch((err: unknown) => {
        this.logger.error(
          `Inline in-app notification failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    });
    return { queued: true, mode: 'inline' };
  }

  async getQueueHealth(): Promise<'inline' | 'connected' | 'unavailable'> {
    if (!this.queue) return 'inline';
    try {
      await this.queue.getJobCounts('waiting');
      return 'connected';
    } catch {
      return 'unavailable';
    }
  }

  // ==================== IN-APP READ / MANAGE ====================

  async listMine(query: ListNotificationsQueryDto, actor: AuthUser) {
    const { page, limit, unreadOnly } = query;
    const where = {
      userId: actor.id,
      ...(unreadOnly ? { isRead: false } : {}),
    };

    const [items, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId: actor.id, isRead: false } }),
    ]);

    return {
      items,
      unreadCount,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getUnreadCount(actor: AuthUser) {
    const unreadCount = await this.prisma.notification.count({
      where: { userId: actor.id, isRead: false },
    });
    return { unreadCount };
  }

  async markRead(notificationId: string, actor: AuthUser) {
    const existing = await this.prisma.notification.findFirst({
      where: { id: notificationId, userId: actor.id },
      select: { id: true, isRead: true },
    });

    if (!existing) {
      throw new NotFoundException('Notification not found.');
    }

    if (existing.isRead) {
      return this.prisma.notification.findUnique({ where: { id: notificationId } });
    }

    return this.prisma.notification.update({
      where: { id: notificationId },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async markAllRead(actor: AuthUser) {
    const result = await this.prisma.notification.updateMany({
      where: { userId: actor.id, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });

    return { updatedCount: result.count };
  }

  async deleteNotification(notificationId: string, actor: AuthUser) {
    const existing = await this.prisma.notification.findFirst({
      where: { id: notificationId, userId: actor.id },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Notification not found.');
    }

    await this.prisma.notification.delete({ where: { id: notificationId } });
    return { deleted: true, id: notificationId };
  }
}

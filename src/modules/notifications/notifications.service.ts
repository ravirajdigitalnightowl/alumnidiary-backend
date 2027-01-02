import { getQueueToken } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { Queue } from 'bullmq';
import {
  AccountStatus,
  ArticleStatus,
  ConnectionStatus,
  JobApplicationStatus,
  JobStatus,
  ModerationStatus,
  Prisma,
  RoleType,
  VerificationStatus,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { HierarchyScopeService } from '../../common/hierarchy/hierarchy-scope.service.js';
import {
  type CreateInAppJobData,
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
  type SendEmailJobData,
  type SendSmsJobData,
} from './notifications.constants.js';
import { NotificationsDeliveryService } from './notifications.delivery.js';
import { RealtimePushService } from './realtime-push.service.js';
import { ListNotificationsQueryDto } from './dto/notification.dto.js';

export interface SectionBadgesResponse {
  unreadNotifications: number;
  unreadMessages: number;
  unreadConversations: number;
  pendingConnections: number;
  recruiter: {
    newApplications: number;
  };
  admin: {
    pendingAccounts: number;
    pendingEducation: number;
    pendingColleges: number;
    pendingOrganizations: number;
    pendingCompanies: number;
    pendingJobs: number;
    pendingArticles: number;
    flaggedPosts: number;
    total: number;
  };
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: NotificationsDeliveryService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly realtimePush: RealtimePushService,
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

  async getBadges(actor: AuthUser): Promise<SectionBadgesResponse> {
    const [
      unreadNotifications,
      pendingConnections,
      msgStats,
      recruiterNewApps,
      adminCounts,
    ] = await Promise.all([
      this.prisma.notification.count({
        where: { userId: actor.id, isRead: false },
      }),
      this.prisma.userConnection.count({
        where: {
          addresseeId: actor.id,
          status: ConnectionStatus.PENDING,
          requester: { accountStatus: AccountStatus.ACTIVE },
        },
      }),
      this.getUnreadMessagesStats(actor.id),
      this.getRecruiterNewApplicationsCount(actor),
      this.getAdminPendingCounts(actor),
    ]);

    return {
      unreadNotifications,
      unreadMessages: msgStats.totalUnread,
      unreadConversations: msgStats.conversationsWithUnread,
      pendingConnections,
      recruiter: {
        newApplications: recruiterNewApps,
      },
      admin: adminCounts,
    };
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

    const updated = await this.prisma.notification.update({
      where: { id: notificationId },
      data: { isRead: true, readAt: new Date() },
    });

    this.realtimePush.emitBadgesRefresh(actor.id, 'notification:read');
    return updated;
  }

  async markAllRead(actor: AuthUser) {
    const result = await this.prisma.notification.updateMany({
      where: { userId: actor.id, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });

    if (result.count > 0) {
      this.realtimePush.emitBadgesRefresh(actor.id, 'notification:read-all');
    }

    return { updatedCount: result.count };
  }

  async deleteNotification(notificationId: string, actor: AuthUser) {
    const existing = await this.prisma.notification.findFirst({
      where: { id: notificationId, userId: actor.id },
      select: { id: true, isRead: true },
    });

    if (!existing) {
      throw new NotFoundException('Notification not found.');
    }

    await this.prisma.notification.delete({ where: { id: notificationId } });

    if (!existing.isRead) {
      this.realtimePush.emitBadgesRefresh(actor.id, 'notification:deleted');
    }

    return { deleted: true, id: notificationId };
  }

  // ==================== BADGE COMPUTATION HELPERS ====================

  private async getUnreadMessagesStats(userId: string) {
    const blockedRows = await this.prisma.userConnection.findMany({
      where: {
        status: ConnectionStatus.BLOCKED,
        OR: [{ requesterId: userId }, { addresseeId: userId }],
      },
      select: { requesterId: true, addresseeId: true },
    });

    const blockedPeerIds = [
      ...new Set(
        blockedRows.map((r) =>
          r.requesterId === userId ? r.addresseeId : r.requesterId,
        ),
      ),
    ];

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

  private async getRecruiterNewApplicationsCount(actor: AuthUser): Promise<number> {
    const hasRecruiterRole = actor.roles.some((r) => r.role === RoleType.RECRUITER);
    const memberships = await this.prisma.companyRecruiter.findMany({
      where: { userId: actor.id, isActive: true },
      select: { companyId: true },
    });

    const companyIds = memberships.map((m) => m.companyId);
    if (!hasRecruiterRole && companyIds.length === 0) {
      return 0;
    }

    const jobOwnershipOr: Prisma.JobWhereInput[] = [{ postedByUserId: actor.id }];
    if (companyIds.length > 0) {
      jobOwnershipOr.push({ companyId: { in: companyIds } });
    }

    return this.prisma.jobApplication.count({
      where: {
        status: JobApplicationStatus.SUBMITTED,
        job: { OR: jobOwnershipOr },
      },
    });
  }

  private async getAdminPendingCounts(
    actor: AuthUser,
  ): Promise<SectionBadgesResponse['admin']> {
    const zero: SectionBadgesResponse['admin'] = {
      pendingAccounts: 0,
      pendingEducation: 0,
      pendingColleges: 0,
      pendingOrganizations: 0,
      pendingCompanies: 0,
      pendingJobs: 0,
      pendingArticles: 0,
      flaggedPosts: 0,
      total: 0,
    };

    const hasAdminRole = actor.roles.some(
      (r) =>
        r.role === RoleType.SUPER_ADMIN ||
        r.role === RoleType.ORG_ADMIN ||
        r.role === RoleType.COLLEGE_ADMIN ||
        r.role === RoleType.MODERATOR,
    );
    if (!hasAdminRole) return zero;

    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);

    const verifiableColleges = ctx.isSuperAdmin
      ? null
      : await this.hierarchyScope.getEducationVerifiableCollegeIds(ctx);

    const jobScopeOr: Prisma.JobWhereInput[] = [];
    const articleScopeOr: Prisma.ArticleWhereInput[] = [];
    const postScopeOr: Prisma.PostWhereInput[] = [];

    if (!ctx.isSuperAdmin) {
      if (ctx.adminOrgIds.size > 0) {
        const orgIds = [...ctx.adminOrgIds];
        jobScopeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: { in: orgIds },
        });
        articleScopeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: { in: orgIds },
        });
        postScopeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: { in: orgIds },
        });
      }
      if (ctx.staffCollegeIds.size > 0) {
        const collegeIds = [...ctx.staffCollegeIds];
        jobScopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: {
            some: {},
            every: { collegeId: { in: collegeIds } },
          },
        });
        articleScopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: {
            some: {},
            every: { collegeId: { in: collegeIds } },
          },
        });
        postScopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: { some: { collegeId: { in: collegeIds } } },
        });
      }
      if (isTopAdmin) {
        articleScopeOr.push({ visibilityScope: VisibilityScope.GLOBAL });
      }
    }

    const [
      pendingAccounts,
      pendingEducation,
      pendingColleges,
      pendingOrganizations,
      pendingCompanies,
      pendingJobs,
      pendingArticles,
      flaggedPosts,
    ] = await Promise.all([
      ctx.isSuperAdmin || isTopAdmin
        ? this.prisma.accountVerification.count({
            where: { status: VerificationStatus.PENDING },
          })
        : Promise.resolve(0),
      ctx.isSuperAdmin
        ? this.prisma.educationRecord.count({
            where: { verificationStatus: VerificationStatus.PENDING },
          })
        : verifiableColleges && verifiableColleges.size > 0
          ? this.prisma.educationRecord.count({
              where: {
                verificationStatus: VerificationStatus.PENDING,
                collegeId: { in: [...verifiableColleges] },
              },
            })
          : Promise.resolve(0),
      ctx.isSuperAdmin
        ? this.prisma.college.count({
            where: { verificationStatus: VerificationStatus.PENDING },
          })
        : ctx.adminOrgIds.size > 0
          ? this.prisma.college.count({
              where: {
                verificationStatus: VerificationStatus.PENDING,
                organizationId: { in: [...ctx.adminOrgIds] },
              },
            })
          : Promise.resolve(0),
      ctx.isSuperAdmin
        ? this.prisma.organization.count({
            where: { verificationStatus: VerificationStatus.PENDING },
          })
        : Promise.resolve(0),
      ctx.isSuperAdmin || isTopAdmin
        ? this.prisma.company.count({
            where: { verificationStatus: VerificationStatus.PENDING },
          })
        : Promise.resolve(0),
      ctx.isSuperAdmin
        ? this.prisma.job.count({ where: { status: JobStatus.PENDING_REVIEW } })
        : jobScopeOr.length > 0
          ? this.prisma.job.count({
              where: { status: JobStatus.PENDING_REVIEW, OR: jobScopeOr },
            })
          : Promise.resolve(0),
      ctx.isSuperAdmin
        ? this.prisma.article.count({
            where: { status: ArticleStatus.PENDING_REVIEW },
          })
        : articleScopeOr.length > 0
          ? this.prisma.article.count({
              where: { status: ArticleStatus.PENDING_REVIEW, OR: articleScopeOr },
            })
          : Promise.resolve(0),
      ctx.isSuperAdmin
        ? this.prisma.post.count({
            where: {
              moderationStatus: {
                in: [ModerationStatus.FLAGGED, ModerationStatus.PENDING],
              },
            },
          })
        : postScopeOr.length > 0
          ? this.prisma.post.count({
              where: {
                moderationStatus: {
                  in: [ModerationStatus.FLAGGED, ModerationStatus.PENDING],
                },
                OR: postScopeOr,
              },
            })
          : Promise.resolve(0),
    ]);

    const total =
      pendingAccounts +
      pendingEducation +
      pendingColleges +
      pendingOrganizations +
      pendingCompanies +
      pendingJobs +
      pendingArticles +
      flaggedPosts;

    return {
      pendingAccounts,
      pendingEducation,
      pendingColleges,
      pendingOrganizations,
      pendingCompanies,
      pendingJobs,
      pendingArticles,
      flaggedPosts,
      total,
    };
  }
}

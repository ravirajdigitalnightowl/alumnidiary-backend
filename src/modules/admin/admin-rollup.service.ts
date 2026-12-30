import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AdCampaignStatus,
  ArticleStatus,
  JobApplicationStatus,
  JobStatus,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  RoleType,
  ScopeType,
  SubscriptionStatus,
  TicketStatus,
  VerificationStatus,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { HierarchyScopeService } from '../../common/hierarchy/hierarchy-scope.service.js';

export interface ArticleMetrics {
  total: number;
  draft: number;
  pendingReview: number;
  published: number;
  rejected: number;
  archived: number;
  featured: number;
  totalViews: number;
}

export interface JobAndCompanyMetrics {
  totalCompanies: number;
  pendingCompanies: number;
  approvedCompanies: number;
  totalJobs: number;
  openJobs: number;
  pendingReviewJobs: number;
  totalApplications: number;
  applicationsByStatus: Record<JobApplicationStatus, number>;
}

export interface PlatformMonetizationMetrics {
  paymentDriver: string;
  activePaidSubscriptions: number;
  activeFreeSubscriptions: number;
  pendingAds: number;
  activeAds: number;
  ticketsIssued: number;
  ticketsCheckedIn: number;
  totalCollectedMinor: number;
  totalRefundedMinor: number;
  netRevenueMinor: number;
  paidOrderCount: number;
  revenueByPurpose: {
    purpose: PaymentPurpose;
    collectedMinor: number;
    refundedMinor: number;
    orderCount: number;
  }[];
}

export interface MessagingMetrics {
  totalConversations: number;
  totalMessages: number;
  messagesLast24h: number;
}

export interface PlatformRollup {
  articles: ArticleMetrics;
  jobsAndCompanies: JobAndCompanyMetrics;
  monetization: PlatformMonetizationMetrics;
  messaging: MessagingMetrics;
  pendingRoleRequests: number;
}

export interface ScopedRollup {
  scopeType: 'ORGANIZATION' | 'COLLEGE';
  scopeId: string;
  pendingRoleRequests: number;
  pendingCompanies?: number;
  articles: {
    pendingReview: number;
    published: number;
    rejected: number;
    totalViews: number;
  };
  jobs: {
    open: number;
    pendingReview: number;
    totalApplications: number;
  };
  monetization: {
    ticketsIssued: number;
    ticketsCheckedIn: number;
    ticketRevenueNetMinor: number;
    pendingAds: number;
    activeAds: number;
    hasActiveSubscription: boolean;
    activePlanCodes: string[];
  };
}

@Injectable()
export class AdminRollupService {
  private readonly paymentDriver: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly hierarchyScope: HierarchyScopeService,
  ) {
    this.paymentDriver = this.configService.get<string>('PAYMENT_DRIVER', 'mock');
  }

  // ==================== SUPER ADMIN PLATFORM ROLLUP ====================

  async getPlatformRollup(): Promise<PlatformRollup> {
    const now = new Date();
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [
      articleGroups,
      featuredArticles,
      articleViewsAgg,
      companyGroups,
      jobGroups,
      appGroups,
      activePaidSubs,
      activeFreeSubs,
      adGroups,
      ticketGroups,
      paymentGroups,
      totalConversations,
      totalMessages,
      messagesLast24h,
      pendingRoleRequests,
    ] = await Promise.all([
      this.prisma.article.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.article.count({
        where: { status: ArticleStatus.PUBLISHED, isFeatured: true },
      }),
      this.prisma.article.aggregate({ _sum: { viewCount: true } }),
      this.prisma.company.groupBy({ by: ['verificationStatus'], _count: { _all: true } }),
      this.prisma.job.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.jobApplication.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.subscription.count({
        where: {
          status: SubscriptionStatus.ACTIVE,
          OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
          plan: { priceMinor: { gt: 0 } },
        },
      }),
      this.prisma.subscription.count({
        where: {
          status: SubscriptionStatus.ACTIVE,
          OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
          plan: { priceMinor: 0 },
        },
      }),
      this.prisma.adCampaign.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.eventTicket.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.paymentOrder.groupBy({
        by: ['purpose'],
        where: {
          status: {
            in: [
              PaymentStatus.PAID,
              PaymentStatus.PARTIALLY_REFUNDED,
              PaymentStatus.REFUNDED,
            ],
          },
        },
        _sum: { amountMinor: true, refundedMinor: true },
        _count: { _all: true },
      }),
      this.prisma.conversation.count(),
      this.prisma.message.count({ where: { deletedAt: null } }),
      this.prisma.message.count({
        where: { deletedAt: null, createdAt: { gte: last24h } },
      }),
      this.prisma.roleRequest.count({
        where: { status: VerificationStatus.PENDING },
      }),
    ]);

    const articleMap = new Map(articleGroups.map((g) => [g.status, g._count._all] as const));
    const articles: ArticleMetrics = {
      draft: articleMap.get(ArticleStatus.DRAFT) ?? 0,
      pendingReview: articleMap.get(ArticleStatus.PENDING_REVIEW) ?? 0,
      published: articleMap.get(ArticleStatus.PUBLISHED) ?? 0,
      rejected: articleMap.get(ArticleStatus.REJECTED) ?? 0,
      archived: articleMap.get(ArticleStatus.ARCHIVED) ?? 0,
      featured: featuredArticles,
      total: articleGroups.reduce((s, g) => s + g._count._all, 0),
      totalViews: articleViewsAgg._sum.viewCount ?? 0,
    };

    const companyMap = new Map(
      companyGroups.map((g) => [g.verificationStatus, g._count._all] as const),
    );
    const jobMap = new Map(jobGroups.map((g) => [g.status, g._count._all] as const));
    const applicationsByStatus: Record<JobApplicationStatus, number> = {
      [JobApplicationStatus.SUBMITTED]: 0,
      [JobApplicationStatus.VIEWED]: 0,
      [JobApplicationStatus.SHORTLISTED]: 0,
      [JobApplicationStatus.INTERVIEWING]: 0,
      [JobApplicationStatus.OFFERED]: 0,
      [JobApplicationStatus.REJECTED]: 0,
      [JobApplicationStatus.WITHDRAWN]: 0,
    };
    let totalApplications = 0;
    for (const row of appGroups) {
      applicationsByStatus[row.status] = row._count._all;
      totalApplications += row._count._all;
    }

    const jobsAndCompanies: JobAndCompanyMetrics = {
      totalCompanies: companyGroups.reduce((s, g) => s + g._count._all, 0),
      pendingCompanies: companyMap.get(VerificationStatus.PENDING) ?? 0,
      approvedCompanies: companyMap.get(VerificationStatus.APPROVED) ?? 0,
      totalJobs: jobGroups.reduce((s, g) => s + g._count._all, 0),
      openJobs: jobMap.get(JobStatus.OPEN) ?? 0,
      pendingReviewJobs: jobMap.get(JobStatus.PENDING_REVIEW) ?? 0,
      totalApplications,
      applicationsByStatus,
    };

    const adMap = new Map(adGroups.map((g) => [g.status, g._count._all] as const));
    const ticketMap = new Map(ticketGroups.map((g) => [g.status, g._count._all] as const));

    let totalCollectedMinor = 0;
    let totalRefundedMinor = 0;
    let paidOrderCount = 0;
    const revenueByPurpose = paymentGroups.map((g) => {
      const collectedMinor = g._sum.amountMinor ?? 0;
      const refundedMinor = g._sum.refundedMinor ?? 0;
      totalCollectedMinor += collectedMinor;
      totalRefundedMinor += refundedMinor;
      paidOrderCount += g._count._all;
      return {
        purpose: g.purpose,
        collectedMinor,
        refundedMinor,
        orderCount: g._count._all,
      };
    });

    const issuedOnly = ticketMap.get(TicketStatus.ISSUED) ?? 0;
    const checkedIn = ticketMap.get(TicketStatus.CHECKED_IN) ?? 0;

    return {
      articles,
      jobsAndCompanies,
      monetization: {
        paymentDriver: this.paymentDriver,
        activePaidSubscriptions: activePaidSubs,
        activeFreeSubscriptions: activeFreeSubs,
        pendingAds: adMap.get(AdCampaignStatus.PENDING_REVIEW) ?? 0,
        activeAds: adMap.get(AdCampaignStatus.ACTIVE) ?? 0,
        ticketsIssued: issuedOnly + checkedIn,
        ticketsCheckedIn: checkedIn,
        totalCollectedMinor,
        totalRefundedMinor,
        netRevenueMinor: Math.max(0, totalCollectedMinor - totalRefundedMinor),
        paidOrderCount,
        revenueByPurpose,
      },
      messaging: {
        totalConversations,
        totalMessages,
        messagesLast24h,
      },
      pendingRoleRequests,
    };
  }

  // ==================== ORGANIZATION ADMIN ROLLUP ====================

  async getOrganizationRollup(organizationId: string, actor: AuthUser): Promise<ScopedRollup> {
    this.assertOrgAccess(organizationId, actor);

    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, colleges: { select: { id: true } } },
    });
    if (!org) throw new NotFoundException('Organization not found.');

    const collegeIds = org.colleges.map((c) => c.id);
    const now = new Date();

    const articleScopeWhere = {
      OR: [
        { visibilityScope: VisibilityScope.ORGANIZATION, organizationId },
        ...(collegeIds.length > 0
          ? [
              {
                visibilityScope: VisibilityScope.SELECTED_COLLEGES,
                targets: { some: { collegeId: { in: collegeIds } } },
              },
            ]
          : []),
      ],
    };

    const jobScopeWhere = {
      OR: [
        { visibilityScope: VisibilityScope.ORGANIZATION, organizationId },
        ...(collegeIds.length > 0
          ? [
              {
                visibilityScope: VisibilityScope.SELECTED_COLLEGES,
                targets: { some: { collegeId: { in: collegeIds } } },
              },
            ]
          : []),
      ],
    };

    const adScopeWhere = {
      OR: [
        { visibilityScope: VisibilityScope.ORGANIZATION, organizationId },
        ...(collegeIds.length > 0
          ? [
              {
                visibilityScope: VisibilityScope.SELECTED_COLLEGES,
                targets: { some: { collegeId: { in: collegeIds } } },
              },
            ]
          : []),
      ],
    };

    const [
      articleGroups,
      articleViewsAgg,
      jobGroups,
      jobRows,
      eventRows,
      adGroups,
      activeSubs,
    ] = await Promise.all([
      this.prisma.article.groupBy({
        by: ['status'],
        where: articleScopeWhere,
        _count: { _all: true },
      }),
      this.prisma.article.aggregate({
        where: { ...articleScopeWhere, status: ArticleStatus.PUBLISHED },
        _sum: { viewCount: true },
      }),
      this.prisma.job.groupBy({
        by: ['status'],
        where: jobScopeWhere,
        _count: { _all: true },
      }),
      this.prisma.job.findMany({ where: jobScopeWhere, select: { id: true } }),
      this.prisma.event.findMany({
        where: {
          OR: [
            { visibilityScope: VisibilityScope.ORGANIZATION, organizationId },
            ...(collegeIds.length > 0
              ? [
                  {
                    visibilityScope: VisibilityScope.SELECTED_COLLEGES,
                    targets: { some: { collegeId: { in: collegeIds } } },
                  },
                ]
              : []),
          ],
        },
        select: { id: true },
      }),
      this.prisma.adCampaign.groupBy({
        by: ['status'],
        where: adScopeWhere,
        _count: { _all: true },
      }),
      this.prisma.subscription.findMany({
        where: {
          organizationId,
          status: SubscriptionStatus.ACTIVE,
          OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
        },
        include: { plan: { select: { code: true } } },
      }),
    ]);

    const jobIds = jobRows.map((j) => j.id);
    const eventIds = eventRows.map((e) => e.id);

    const [totalApplications, ticketGroups, ticketRevenueAgg, pendingRoleRequests] =
      await Promise.all([
        jobIds.length > 0
          ? this.prisma.jobApplication.count({ where: { jobId: { in: jobIds } } })
          : Promise.resolve(0),
        eventIds.length > 0
          ? this.prisma.eventTicket.groupBy({
              by: ['status'],
              where: { eventId: { in: eventIds } },
              _count: { _all: true },
            })
          : Promise.resolve([] as { status: TicketStatus; _count: { _all: number } }[]),
        eventIds.length > 0
          ? this.prisma.paymentOrder.aggregate({
              where: {
                purpose: PaymentPurpose.EVENT_TICKET,
                referenceId: { in: eventIds },
                status: {
                  in: [
                    PaymentStatus.PAID,
                    PaymentStatus.PARTIALLY_REFUNDED,
                    PaymentStatus.REFUNDED,
                  ],
                },
              },
              _sum: { amountMinor: true, refundedMinor: true },
            })
          : Promise.resolve({ _sum: { amountMinor: 0, refundedMinor: 0 } }),
        collegeIds.length > 0
          ? this.prisma.roleRequest.count({
              where: {
                status: VerificationStatus.PENDING,
                scopeType: ScopeType.COLLEGE,
                scopeId: { in: collegeIds },
                requestedRole: { in: [RoleType.COLLEGE_ADMIN, RoleType.MODERATOR] },
              },
            })
          : Promise.resolve(0),
      ]);

    const aMap = new Map(articleGroups.map((g) => [g.status, g._count._all] as const));
    const jMap = new Map(jobGroups.map((g) => [g.status, g._count._all] as const));
    const adMap = new Map(adGroups.map((g) => [g.status, g._count._all] as const));
    const tMap = new Map(ticketGroups.map((g) => [g.status, g._count._all] as const));

    const issued = tMap.get(TicketStatus.ISSUED) ?? 0;
    const checkedIn = tMap.get(TicketStatus.CHECKED_IN) ?? 0;
    const collected = ticketRevenueAgg._sum.amountMinor ?? 0;
    const refunded = ticketRevenueAgg._sum.refundedMinor ?? 0;

    return {
      scopeType: 'ORGANIZATION',
      scopeId: organizationId,
      pendingRoleRequests,
      articles: {
        pendingReview: aMap.get(ArticleStatus.PENDING_REVIEW) ?? 0,
        published: aMap.get(ArticleStatus.PUBLISHED) ?? 0,
        rejected: aMap.get(ArticleStatus.REJECTED) ?? 0,
        totalViews: articleViewsAgg._sum.viewCount ?? 0,
      },
      jobs: {
        open: jMap.get(JobStatus.OPEN) ?? 0,
        pendingReview: jMap.get(JobStatus.PENDING_REVIEW) ?? 0,
        totalApplications,
      },
      monetization: {
        ticketsIssued: issued + checkedIn,
        ticketsCheckedIn: checkedIn,
        ticketRevenueNetMinor: Math.max(0, collected - refunded),
        pendingAds: adMap.get(AdCampaignStatus.PENDING_REVIEW) ?? 0,
        activeAds: adMap.get(AdCampaignStatus.ACTIVE) ?? 0,
        hasActiveSubscription: activeSubs.length > 0,
        activePlanCodes: activeSubs.map((s) => s.plan.code),
      },
    };
  }

  // ==================== COLLEGE ADMIN ROLLUP ====================

  async getCollegeRollup(collegeId: string, actor: AuthUser): Promise<ScopedRollup> {
    const college = await this.prisma.college.findUnique({
      where: { id: collegeId },
      select: { id: true, organizationId: true },
    });
    if (!college) throw new NotFoundException('College not found.');

    this.assertCollegeAccess(college.id, college.organizationId, actor);

    const now = new Date();
    const articleWhere = {
      visibilityScope: VisibilityScope.SELECTED_COLLEGES,
      targets: { some: { collegeId } },
    };
    const jobWhere = {
      visibilityScope: VisibilityScope.SELECTED_COLLEGES,
      targets: { some: { collegeId } },
    };
    const adWhere = {
      visibilityScope: VisibilityScope.SELECTED_COLLEGES,
      targets: { some: { collegeId } },
    };

    const [
      articleGroups,
      articleViewsAgg,
      jobGroups,
      jobRows,
      eventRows,
      adGroups,
      activeSubs,
    ] = await Promise.all([
      this.prisma.article.groupBy({
        by: ['status'],
        where: articleWhere,
        _count: { _all: true },
      }),
      this.prisma.article.aggregate({
        where: { ...articleWhere, status: ArticleStatus.PUBLISHED },
        _sum: { viewCount: true },
      }),
      this.prisma.job.groupBy({
        by: ['status'],
        where: jobWhere,
        _count: { _all: true },
      }),
      this.prisma.job.findMany({ where: jobWhere, select: { id: true } }),
      this.prisma.event.findMany({
        where: {
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: { some: { collegeId } },
        },
        select: { id: true },
      }),
      this.prisma.adCampaign.groupBy({
        by: ['status'],
        where: adWhere,
        _count: { _all: true },
      }),
      this.prisma.subscription.findMany({
        where: {
          collegeId,
          status: SubscriptionStatus.ACTIVE,
          OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
        },
        include: { plan: { select: { code: true } } },
      }),
    ]);

    const jobIds = jobRows.map((j) => j.id);
    const eventIds = eventRows.map((e) => e.id);

    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    const canSeeCollegeAdminRequests =
      ctx.isSuperAdmin ||
      Boolean(college.organizationId && ctx.adminOrgIds.has(college.organizationId));
    const canSeeModeratorRequests =
      canSeeCollegeAdminRequests || ctx.adminCollegeIds.has(collegeId);

    const roleRequestWhere: Prisma.RoleRequestWhereInput | null = (() => {
      if (!canSeeModeratorRequests && !isTopAdmin) return null;
      const orClauses: Prisma.RoleRequestWhereInput[] = [];
      if (canSeeModeratorRequests) {
        orClauses.push({
          scopeType: ScopeType.COLLEGE,
          scopeId: collegeId,
          requestedRole: canSeeCollegeAdminRequests
            ? { in: [RoleType.COLLEGE_ADMIN, RoleType.MODERATOR] }
            : RoleType.MODERATOR,
        });
      }
      if (isTopAdmin) {
        orClauses.push({
          scopeType: ScopeType.PLATFORM,
          requestedRole: { in: [RoleType.RECRUITER, RoleType.ADVERTISER] },
        });
      }
      return {
        status: VerificationStatus.PENDING,
        OR: orClauses,
      };
    })();

    const [
      totalApplications,
      ticketGroups,
      ticketRevenueAgg,
      pendingRoleRequests,
      pendingCompanies,
    ] = await Promise.all([
      jobIds.length > 0
        ? this.prisma.jobApplication.count({ where: { jobId: { in: jobIds } } })
        : Promise.resolve(0),
      eventIds.length > 0
        ? this.prisma.eventTicket.groupBy({
            by: ['status'],
            where: { eventId: { in: eventIds } },
            _count: { _all: true },
          })
        : Promise.resolve([] as { status: TicketStatus; _count: { _all: number } }[]),
      eventIds.length > 0
        ? this.prisma.paymentOrder.aggregate({
            where: {
              purpose: PaymentPurpose.EVENT_TICKET,
              referenceId: { in: eventIds },
              status: {
                in: [
                  PaymentStatus.PAID,
                  PaymentStatus.PARTIALLY_REFUNDED,
                  PaymentStatus.REFUNDED,
                ],
              },
            },
            _sum: { amountMinor: true, refundedMinor: true },
          })
        : Promise.resolve({ _sum: { amountMinor: 0, refundedMinor: 0 } }),
      roleRequestWhere
        ? this.prisma.roleRequest.count({ where: roleRequestWhere })
        : Promise.resolve(0),
      isTopAdmin
        ? this.prisma.company.count({
            where: { verificationStatus: VerificationStatus.PENDING },
          })
        : Promise.resolve(undefined),
    ]);

    const aMap = new Map(articleGroups.map((g) => [g.status, g._count._all] as const));
    const jMap = new Map(jobGroups.map((g) => [g.status, g._count._all] as const));
    const adMap = new Map(adGroups.map((g) => [g.status, g._count._all] as const));
    const tMap = new Map(ticketGroups.map((g) => [g.status, g._count._all] as const));

    const issued = tMap.get(TicketStatus.ISSUED) ?? 0;
    const checkedIn = tMap.get(TicketStatus.CHECKED_IN) ?? 0;
    const collected = ticketRevenueAgg._sum.amountMinor ?? 0;
    const refunded = ticketRevenueAgg._sum.refundedMinor ?? 0;

    return {
      scopeType: 'COLLEGE',
      scopeId: collegeId,
      pendingRoleRequests,
      ...(typeof pendingCompanies === 'number' ? { pendingCompanies } : {}),
      articles: {
        pendingReview: aMap.get(ArticleStatus.PENDING_REVIEW) ?? 0,
        published: aMap.get(ArticleStatus.PUBLISHED) ?? 0,
        rejected: aMap.get(ArticleStatus.REJECTED) ?? 0,
        totalViews: articleViewsAgg._sum.viewCount ?? 0,
      },
      jobs: {
        open: jMap.get(JobStatus.OPEN) ?? 0,
        pendingReview: jMap.get(JobStatus.PENDING_REVIEW) ?? 0,
        totalApplications,
      },
      monetization: {
        ticketsIssued: issued + checkedIn,
        ticketsCheckedIn: checkedIn,
        ticketRevenueNetMinor: Math.max(0, collected - refunded),
        pendingAds: adMap.get(AdCampaignStatus.PENDING_REVIEW) ?? 0,
        activeAds: adMap.get(AdCampaignStatus.ACTIVE) ?? 0,
        hasActiveSubscription: activeSubs.length > 0,
        activePlanCodes: activeSubs.map((s) => s.plan.code),
      },
    };
  }

  // ==================== AUTH HELPERS ====================

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }

  private assertOrgAccess(organizationId: string, actor: AuthUser) {
    if (this.isSuperAdmin(actor)) return;
    const ok = actor.roles.some(
      (r) =>
        r.role === RoleType.ORG_ADMIN &&
        r.scopeType === ScopeType.ORGANIZATION &&
        r.scopeId === organizationId,
    );
    if (!ok) {
      throw new ForbiddenException('You do not have access to this organization dashboard.');
    }
  }

  private assertCollegeAccess(
    collegeId: string,
    parentOrganizationId: string | null,
    actor: AuthUser,
  ) {
    if (this.isSuperAdmin(actor)) return;
    const isCollegeAdmin = actor.roles.some(
      (r) =>
        (r.role === RoleType.COLLEGE_ADMIN || r.role === RoleType.MODERATOR) &&
        r.scopeType === ScopeType.COLLEGE &&
        r.scopeId === collegeId,
    );
    const isParentOrgAdmin = Boolean(
      parentOrganizationId &&
        actor.roles.some(
          (r) =>
            r.role === RoleType.ORG_ADMIN &&
            r.scopeType === ScopeType.ORGANIZATION &&
            r.scopeId === parentOrganizationId,
        ),
    );
    if (!isCollegeAdmin && !isParentOrgAdmin) {
      throw new ForbiddenException('You do not have access to this college dashboard.');
    }
  }
}

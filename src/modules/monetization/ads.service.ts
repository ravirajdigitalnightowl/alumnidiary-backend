import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AdCampaignStatus,
  AdPlacement,
  NotificationType,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  RoleType,
  ScopeType,
  VerificationStatus,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PaymentsService, type PaymentOrderSummary } from './payments.service.js';
import {
  AdReviewQueueQueryDto,
  CreateAdCampaignDto,
  ListMyAdsQueryDto,
  ReviewAdCampaignDto,
  ServeAdsQueryDto,
  ToggleAdStatusDto,
  UpdateAdCampaignDto,
} from './dto/ad.dto.js';

export interface ServedAdView {
  id: string;
  title: string;
  headline: string;
  description: string | null;
  mediaUrl: string | null;
  targetUrl: string;
  ctaText: string;
  placement: AdPlacement;
  companyName: string | null;
  isSponsored: true;
}

export interface AdAnalyticsView {
  id: string;
  title: string;
  status: AdCampaignStatus;
  placement: AdPlacement;
  budgetMinor: number;
  spentMinor: number;
  currency: string;
  impressionsCount: number;
  clicksCount: number;
  ctrPercent: number;
  startDate: Date;
  endDate: Date;
}

export interface AdCheckoutResult {
  order: PaymentOrderSummary;
  campaignId: string;
  status: AdCampaignStatus;
}

@Injectable()
export class AdsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentsService: PaymentsService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
  ) {}

  // ==================== CREATE / UPDATE / CHECKOUT ====================

  async createCampaign(dto: CreateAdCampaignDto, actor: AuthUser, ipAddress?: string) {
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    if (endDate <= startDate) {
      throw new BadRequestException('endDate must be after startDate.');
    }

    if (dto.companyId) {
      const membership = await this.prisma.companyRecruiter.findUnique({
        where: { companyId_userId: { companyId: dto.companyId, userId: actor.id } },
        select: { isActive: true },
      });
      if (!membership?.isActive && !this.isSuperAdmin(actor)) {
        throw new ForbiddenException('You are not an active member of this company.');
      }
    }

    const scope = dto.visibilityScope ?? VisibilityScope.GLOBAL;
    const { organizationId, collegeIds } = await this.validateTargeting(
      scope,
      dto.organizationId,
      dto.targetCollegeIds,
    );

    const campaign = await this.prisma.adCampaign.create({
      data: {
        advertiserUserId: actor.id,
        companyId: dto.companyId ?? null,
        organizationId,
        title: dto.title.trim(),
        headline: dto.headline.trim(),
        description: dto.description?.trim() ?? null,
        mediaUrl: dto.mediaUrl ?? null,
        targetUrl: dto.targetUrl,
        ctaText: dto.ctaText?.trim() || 'Learn More',
        placement: dto.placement ?? AdPlacement.FEED_SPONSORED,
        visibilityScope: scope,
        budgetMinor: dto.budgetMinor,
        currency: dto.currency?.trim().toUpperCase() || 'INR',
        startDate,
        endDate,
        status: AdCampaignStatus.DRAFT,
        ...(collegeIds.length > 0
          ? {
              targets: {
                createMany: {
                  data: collegeIds.map((collegeId) => ({ collegeId })),
                },
              },
            }
          : {}),
      },
      include: { targets: { include: { college: { select: { id: true, name: true, slug: true } } } } },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'AD_CAMPAIGN_CREATED',
      entityType: 'AdCampaign',
      entityId: campaign.id,
      metadata: { title: campaign.title, placement: campaign.placement, budgetMinor: campaign.budgetMinor },
      ipAddress,
    });

    return campaign;
  }

  async updateCampaign(campaignId: string, dto: UpdateAdCampaignDto, actor: AuthUser) {
    const existing = await this.prisma.adCampaign.findUnique({
      where: { id: campaignId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!existing) throw new NotFoundException('Ad campaign not found.');

    if (existing.advertiserUserId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only edit your own ad campaigns.');
    }

    if (
      existing.status !== AdCampaignStatus.DRAFT &&
      existing.status !== AdCampaignStatus.REJECTED
    ) {
      throw new BadRequestException(
        `Campaigns in status ${existing.status} cannot be edited directly.`,
      );
    }

    if (dto.budgetMinor !== undefined && existing.paidAt) {
      throw new BadRequestException('Budget cannot be modified after payment has been completed.');
    }

    const nextStart = dto.startDate ? new Date(dto.startDate) : existing.startDate;
    const nextEnd = dto.endDate ? new Date(dto.endDate) : existing.endDate;
    if (nextEnd <= nextStart) {
      throw new BadRequestException('endDate must be after startDate.');
    }

    const nextScope = dto.visibilityScope ?? existing.visibilityScope;
    const needsTargetCheck =
      dto.visibilityScope !== undefined ||
      dto.organizationId !== undefined ||
      dto.targetCollegeIds !== undefined;

    let organizationId = existing.organizationId;
    let collegeIds = existing.targets.map((t) => t.collegeId);
    let replaceTargets = false;

    if (needsTargetCheck) {
      const candidateOrgId =
        dto.organizationId !== undefined
          ? dto.organizationId
          : (existing.organizationId ?? undefined);
      const candidateColleges =
        dto.targetCollegeIds !== undefined ? dto.targetCollegeIds : collegeIds;
      const validated = await this.validateTargeting(nextScope, candidateOrgId, candidateColleges);
      organizationId = validated.organizationId;
      collegeIds = validated.collegeIds;
      replaceTargets = dto.targetCollegeIds !== undefined || dto.visibilityScope !== undefined;
    }

    return this.prisma.$transaction(async (tx) => {
      if (replaceTargets) {
        await tx.adCampaignTarget.deleteMany({ where: { campaignId } });
        if (collegeIds.length > 0) {
          await tx.adCampaignTarget.createMany({
            data: collegeIds.map((collegeId) => ({ campaignId, collegeId })),
          });
        }
      }

      return tx.adCampaign.update({
        where: { id: campaignId },
        data: {
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.headline !== undefined ? { headline: dto.headline.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description?.trim() ?? null } : {}),
          ...(dto.mediaUrl !== undefined ? { mediaUrl: dto.mediaUrl } : {}),
          ...(dto.targetUrl !== undefined ? { targetUrl: dto.targetUrl } : {}),
          ...(dto.ctaText !== undefined ? { ctaText: dto.ctaText.trim() } : {}),
          ...(dto.placement !== undefined ? { placement: dto.placement } : {}),
          ...(dto.budgetMinor !== undefined ? { budgetMinor: dto.budgetMinor } : {}),
          startDate: nextStart,
          endDate: nextEnd,
          visibilityScope: nextScope,
          organizationId,
          ...(existing.status === AdCampaignStatus.REJECTED && existing.paidAt
            ? { status: AdCampaignStatus.PENDING_REVIEW, rejectionReason: null }
            : {}),
        },
        include: { targets: { include: { college: { select: { id: true, name: true, slug: true } } } } },
      });
    });
  }

  async checkoutCampaign(campaignId: string, actor: AuthUser): Promise<AdCheckoutResult> {
    const campaign = await this.prisma.adCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new NotFoundException('Ad campaign not found.');

    if (campaign.advertiserUserId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only pay for your own ad campaigns.');
    }

    if (campaign.status !== AdCampaignStatus.DRAFT) {
      throw new BadRequestException(
        `Only DRAFT campaigns can initiate checkout (current status: ${campaign.status}).`,
      );
    }
    if (campaign.endDate <= new Date()) {
      throw new BadRequestException('Cannot pay for a campaign whose endDate is already in the past.');
    }

    const provider = this.paymentsService.getActiveProvider();
    const order = await this.prisma.$transaction(async (tx) => {
      const createdOrder = await tx.paymentOrder.create({
        data: {
          userId: actor.id,
          purpose: PaymentPurpose.AD_CAMPAIGN,
          provider,
          providerOrderId: this.paymentsService.buildProviderOrderId(provider),
          receiptRef: this.paymentsService.buildReceiptRef('ADS'),
          amountMinor: campaign.budgetMinor,
          currency: campaign.currency,
          status: PaymentStatus.PENDING,
          referenceType: 'AdCampaign',
          referenceId: campaign.id,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          metadata: { campaignTitle: campaign.title, placement: campaign.placement },
        },
      });

      await tx.adCampaign.update({
        where: { id: campaign.id },
        data: {
          paymentOrderId: createdOrder.id,
          status: AdCampaignStatus.PENDING_PAYMENT,
        },
      });

      return createdOrder;
    });

    return {
      order: this.paymentsService.mapOrderSummary(order),
      campaignId: campaign.id,
      status: AdCampaignStatus.PENDING_PAYMENT,
    };
  }

  async toggleStatus(campaignId: string, dto: ToggleAdStatusDto, actor: AuthUser) {
    const campaign = await this.prisma.adCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new NotFoundException('Ad campaign not found.');
    if (campaign.advertiserUserId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only pause or resume your own campaigns.');
    }

    if (
      campaign.status !== AdCampaignStatus.ACTIVE &&
      campaign.status !== AdCampaignStatus.PAUSED
    ) {
      throw new BadRequestException('Only ACTIVE or PAUSED campaigns can be toggled.');
    }

    return this.prisma.adCampaign.update({
      where: { id: campaignId },
      data: { status: dto.status },
    });
  }

  // ==================== LISTING & REVIEW QUEUE ====================

  async listMyCampaigns(query: ListMyAdsQueryDto, actor: AuthUser) {
    const { page, limit, search, status, placement } = query;
    const where: Prisma.AdCampaignWhereInput = {
      advertiserUserId: actor.id,
      ...(status ? { status } : {}),
      ...(placement ? { placement } : {}),
      ...(search ? { title: { contains: search.trim(), mode: 'insensitive' } } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.adCampaign.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          company: { select: { id: true, name: true, slug: true } },
          targets: { include: { college: { select: { id: true, name: true, slug: true } } } },
        },
      }),
      this.prisma.adCampaign.count({ where }),
    ]);

    return { items, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async listReviewQueue(query: AdReviewQueueQueryDto, actor: AuthUser) {
    const { page, limit, search, status } = query;
    const { isSuperAdmin, adminOrgIds, adminCollegeIds } = await this.getAdminScopes(actor);

    const andFilters: Prisma.AdCampaignWhereInput[] = [
      { status: status ?? AdCampaignStatus.PENDING_REVIEW },
      ...(search ? [{ title: { contains: search.trim(), mode: 'insensitive' as const } }] : []),
    ];

    if (!isSuperAdmin) {
      const scopeOr: Prisma.AdCampaignWhereInput[] = [];
      if (adminOrgIds.size > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: { in: [...adminOrgIds] },
        });
      }
      if (adminCollegeIds.size > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: { some: {}, every: { collegeId: { in: [...adminCollegeIds] } } },
        });
      }
      if (scopeOr.length === 0) {
        return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
      }
      andFilters.push({ OR: scopeOr });
    }

    const where: Prisma.AdCampaignWhereInput = { AND: andFilters };
    const [items, total] = await Promise.all([
      this.prisma.adCampaign.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { paidAt: 'asc' },
        include: {
          advertiser: { select: { id: true, fullName: true, email: true } },
          company: { select: { id: true, name: true, slug: true } },
          targets: { include: { college: { select: { id: true, name: true, slug: true } } } },
        },
      }),
      this.prisma.adCampaign.count({ where }),
    ]);

    return { items, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async reviewCampaign(
    campaignId: string,
    dto: ReviewAdCampaignDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const campaign = await this.prisma.adCampaign.findUnique({
      where: { id: campaignId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!campaign) throw new NotFoundException('Ad campaign not found.');

    const { isSuperAdmin, adminOrgIds, adminCollegeIds } = await this.getAdminScopes(actor);
    const hasAuthority =
      isSuperAdmin ||
      (campaign.visibilityScope === VisibilityScope.ORGANIZATION &&
        Boolean(campaign.organizationId && adminOrgIds.has(campaign.organizationId))) ||
      (campaign.visibilityScope === VisibilityScope.SELECTED_COLLEGES &&
        campaign.targets.length > 0 &&
        campaign.targets.every((t) => adminCollegeIds.has(t.collegeId)));

    if (!hasAuthority) {
      throw new ForbiddenException(
        'You do not have full approval authority over all target scopes of this campaign.',
      );
    }

    if (dto.status === AdCampaignStatus.REJECTED && !dto.rejectionReason?.trim()) {
      throw new BadRequestException('rejectionReason is required when rejecting an ad campaign.');
    }

    const updated = await this.prisma.adCampaign.update({
      where: { id: campaignId },
      data: {
        status: dto.status,
        reviewedById: actor.id,
        reviewedAt: new Date(),
        rejectionReason:
          dto.status === AdCampaignStatus.ACTIVE ? null : dto.rejectionReason!.trim(),
      },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `AD_CAMPAIGN_${dto.status}`,
      entityType: 'AdCampaign',
      entityId: campaignId,
      metadata: {
        previousStatus: campaign.status,
        newStatus: dto.status,
        rejectionReason: dto.rejectionReason ?? null,
      },
      ipAddress,
    });

    void this.notificationsService
      .enqueueInApp({
        userId: campaign.advertiserUserId,
        type: NotificationType.SYSTEM,
        title:
          dto.status === AdCampaignStatus.ACTIVE
            ? 'Ad campaign approved'
            : 'Ad campaign rejected',
        body:
          dto.status === AdCampaignStatus.ACTIVE
            ? `"${campaign.title}" is now live.`
            : `"${campaign.title}" was rejected: ${dto.rejectionReason!.trim()}`,
        data: { campaignId, status: dto.status },
      })
      .catch(() => undefined);

    return updated;
  }

  // ==================== PUBLIC SERVING, CLICK TRACKING & ANALYTICS ====================

  async serveAds(query: ServeAdsQueryDto, viewer: AuthUser | null): Promise<ServedAdView[]> {
    const placement = query.placement ?? AdPlacement.FEED_SPONSORED;
    const limit = query.limit ?? 2;
    const now = new Date();

    const scopeOr: Prisma.AdCampaignWhereInput[] = [
      { visibilityScope: VisibilityScope.GLOBAL },
    ];

    if (query.collegeId) {
      const college = await this.prisma.college.findUnique({
        where: { id: query.collegeId },
        select: { id: true, organizationId: true },
      });
      if (college) {
        scopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: { some: { collegeId: college.id } },
        });
        if (college.organizationId) {
          scopeOr.push({
            visibilityScope: VisibilityScope.ORGANIZATION,
            organizationId: college.organizationId,
          });
        }
      }
    } else if (viewer) {
      const eduRows = await this.prisma.educationRecord.findMany({
        where: { userId: viewer.id, verificationStatus: VerificationStatus.APPROVED },
        select: { collegeId: true, college: { select: { organizationId: true } } },
      });
      const collegeIds = [...new Set(eduRows.map((e) => e.collegeId))];
      const orgIds = [
        ...new Set(
          eduRows
            .map((e) => e.college.organizationId)
            .filter((v): v is string => Boolean(v)),
        ),
      ];
      if (collegeIds.length > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: { some: { collegeId: { in: collegeIds } } },
        });
      }
      if (orgIds.length > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: { in: orgIds },
        });
      }
    }

    const campaigns = await this.prisma.adCampaign.findMany({
      where: {
        status: AdCampaignStatus.ACTIVE,
        placement,
        startDate: { lte: now },
        endDate: { gte: now },
        OR: scopeOr,
      },
      take: limit,
      orderBy: [{ impressionsCount: 'asc' }, { startDate: 'desc' }],
      include: { company: { select: { name: true } } },
    });

    if (campaigns.length > 0) {
      await this.prisma.adCampaign.updateMany({
        where: { id: { in: campaigns.map((c) => c.id) } },
        data: { impressionsCount: { increment: 1 } },
      });
    }

    return campaigns.map((c) => ({
      id: c.id,
      title: c.title,
      headline: c.headline,
      description: c.description,
      mediaUrl: c.mediaUrl,
      targetUrl: c.targetUrl,
      ctaText: c.ctaText,
      placement: c.placement,
      companyName: c.company?.name ?? null,
      isSponsored: true as const,
    }));
  }

  async trackClick(campaignId: string): Promise<{ tracked: boolean; targetUrl: string }> {
    const now = new Date();
    const campaign = await this.prisma.adCampaign.findUnique({
      where: { id: campaignId },
      select: { id: true, status: true, startDate: true, endDate: true, targetUrl: true },
    });

    if (
      !campaign ||
      campaign.status !== AdCampaignStatus.ACTIVE ||
      campaign.startDate > now ||
      campaign.endDate < now
    ) {
      throw new NotFoundException('Active ad campaign not found.');
    }

    await this.prisma.adCampaign.update({
      where: { id: campaignId },
      data: { clicksCount: { increment: 1 } },
    });

    return { tracked: true, targetUrl: campaign.targetUrl };
  }

  async getCampaignAnalytics(campaignId: string, actor: AuthUser): Promise<AdAnalyticsView> {
    const campaign = await this.prisma.adCampaign.findUnique({
      where: { id: campaignId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!campaign) throw new NotFoundException('Ad campaign not found.');

    const { isSuperAdmin, adminOrgIds, adminCollegeIds } = await this.getAdminScopes(actor);
    const isAllowed =
      isSuperAdmin ||
      campaign.advertiserUserId === actor.id ||
      (campaign.organizationId && adminOrgIds.has(campaign.organizationId)) ||
      campaign.targets.some((t) => adminCollegeIds.has(t.collegeId));

    if (!isAllowed) {
      throw new ForbiddenException('You do not have permission to view analytics for this campaign.');
    }

    const ctrPercent =
      campaign.impressionsCount > 0
        ? Number(((campaign.clicksCount / campaign.impressionsCount) * 100).toFixed(2))
        : 0;

    return {
      id: campaign.id,
      title: campaign.title,
      status: campaign.status,
      placement: campaign.placement,
      budgetMinor: campaign.budgetMinor,
      spentMinor: campaign.spentMinor,
      currency: campaign.currency,
      impressionsCount: campaign.impressionsCount,
      clicksCount: campaign.clicksCount,
      ctrPercent,
      startDate: campaign.startDate,
      endDate: campaign.endDate,
    };
  }

  // ==================== HELPERS ====================

  private async validateTargeting(
    scope: VisibilityScope,
    rawOrgId: string | undefined,
    rawCollegeIds: string[] | undefined,
  ): Promise<{ organizationId: string | null; collegeIds: string[] }> {
    if (scope === VisibilityScope.GLOBAL) {
      return { organizationId: null, collegeIds: [] };
    }
    if (scope === VisibilityScope.ORGANIZATION) {
      if (!rawOrgId) {
        throw new BadRequestException('organizationId is required for ORGANIZATION scope.');
      }
      const org = await this.prisma.organization.findUnique({
        where: { id: rawOrgId },
        select: { id: true },
      });
      if (!org) throw new BadRequestException('Organization not found.');
      return { organizationId: rawOrgId, collegeIds: [] };
    }
    if (scope === VisibilityScope.SELECTED_COLLEGES) {
      if (!rawCollegeIds || rawCollegeIds.length === 0) {
        throw new BadRequestException(
          'At least one targetCollegeId is required for SELECTED_COLLEGES scope.',
        );
      }
      const uniqueIds = [...new Set(rawCollegeIds)];
      const found = await this.prisma.college.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true },
      });
      if (found.length !== uniqueIds.length) {
        throw new BadRequestException('One or more target colleges do not exist.');
      }
      return { organizationId: null, collegeIds: uniqueIds };
    }
    throw new BadRequestException('Unsupported visibility scope for ad campaign.');
  }

  private async getAdminScopes(actor: AuthUser) {
    const isSuperAdmin = this.isSuperAdmin(actor);
    const adminOrgIds = new Set(
      actor.roles
        .filter((r) => r.role === RoleType.ORG_ADMIN && r.scopeType === ScopeType.ORGANIZATION && r.scopeId)
        .map((r) => r.scopeId as string),
    );
    const adminCollegeIds = new Set(
      actor.roles
        .filter(
          (r) =>
            (r.role === RoleType.COLLEGE_ADMIN || r.role === RoleType.MODERATOR) &&
            r.scopeType === ScopeType.COLLEGE &&
            r.scopeId,
        )
        .map((r) => r.scopeId as string),
    );

    if (adminOrgIds.size > 0) {
      const orgColleges = await this.prisma.college.findMany({
        where: { organizationId: { in: [...adminOrgIds] } },
        select: { id: true },
      });
      for (const c of orgColleges) adminCollegeIds.add(c.id);
    }

    return { isSuperAdmin, adminOrgIds, adminCollegeIds };
  }

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }
}

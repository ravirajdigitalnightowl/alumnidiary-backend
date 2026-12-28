import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillingInterval,
  CompanyRecruiterRole,
  PaymentPurpose,
  PaymentStatus,
  PlanAudience,
  Prisma,
  RoleType,
  ScopeType,
  SubscriptionStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { PaymentsService, type PaymentOrderSummary } from './payments.service.js';
import {
  CancelSubscriptionDto,
  CheckoutSubscriptionDto,
  CreateSubscriptionPlanDto,
  EntitlementsQueryDto,
  ListMySubscriptionsQueryDto,
  ListPlansQueryDto,
  UpdateSubscriptionPlanDto,
} from './dto/subscription.dto.js';

export interface SubscriptionPlanView {
  id: string;
  code: string;
  name: string;
  description: string | null;
  audience: PlanAudience;
  billingInterval: BillingInterval;
  priceMinor: number;
  currency: string;
  trialDays: number;
  features: Prisma.JsonValue;
  isActive: boolean;
  sortOrder: number;
}

export interface CheckoutSubscriptionResult {
  paymentRequired: boolean;
  order: PaymentOrderSummary | null;
  subscription: {
    id: string;
    status: SubscriptionStatus;
    planCode: string;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
  };
}

export interface EntitlementsResult {
  hasActiveSubscription: boolean;
  activePlanCodes: string[];
  features: Record<string, unknown>;
}

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentsService: PaymentsService,
    private readonly auditService: AuditService,
  ) {}

  // ==================== PLAN MANAGEMENT ====================

  async createPlan(
    dto: CreateSubscriptionPlanDto,
    actor: AuthUser,
    ipAddress?: string,
  ): Promise<SubscriptionPlanView> {
    const existing = await this.prisma.subscriptionPlan.findUnique({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) throw new ConflictException(`Plan code ${dto.code} already exists.`);

    const created = await this.prisma.subscriptionPlan.create({
      data: {
        code: dto.code,
        name: dto.name.trim(),
        description: dto.description?.trim() ?? null,
        audience: dto.audience,
        billingInterval: dto.billingInterval ?? BillingInterval.MONTHLY,
        priceMinor: dto.priceMinor,
        currency: dto.currency?.trim().toUpperCase() || 'INR',
        trialDays: dto.trialDays ?? 0,
        features: (dto.features ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        isActive: dto.isActive ?? true,
        sortOrder: dto.sortOrder ?? 0,
      },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'SUBSCRIPTION_PLAN_CREATED',
      entityType: 'SubscriptionPlan',
      entityId: created.id,
      metadata: { code: created.code, audience: created.audience, priceMinor: created.priceMinor },
      ipAddress,
    });

    return this.mapPlan(created);
  }

  async updatePlan(
    planId: string,
    dto: UpdateSubscriptionPlanDto,
    actor: AuthUser,
    ipAddress?: string,
  ): Promise<SubscriptionPlanView> {
    const existing = await this.prisma.subscriptionPlan.findUnique({ where: { id: planId } });
    if (!existing) throw new NotFoundException('Subscription plan not found.');

    const updated = await this.prisma.subscriptionPlan.update({
      where: { id: planId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description?.trim() ?? null } : {}),
        ...(dto.priceMinor !== undefined ? { priceMinor: dto.priceMinor } : {}),
        ...(dto.trialDays !== undefined ? { trialDays: dto.trialDays } : {}),
        ...(dto.features !== undefined
          ? { features: dto.features as Prisma.InputJsonValue }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'SUBSCRIPTION_PLAN_UPDATED',
      entityType: 'SubscriptionPlan',
      entityId: planId,
      metadata: { updatedFields: Object.keys(dto) },
      ipAddress,
    });

    return this.mapPlan(updated);
  }

  async listPlans(query: ListPlansQueryDto, viewer: AuthUser | null): Promise<SubscriptionPlanView[]> {
    const canViewInactive = Boolean(viewer && this.isSuperAdmin(viewer) && query.includeInactive);
    const rows = await this.prisma.subscriptionPlan.findMany({
      where: {
        ...(query.audience ? { audience: query.audience } : {}),
        ...(canViewInactive ? {} : { isActive: true }),
      },
      orderBy: [{ sortOrder: 'asc' }, { priceMinor: 'asc' }],
    });
    return rows.map((p) => this.mapPlan(p));
  }

  // ==================== CHECKOUT & LIFECYCLE ====================

  async checkout(
    dto: CheckoutSubscriptionDto,
    actor: AuthUser,
  ): Promise<CheckoutSubscriptionResult> {
    const plan = await this.prisma.subscriptionPlan.findUnique({ where: { id: dto.planId } });
    if (!plan || !plan.isActive) {
      throw new NotFoundException('Active subscription plan not found.');
    }

    await this.validateSubscriptionScope(plan.audience, dto, actor);

    const now = new Date();
    const isFree = plan.priceMinor === 0;
    const provider = this.paymentsService.getActiveProvider();

    const result = await this.prisma.$transaction(async (tx) => {
      let order: PaymentOrderSummary | null = null;
      if (!isFree) {
        const createdOrder = await tx.paymentOrder.create({
          data: {
            userId: actor.id,
            purpose: PaymentPurpose.SUBSCRIPTION,
            provider,
            providerOrderId: this.paymentsService.buildProviderOrderId(provider),
            receiptRef: this.paymentsService.buildReceiptRef('SUB'),
            amountMinor: plan.priceMinor,
            currency: plan.currency,
            status: PaymentStatus.PENDING,
            referenceType: 'SubscriptionPlan',
            referenceId: plan.id,
            expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
            metadata: {
              planCode: plan.code,
              audience: plan.audience,
              organizationId: dto.organizationId ?? null,
              collegeId: dto.collegeId ?? null,
              companyId: dto.companyId ?? null,
            },
          },
        });
        order = this.paymentsService.mapOrderSummary(createdOrder);
      }

      const periodEnd = isFree
        ? this.paymentsService.computePeriodEnd(now, plan.billingInterval)
        : null;

      const subscription = await tx.subscription.create({
        data: {
          userId: actor.id,
          planId: plan.id,
          paymentOrderId: order?.id ?? null,
          organizationId: dto.organizationId ?? null,
          collegeId: dto.collegeId ?? null,
          companyId: dto.companyId ?? null,
          status: isFree ? SubscriptionStatus.ACTIVE : SubscriptionStatus.PENDING,
          currentPeriodStart: isFree ? now : null,
          currentPeriodEnd: periodEnd,
        },
      });

      return { order, subscription };
    });

    return {
      paymentRequired: !isFree,
      order: result.order,
      subscription: {
        id: result.subscription.id,
        status: result.subscription.status,
        planCode: plan.code,
        currentPeriodStart: result.subscription.currentPeriodStart,
        currentPeriodEnd: result.subscription.currentPeriodEnd,
      },
    };
  }

  async listMySubscriptions(query: ListMySubscriptionsQueryDto, actor: AuthUser) {
    const { page, limit, status } = query;
    await this.expireOverdueSubscriptions(actor.id);

    const where: Prisma.SubscriptionWhereInput = {
      userId: actor.id,
      ...(status ? { status } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.subscription.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          plan: true,
          organization: { select: { id: true, name: true, slug: true } },
          college: { select: { id: true, name: true, slug: true } },
          company: { select: { id: true, name: true, slug: true } },
        },
      }),
      this.prisma.subscription.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async cancelSubscription(
    subscriptionId: string,
    dto: CancelSubscriptionDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const sub = await this.prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub) throw new NotFoundException('Subscription not found.');

    if (sub.userId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only cancel your own subscription.');
    }

    if (
      sub.status === SubscriptionStatus.CANCELLED ||
      sub.status === SubscriptionStatus.EXPIRED
    ) {
      throw new BadRequestException(`Subscription is already ${sub.status}.`);
    }

    const cancelAtPeriodEnd = dto.cancelAtPeriodEnd ?? true;
    const now = new Date();

    const updated = await this.prisma.subscription.update({
      where: { id: subscriptionId },
      data:
        sub.status === SubscriptionStatus.PENDING || !cancelAtPeriodEnd
          ? {
              status: SubscriptionStatus.CANCELLED,
              cancelAtPeriodEnd: false,
              cancelledAt: now,
            }
          : {
              cancelAtPeriodEnd: true,
              cancelledAt: now,
            },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'SUBSCRIPTION_CANCELLED',
      entityType: 'Subscription',
      entityId: subscriptionId,
      metadata: { cancelAtPeriodEnd, newStatus: updated.status },
      ipAddress,
    });

    return updated;
  }

  async getEntitlements(
    query: EntitlementsQueryDto,
    actor: AuthUser,
  ): Promise<EntitlementsResult> {
    await this.expireOverdueSubscriptions();
    const now = new Date();

    const where: Prisma.SubscriptionWhereInput = {
      status: SubscriptionStatus.ACTIVE,
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
    };

    if (query.organizationId) {
      await this.assertCanViewScopeEntitlements('ORGANIZATION', query.organizationId, actor);
      where.organizationId = query.organizationId;
    } else if (query.collegeId) {
      await this.assertCanViewScopeEntitlements('COLLEGE', query.collegeId, actor);
      where.collegeId = query.collegeId;
    } else if (query.companyId) {
      await this.assertCanViewScopeEntitlements('COMPANY', query.companyId, actor);
      where.companyId = query.companyId;
    } else {
      where.userId = actor.id;
      where.organizationId = null;
      where.collegeId = null;
      where.companyId = null;
    }

    const activeSubs = await this.prisma.subscription.findMany({
      where,
      include: { plan: { select: { code: true, features: true } } },
    });

    const mergedFeatures: Record<string, unknown> = {};
    for (const sub of activeSubs) {
      if (sub.plan.features && typeof sub.plan.features === 'object' && !Array.isArray(sub.plan.features)) {
        Object.assign(mergedFeatures, sub.plan.features);
      }
    }

    return {
      hasActiveSubscription: activeSubs.length > 0,
      activePlanCodes: activeSubs.map((s) => s.plan.code),
      features: mergedFeatures,
    };
  }

  // ==================== HELPERS ====================

  private async expireOverdueSubscriptions(userId?: string) {
    await this.prisma.subscription.updateMany({
      where: {
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: { lt: new Date() },
        ...(userId ? { userId } : {}),
      },
      data: { status: SubscriptionStatus.EXPIRED },
    });
  }

  private async validateSubscriptionScope(
    audience: PlanAudience,
    dto: CheckoutSubscriptionDto,
    actor: AuthUser,
  ) {
    const isSuper = this.isSuperAdmin(actor);

    if (audience === PlanAudience.ORGANIZATION) {
      if (!dto.organizationId) {
        throw new BadRequestException('organizationId is required for ORGANIZATION plans.');
      }
      const org = await this.prisma.organization.findUnique({
        where: { id: dto.organizationId },
        select: { id: true },
      });
      if (!org) throw new BadRequestException('Organization not found.');

      const isOrgAdmin = actor.roles.some(
        (r) =>
          r.role === RoleType.ORG_ADMIN &&
          r.scopeType === ScopeType.ORGANIZATION &&
          r.scopeId === dto.organizationId,
      );
      if (!isSuper && !isOrgAdmin) {
        throw new ForbiddenException('Only ORG_ADMIN or Super Admin can subscribe this organization.');
      }
      return;
    }

    if (audience === PlanAudience.COLLEGE) {
      if (!dto.collegeId) {
        throw new BadRequestException('collegeId is required for COLLEGE plans.');
      }
      const college = await this.prisma.college.findUnique({
        where: { id: dto.collegeId },
        select: { id: true, organizationId: true },
      });
      if (!college) throw new BadRequestException('College not found.');

      const isCollegeAdmin = actor.roles.some(
        (r) =>
          r.role === RoleType.COLLEGE_ADMIN &&
          r.scopeType === ScopeType.COLLEGE &&
          r.scopeId === dto.collegeId,
      );
      const isParentOrgAdmin = Boolean(
        college.organizationId &&
          actor.roles.some(
            (r) =>
              r.role === RoleType.ORG_ADMIN &&
              r.scopeType === ScopeType.ORGANIZATION &&
              r.scopeId === college.organizationId,
          ),
      );
      if (!isSuper && !isCollegeAdmin && !isParentOrgAdmin) {
        throw new ForbiddenException('Only COLLEGE_ADMIN, parent ORG_ADMIN, or Super Admin can subscribe this college.');
      }
      return;
    }

    if (audience === PlanAudience.RECRUITER) {
      if (!dto.companyId) {
        throw new BadRequestException('companyId is required for RECRUITER plans.');
      }
      const member = await this.prisma.companyRecruiter.findUnique({
        where: { companyId_userId: { companyId: dto.companyId, userId: actor.id } },
        select: { role: true, isActive: true },
      });
      const isCompanyManager = Boolean(
        member?.isActive &&
          (member.role === CompanyRecruiterRole.OWNER ||
            member.role === CompanyRecruiterRole.HIRING_MANAGER),
      );
      if (!isSuper && !isCompanyManager) {
        throw new ForbiddenException(
          'Only company owners or hiring managers can purchase a RECRUITER plan.',
        );
      }
    }
  }

  private mapPlan(p: {
    id: string;
    code: string;
    name: string;
    description: string | null;
    audience: PlanAudience;
    billingInterval: BillingInterval;
    priceMinor: number;
    currency: string;
    trialDays: number;
    features: Prisma.JsonValue;
    isActive: boolean;
    sortOrder: number;
  }): SubscriptionPlanView {
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      audience: p.audience,
      billingInterval: p.billingInterval,
      priceMinor: p.priceMinor,
      currency: p.currency,
      trialDays: p.trialDays,
      features: p.features,
      isActive: p.isActive,
      sortOrder: p.sortOrder,
    };
  }

  private async assertCanViewScopeEntitlements(
    scope: 'ORGANIZATION' | 'COLLEGE' | 'COMPANY',
    scopeId: string,
    actor: AuthUser,
  ) {
    if (this.isSuperAdmin(actor)) return;

    if (scope === 'ORGANIZATION') {
      const ok = actor.roles.some(
        (r) =>
          r.role === RoleType.ORG_ADMIN &&
          r.scopeType === ScopeType.ORGANIZATION &&
          r.scopeId === scopeId,
      );
      if (!ok) {
        throw new ForbiddenException('You do not have access to this organization subscription.');
      }
      return;
    }

    if (scope === 'COLLEGE') {
      const isCollegeAdmin = actor.roles.some(
        (r) =>
          (r.role === RoleType.COLLEGE_ADMIN || r.role === RoleType.MODERATOR) &&
          r.scopeType === ScopeType.COLLEGE &&
          r.scopeId === scopeId,
      );
      if (isCollegeAdmin) return;
      const college = await this.prisma.college.findUnique({
        where: { id: scopeId },
        select: { organizationId: true },
      });
      const isParentOrgAdmin = Boolean(
        college?.organizationId &&
          actor.roles.some(
            (r) =>
              r.role === RoleType.ORG_ADMIN &&
              r.scopeType === ScopeType.ORGANIZATION &&
              r.scopeId === college.organizationId,
          ),
      );
      if (!isParentOrgAdmin) {
        throw new ForbiddenException('You do not have access to this college subscription.');
      }
      return;
    }

    const member = await this.prisma.companyRecruiter.findUnique({
      where: { companyId_userId: { companyId: scopeId, userId: actor.id } },
      select: { isActive: true },
    });
    if (!member?.isActive) {
      throw new ForbiddenException('You do not have access to this company subscription.');
    }
  }

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }
}

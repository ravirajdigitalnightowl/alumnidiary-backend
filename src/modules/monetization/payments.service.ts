import crypto from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AdCampaignStatus,
  BillingInterval,
  NotificationType,
  PaymentProvider,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  RegistrationStatus,
  RoleType,
  ScopeType,
  SubscriptionStatus,
  TicketStatus,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  ListPaymentOrdersQueryDto,
  MockCompletePaymentDto,
  RefundPaymentOrderDto,
} from './dto/payment.dto.js';

export interface PaymentOrderSummary {
  id: string;
  userId: string;
  purpose: PaymentPurpose;
  provider: PaymentProvider;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  receiptRef: string;
  amountMinor: number;
  refundedMinor: number;
  currency: string;
  status: PaymentStatus;
  referenceType: string | null;
  referenceId: string | null;
  failureReason: string | null;
  refundReason: string | null;
  paidAt: Date | null;
  refundedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RevenueSummary {
  totalCollectedMinor: number;
  totalRefundedMinor: number;
  netRevenueMinor: number;
  paidOrderCount: number;
  refundedOrderCount: number;
  byPurpose: {
    purpose: PaymentPurpose;
    collectedMinor: number;
    refundedMinor: number;
    orderCount: number;
  }[];
  provider: PaymentProvider;
}

export interface WebhookResult {
  received: boolean;
  duplicate?: boolean;
  ignored?: boolean;
  orderId?: string;
  status?: PaymentStatus;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly paymentDriver: PaymentProvider;
  private readonly webhookSecret: string | undefined;
  private readonly isProd: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
  ) {
    this.isProd = this.configService.get<string>('NODE_ENV') === 'production';
    const rawDriver = this.configService.get<string>('PAYMENT_DRIVER', 'mock').toLowerCase();
    this.paymentDriver =
      rawDriver === 'razorpay' ? PaymentProvider.RAZORPAY : PaymentProvider.MOCK;
    this.webhookSecret = this.configService.get<string>('PAYMENT_WEBHOOK_SECRET');
  }

  getActiveProvider(): PaymentProvider {
    return this.paymentDriver;
  }

  buildReceiptRef(prefix: string): string {
    return `${prefix}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  }

  buildProviderOrderId(provider: PaymentProvider): string {
    if (provider === PaymentProvider.MOCK) {
      return `mock_order_${crypto.randomBytes(8).toString('hex')}`;
    }
    return `pending_${crypto.randomBytes(8).toString('hex')}`;
  }

  // ==================== READ ORDERS ====================

  async listMyOrders(
    query: ListPaymentOrdersQueryDto,
    actor: AuthUser,
  ): Promise<{
    items: PaymentOrderSummary[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const { page, limit, purpose, status } = query;
    const where: Prisma.PaymentOrderWhereInput = {
      userId: actor.id,
      ...(purpose ? { purpose } : {}),
      ...(status ? { status } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.paymentOrder.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.paymentOrder.count({ where }),
    ]);

    return {
      items: rows.map((r) => this.mapOrderSummary(r)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getOrderById(orderId: string, actor: AuthUser): Promise<PaymentOrderSummary> {
    const order = await this.prisma.paymentOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Payment order not found.');

    if (order.userId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You do not have access to this payment order.');
    }

    return this.mapOrderSummary(order);
  }

  async getRevenueSummary(): Promise<RevenueSummary> {
    const grouped = await this.prisma.paymentOrder.groupBy({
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
    });

    const refundedCount = await this.prisma.paymentOrder.count({
      where: { status: PaymentStatus.REFUNDED },
    });

    let totalCollectedMinor = 0;
    let totalRefundedMinor = 0;
    let paidOrderCount = 0;

    const byPurpose = grouped.map((row) => {
      const collected = row._sum.amountMinor ?? 0;
      const refunded = row._sum.refundedMinor ?? 0;
      totalCollectedMinor += collected;
      totalRefundedMinor += refunded;
      paidOrderCount += row._count._all;
      return {
        purpose: row.purpose,
        collectedMinor: collected,
        refundedMinor: refunded,
        orderCount: row._count._all,
      };
    });

    return {
      totalCollectedMinor,
      totalRefundedMinor,
      netRevenueMinor: Math.max(0, totalCollectedMinor - totalRefundedMinor),
      paidOrderCount,
      refundedOrderCount: refundedCount,
      byPurpose,
      provider: this.paymentDriver,
    };
  }

  // ==================== DEV MOCK COMPLETION (STRICTLY NON-PROD) ====================

  async mockCompleteOrder(
    orderId: string,
    dto: MockCompletePaymentDto,
    actor: AuthUser,
    ipAddress?: string,
  ): Promise<PaymentOrderSummary> {
    if (this.isProd || this.paymentDriver !== PaymentProvider.MOCK) {
      throw new ForbiddenException(
        'Mock payment completion is disabled when PAYMENT_DRIVER is not mock or in production.',
      );
    }

    const order = await this.prisma.paymentOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Payment order not found.');

    if (order.userId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only complete your own mock payment orders.');
    }

    if (order.provider !== PaymentProvider.MOCK) {
      throw new BadRequestException('Order was not created with the MOCK provider.');
    }

    const outcome = dto.outcome ?? 'PAID';
    const mockPaymentId = `mock_pay_${crypto.randomBytes(6).toString('hex')}`;

    let result: PaymentOrderSummary;
    if (outcome === 'PAID') {
      const fulfilled = await this.fulfillOrderPaid(order.id, mockPaymentId);
      result = this.mapOrderSummary(fulfilled.order);
      if (fulfilled.newlyFulfilled) {
        this.emitFulfillmentNotification(fulfilled.order);
      }
    } else {
      const failed = await this.markOrderFailed(
        order.id,
        dto.failureReason?.trim() || 'Mock payment marked failed.',
      );
      result = this.mapOrderSummary(failed);
    }

    await this.auditService.log({
      actorUserId: actor.id,
      action: `PAYMENT_MOCK_${outcome}`,
      entityType: 'PaymentOrder',
      entityId: order.id,
      metadata: { purpose: order.purpose, amountMinor: order.amountMinor, outcome },
      ipAddress,
    });

    return result;
  }

  // ==================== IDEMPOTENT WEBHOOK HANDLER ====================

  async handleWebhook(
    providerParam: string,
    rawBody: Buffer | undefined,
    body: Record<string, unknown>,
    signatureHeader: string | undefined,
    eventIdHeader: string | undefined,
  ): Promise<WebhookResult> {
    const providerKey = providerParam.trim().toLowerCase();
    if (providerKey !== 'razorpay') {
      throw new BadRequestException(`Unsupported webhook provider: ${providerParam}`);
    }

    if (!this.webhookSecret) {
      throw new ForbiddenException(
        'PAYMENT_WEBHOOK_SECRET is not configured. Rejecting webhook request.',
      );
    }

    const bodyBytes = rawBody ?? Buffer.from(JSON.stringify(body ?? {}));
    if (!signatureHeader) {
      throw new UnauthorizedException('Missing webhook signature header.');
    }

    const expectedHex = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(bodyBytes)
      .digest('hex');
    const normalizedSig = signatureHeader.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(normalizedSig)) {
      throw new UnauthorizedException('Invalid webhook signature format.');
    }
    const sigBuf = Buffer.from(normalizedSig, 'hex');
    const expBuf = Buffer.from(expectedHex, 'hex');

    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      throw new UnauthorizedException('Invalid webhook signature.');
    }

    const providerEventId =
      eventIdHeader?.trim() ||
      crypto.createHash('sha256').update(bodyBytes).digest('hex');
    const eventType = String(body?.event ?? 'unknown');

    // Deduplicate event atomically via unique constraint
    try {
      await this.prisma.paymentWebhookEvent.create({
        data: {
          provider: PaymentProvider.RAZORPAY,
          providerEventId,
          eventType,
          payload: (body ?? {}) as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return { received: true, duplicate: true };
      }
      throw err;
    }

    const payloadObj = (body?.payload ?? {}) as Record<string, unknown>;
    const paymentEntity = (
      (payloadObj.payment as Record<string, unknown> | undefined)?.entity ?? {}
    ) as Record<string, unknown>;
    const orderEntity = (
      (payloadObj.order as Record<string, unknown> | undefined)?.entity ?? {}
    ) as Record<string, unknown>;

    const providerOrderId =
      (paymentEntity.order_id as string | undefined) ||
      (orderEntity.id as string | undefined);
    const providerPaymentId = paymentEntity.id as string | undefined;

    if (!providerOrderId) {
      this.logger.warn(`Webhook ${providerEventId} (${eventType}) missing order_id.`);
      return { received: true, ignored: true };
    }

    const order = await this.prisma.paymentOrder.findUnique({
      where: { providerOrderId },
    });
    if (!order) {
      this.logger.warn(`Webhook ${providerEventId}: order not found (${providerOrderId}).`);
      return { received: true, ignored: true };
    }

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const fulfilled = await this.fulfillOrderPaid(order.id, providerPaymentId ?? null);
      if (fulfilled.newlyFulfilled) {
        this.emitFulfillmentNotification(fulfilled.order);
      }
      return { received: true, orderId: order.id, status: fulfilled.order.status };
    }

    if (eventType === 'payment.failed') {
      const errDesc = String(paymentEntity.error_description ?? 'Payment failed at gateway.');
      const failed = await this.markOrderFailed(order.id, errDesc);
      return { received: true, orderId: order.id, status: failed.status };
    }

    return { received: true, ignored: true, orderId: order.id, status: order.status };
  }

  // ==================== REFUNDS (ADMIN / ORGANIZER) ====================

  async refundOrder(
    orderId: string,
    dto: RefundPaymentOrderDto,
    actor: AuthUser,
    ipAddress?: string,
  ): Promise<PaymentOrderSummary> {
    const order = await this.prisma.paymentOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Payment order not found.');

    await this.assertCanRefundOrder(order, actor);

    if (
      order.status !== PaymentStatus.PAID &&
      order.status !== PaymentStatus.PARTIALLY_REFUNDED
    ) {
      throw new BadRequestException(`Cannot refund an order with status ${order.status}.`);
    }

    const remainingMinor = order.amountMinor - order.refundedMinor;
    const refundAmount = dto.amountMinor ?? remainingMinor;
    if (refundAmount <= 0 || refundAmount > remainingMinor) {
      throw new BadRequestException(
        `Invalid refund amount. Maximum refundable is ${remainingMinor}.`,
      );
    }

    const nextRefundedTotal = order.refundedMinor + refundAmount;
    const isFullRefund = nextRefundedTotal >= order.amountMinor;
    const nextStatus = isFullRefund
      ? PaymentStatus.REFUNDED
      : PaymentStatus.PARTIALLY_REFUNDED;

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentOrder.updateMany({
        where: {
          id: order.id,
          status: { in: [PaymentStatus.PAID, PaymentStatus.PARTIALLY_REFUNDED] },
          refundedMinor: order.refundedMinor,
        },
        data: {
          refundedMinor: nextRefundedTotal,
          status: nextStatus,
          refundReason: dto.reason.trim(),
          refundedAt: new Date(),
        },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('Order refund conflicted with a concurrent update.');
      }

      if (isFullRefund) {
        await this.revertFulfillmentTx(tx, order);
      }

      return tx.paymentOrder.findUniqueOrThrow({ where: { id: order.id } });
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: isFullRefund ? 'PAYMENT_REFUNDED_FULL' : 'PAYMENT_REFUNDED_PARTIAL',
      entityType: 'PaymentOrder',
      entityId: order.id,
      metadata: {
        purpose: order.purpose,
        refundAmount,
        refundedTotal: nextRefundedTotal,
        reason: dto.reason.trim(),
      },
      ipAddress,
    });

    void this.notificationsService
      .enqueueInApp({
        userId: order.userId,
        type: NotificationType.SYSTEM,
        title: isFullRefund ? 'Payment refunded' : 'Partial refund processed',
        body: `Refund of ${(refundAmount / 100).toFixed(2)} ${order.currency} for order ${order.receiptRef}: ${dto.reason.trim()}`,
        data: { orderId: order.id, purpose: order.purpose, refundAmount },
      })
      .catch(() => undefined);

    return this.mapOrderSummary(updatedOrder);
  }

  // ==================== EXACT-ONCE FULFILLMENT ENGINE ====================

  async fulfillOrderPaid(orderId: string, providerPaymentId: string | null) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const claimed = await tx.paymentOrder.updateMany({
        where: { id: orderId, status: PaymentStatus.PENDING },
        data: {
          status: PaymentStatus.PAID,
          providerPaymentId,
          paidAt: now,
          failureReason: null,
        },
      });

      const order = await tx.paymentOrder.findUniqueOrThrow({ where: { id: orderId } });
      if (claimed.count === 0) {
        return { order, newlyFulfilled: false };
      }

      if (order.purpose === PaymentPurpose.EVENT_TICKET) {
        await this.fulfillEventTicketsTx(tx, order, now);
      } else if (order.purpose === PaymentPurpose.SUBSCRIPTION) {
        await this.fulfillSubscriptionTx(tx, order, now);
      } else if (order.purpose === PaymentPurpose.AD_CAMPAIGN) {
        await this.fulfillAdCampaignTx(tx, order, now);
      }

      return { order, newlyFulfilled: true };
    });
  }

  async markOrderFailed(orderId: string, failureReason: string) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentOrder.updateMany({
        where: { id: orderId, status: PaymentStatus.PENDING },
        data: {
          status: PaymentStatus.FAILED,
          failureReason,
        },
      });

      const order = await tx.paymentOrder.findUniqueOrThrow({ where: { id: orderId } });
      if (claimed.count === 0) {
        return order;
      }

      if (order.purpose === PaymentPurpose.EVENT_TICKET) {
        await this.releaseTicketsForOrderTx(tx, order.id, TicketStatus.CANCELLED);
      } else if (order.purpose === PaymentPurpose.SUBSCRIPTION) {
        await tx.subscription.updateMany({
          where: { paymentOrderId: order.id, status: SubscriptionStatus.PENDING },
          data: { status: SubscriptionStatus.CANCELLED, cancelledAt: new Date() },
        });
      } else if (order.purpose === PaymentPurpose.AD_CAMPAIGN) {
        await tx.adCampaign.updateMany({
          where: { paymentOrderId: order.id, status: AdCampaignStatus.PENDING_PAYMENT },
          data: { status: AdCampaignStatus.DRAFT },
        });
      }

      return order;
    });
  }

  private async fulfillEventTicketsTx(
    tx: Prisma.TransactionClient,
    order: { id: string; userId: string; referenceId: string | null },
    now: Date,
  ) {
    const tickets = await tx.eventTicket.findMany({
      where: { paymentOrderId: order.id, status: TicketStatus.RESERVED },
      select: { id: true, eventId: true },
    });
    if (tickets.length === 0) return;

    const eventId = tickets[0].eventId;
    const registration = await tx.eventRegistration.upsert({
      where: { eventId_userId: { eventId, userId: order.userId } },
      create: {
        eventId,
        userId: order.userId,
        status: RegistrationStatus.REGISTERED,
      },
      update: {
        status: RegistrationStatus.REGISTERED,
      },
    });

    await tx.eventTicket.updateMany({
      where: { paymentOrderId: order.id, status: TicketStatus.RESERVED },
      data: {
        status: TicketStatus.ISSUED,
        issuedAt: now,
        reservedUntil: null,
        registrationId: registration.id,
      },
    });
  }

  private async fulfillSubscriptionTx(
    tx: Prisma.TransactionClient,
    order: { id: string },
    now: Date,
  ) {
    const sub = await tx.subscription.findUnique({
      where: { paymentOrderId: order.id },
      include: { plan: true },
    });
    if (!sub) return;

    const periodEnd = this.computePeriodEnd(now, sub.plan.billingInterval);
    await tx.subscription.update({
      where: { id: sub.id },
      data: {
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: false,
      },
    });
  }

  private async fulfillAdCampaignTx(
    tx: Prisma.TransactionClient,
    order: { id: string },
    now: Date,
  ) {
    await tx.adCampaign.updateMany({
      where: { paymentOrderId: order.id, status: AdCampaignStatus.PENDING_PAYMENT },
      data: {
        status: AdCampaignStatus.PENDING_REVIEW,
        paidAt: now,
      },
    });
  }

  private async revertFulfillmentTx(
    tx: Prisma.TransactionClient,
    order: { id: string; userId: string; purpose: PaymentPurpose },
  ) {
    if (order.purpose === PaymentPurpose.EVENT_TICKET) {
      const tickets = await tx.eventTicket.findMany({
        where: {
          paymentOrderId: order.id,
          status: { in: [TicketStatus.RESERVED, TicketStatus.ISSUED] },
        },
        select: { eventId: true },
      });

      await this.releaseTicketsForOrderTx(tx, order.id, TicketStatus.REFUNDED);

      if (tickets.length > 0) {
        const eventId = tickets[0].eventId;
        const remaining = await tx.eventTicket.count({
          where: {
            eventId,
            userId: order.userId,
            status: { in: [TicketStatus.ISSUED, TicketStatus.CHECKED_IN] },
          },
        });
        if (remaining === 0) {
          const cancelledReg = await tx.eventRegistration.updateMany({
            where: {
              eventId,
              userId: order.userId,
              status: RegistrationStatus.REGISTERED,
            },
            data: { status: RegistrationStatus.CANCELLED },
          });
          if (cancelledReg.count > 0) {
            const nextWaitlisted = await tx.eventRegistration.findFirst({
              where: { eventId, status: RegistrationStatus.WAITLISTED },
              orderBy: { createdAt: 'asc' },
              select: { id: true },
            });
            if (nextWaitlisted) {
              await tx.eventRegistration.update({
                where: { id: nextWaitlisted.id },
                data: { status: RegistrationStatus.REGISTERED },
              });
            }
          }
        }
      }
    } else if (order.purpose === PaymentPurpose.SUBSCRIPTION) {
      await tx.subscription.updateMany({
        where: { paymentOrderId: order.id },
        data: {
          status: SubscriptionStatus.CANCELLED,
          cancelledAt: new Date(),
        },
      });
    } else if (order.purpose === PaymentPurpose.AD_CAMPAIGN) {
      await tx.adCampaign.updateMany({
        where: {
          paymentOrderId: order.id,
          status: { in: [AdCampaignStatus.PENDING_REVIEW, AdCampaignStatus.ACTIVE, AdCampaignStatus.PAUSED] },
        },
        data: {
          status: AdCampaignStatus.COMPLETED,
        },
      });
    }
  }

  private async releaseTicketsForOrderTx(
    tx: Prisma.TransactionClient,
    orderId: string,
    targetStatus: TicketStatus,
  ) {
    const tickets = await tx.eventTicket.findMany({
      where: {
        paymentOrderId: orderId,
        status: { in: [TicketStatus.RESERVED, TicketStatus.ISSUED] },
      },
      select: { id: true, tierId: true },
    });
    if (tickets.length === 0) return;

    const tierCounts = new Map<string, number>();
    for (const t of tickets) {
      tierCounts.set(t.tierId, (tierCounts.get(t.tierId) ?? 0) + 1);
    }

    await tx.eventTicket.updateMany({
      where: { id: { in: tickets.map((t) => t.id) } },
      data: {
        status: targetStatus,
        cancelledAt: new Date(),
        reservedUntil: null,
      },
    });

    for (const [tierId, qty] of tierCounts.entries()) {
      await tx.$executeRaw`
        UPDATE event_ticket_tiers
        SET "soldCount" = GREATEST("soldCount" - ${qty}, 0)
        WHERE id = ${tierId}::uuid
      `;
    }
  }

  computePeriodEnd(start: Date, interval: BillingInterval): Date | null {
    if (interval === BillingInterval.LIFETIME) return null;
    const end = new Date(start.getTime());
    if (interval === BillingInterval.MONTHLY) {
      end.setUTCMonth(end.getUTCMonth() + 1);
    } else if (interval === BillingInterval.YEARLY) {
      end.setUTCFullYear(end.getUTCFullYear() + 1);
    }
    return end;
  }

  private async assertCanRefundOrder(
    order: { purpose: PaymentPurpose; referenceId: string | null },
    actor: AuthUser,
  ) {
    if (this.isSuperAdmin(actor)) return;

    if (order.purpose === PaymentPurpose.EVENT_TICKET && order.referenceId) {
      const event = await this.prisma.event.findUnique({
        where: { id: order.referenceId },
        include: { targets: { select: { collegeId: true } } },
      });
      if (event) {
        if (event.organizerUserId === actor.id) return;
        const orgIds = actor.roles
          .filter((r) => r.role === RoleType.ORG_ADMIN && r.scopeType === ScopeType.ORGANIZATION && r.scopeId)
          .map((r) => r.scopeId as string);
        const collegeIds = actor.roles
          .filter((r) => r.role === RoleType.COLLEGE_ADMIN && r.scopeType === ScopeType.COLLEGE && r.scopeId)
          .map((r) => r.scopeId as string);

        if (
          event.visibilityScope === VisibilityScope.ORGANIZATION &&
          event.organizationId &&
          orgIds.includes(event.organizationId)
        ) {
          return;
        }
        if (
          event.visibilityScope === VisibilityScope.SELECTED_COLLEGES &&
          event.targets.some((t) => collegeIds.includes(t.collegeId))
        ) {
          return;
        }
      }
    }

    throw new ForbiddenException('You do not have permission to refund this payment order.');
  }

  private emitFulfillmentNotification(order: {
    id: string;
    userId: string;
    purpose: PaymentPurpose;
    receiptRef: string;
    amountMinor: number;
    currency: string;
  }) {
    const titleMap: Record<PaymentPurpose, string> = {
      [PaymentPurpose.EVENT_TICKET]: 'Event tickets issued',
      [PaymentPurpose.SUBSCRIPTION]: 'Subscription activated',
      [PaymentPurpose.AD_CAMPAIGN]: 'Ad payment received (pending review)',
    };
    const bodyMap: Record<PaymentPurpose, string> = {
      [PaymentPurpose.EVENT_TICKET]: `Payment ${order.receiptRef} confirmed. Your QR pass is ready in My Tickets.`,
      [PaymentPurpose.SUBSCRIPTION]: `Payment ${order.receiptRef} confirmed. Your plan benefits are now active.`,
      [PaymentPurpose.AD_CAMPAIGN]: `Payment ${order.receiptRef} confirmed. Your campaign is queued for review.`,
    };

    void this.notificationsService
      .enqueueInApp({
        userId: order.userId,
        type:
          order.purpose === PaymentPurpose.EVENT_TICKET
            ? NotificationType.EVENT_REGISTRATION
            : NotificationType.SYSTEM,
        title: titleMap[order.purpose],
        body: bodyMap[order.purpose],
        data: { orderId: order.id, purpose: order.purpose, receiptRef: order.receiptRef },
      })
      .catch(() => undefined);
  }

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }

  mapOrderSummary(order: {
    id: string;
    userId: string;
    purpose: PaymentPurpose;
    provider: PaymentProvider;
    providerOrderId: string | null;
    providerPaymentId: string | null;
    receiptRef: string;
    amountMinor: number;
    refundedMinor: number;
    currency: string;
    status: PaymentStatus;
    referenceType: string | null;
    referenceId: string | null;
    failureReason: string | null;
    refundReason: string | null;
    paidAt: Date | null;
    refundedAt: Date | null;
    expiresAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }): PaymentOrderSummary {
    return {
      id: order.id,
      userId: order.userId,
      purpose: order.purpose,
      provider: order.provider,
      providerOrderId: order.providerOrderId,
      providerPaymentId: order.providerPaymentId,
      receiptRef: order.receiptRef,
      amountMinor: order.amountMinor,
      refundedMinor: order.refundedMinor,
      currency: order.currency,
      status: order.status,
      referenceType: order.referenceType,
      referenceId: order.referenceId,
      failureReason: order.failureReason,
      refundReason: order.refundReason,
      paidAt: order.paidAt,
      refundedAt: order.refundedAt,
      expiresAt: order.expiresAt,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
  }
}

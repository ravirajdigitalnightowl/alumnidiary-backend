import crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EventStatus,
  NotificationType,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  RegistrationStatus,
  RoleType,
  ScopeType,
  TicketStatus,
  VerificationStatus,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PaymentsService, type PaymentOrderSummary } from './payments.service.js';
import {
  CheckInTicketDto,
  CreateTicketTierDto,
  ListEventTicketsQueryDto,
  ListMyTicketsQueryDto,
  PurchaseTicketsDto,
  UpdateTicketTierDto,
} from './dto/ticketing.dto.js';

const RESERVATION_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface TicketTierView {
  id: string;
  eventId: string;
  name: string;
  description: string | null;
  priceMinor: number;
  currency: string;
  quantity: number | null;
  soldCount: number;
  remaining: number | null;
  maxPerUser: number;
  salesStartAt: Date | null;
  salesEndAt: Date | null;
  isActive: boolean;
  sortOrder: number;
}

export interface MyTicketView {
  id: string;
  ticketCode: string;
  qrToken: string | null;
  status: TicketStatus;
  unitPriceMinor: number;
  currency: string;
  reservedUntil: Date | null;
  issuedAt: Date | null;
  checkedInAt: Date | null;
  tier: { id: string; name: string };
  event: {
    id: string;
    title: string;
    venue: string | null;
    startDatetime: Date;
    endDatetime: Date;
    status: EventStatus;
  };
  paymentOrderId: string | null;
}

export interface PurchaseTicketsResult {
  paymentRequired: boolean;
  order: PaymentOrderSummary | null;
  tickets: {
    id: string;
    ticketCode: string;
    qrToken: string | null;
    status: TicketStatus;
    reservedUntil: Date | null;
  }[];
  message: string;
}

export interface CheckInResult {
  checkedIn: boolean;
  ticketId: string;
  ticketCode: string;
  attendee: { id: string; fullName: string };
  tierName: string;
  checkedInAt: Date;
}

@Injectable()
export class TicketingService {
  private readonly qrSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly paymentsService: PaymentsService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly systemConfig: SystemConfigService,
  ) {
    this.qrSecret =
      this.configService.get<string>('QR_TICKET_HMAC_SECRET') ||
      this.configService.getOrThrow<string>('JWT_ACCESS_SECRET');
  }

  // ==================== TIER MANAGEMENT ====================

  async createTier(eventId: string, dto: CreateTicketTierDto, actor: AuthUser, ipAddress?: string) {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!event) throw new NotFoundException('Event not found.');

    await this.assertCanManageEvent(event, actor);

    const salesStartAt = dto.salesStartAt ? new Date(dto.salesStartAt) : null;
    const salesEndAt = dto.salesEndAt ? new Date(dto.salesEndAt) : null;
    if (salesStartAt && salesEndAt && salesEndAt <= salesStartAt) {
      throw new BadRequestException('salesEndAt must be after salesStartAt.');
    }

    const tier = await this.prisma.$transaction(async (tx) => {
      const created = await tx.eventTicketTier.create({
        data: {
          eventId,
          name: dto.name.trim(),
          description: dto.description?.trim() ?? null,
          priceMinor: dto.priceMinor,
          currency: dto.currency?.trim().toUpperCase() || 'INR',
          quantity: dto.quantity ?? null,
          maxPerUser: dto.maxPerUser ?? 4,
          salesStartAt,
          salesEndAt,
          isActive: dto.isActive ?? true,
          sortOrder: dto.sortOrder ?? 0,
        },
      });

      if (dto.priceMinor > 0 && !event.isPaid) {
        await tx.event.update({ where: { id: eventId }, data: { isPaid: true } });
      }

      return created;
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'EVENT_TICKET_TIER_CREATED',
      entityType: 'EventTicketTier',
      entityId: tier.id,
      metadata: { eventId, name: tier.name, priceMinor: tier.priceMinor, quantity: tier.quantity },
      ipAddress,
    });

    return this.mapTier(tier);
  }

  async updateTier(
    eventId: string,
    tierId: string,
    dto: UpdateTicketTierDto,
    actor: AuthUser,
  ): Promise<TicketTierView> {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!event) throw new NotFoundException('Event not found.');
    await this.assertCanManageEvent(event, actor);

    const existing = await this.prisma.eventTicketTier.findFirst({
      where: { id: tierId, eventId },
    });
    if (!existing) throw new NotFoundException('Ticket tier not found for this event.');

    if (dto.quantity !== undefined && dto.quantity !== null && dto.quantity < existing.soldCount) {
      throw new BadRequestException(
        `Quantity cannot be less than already reserved/sold count (${existing.soldCount}).`,
      );
    }

    const nextStart =
      dto.salesStartAt !== undefined
        ? dto.salesStartAt
          ? new Date(dto.salesStartAt)
          : null
        : existing.salesStartAt;
    const nextEnd =
      dto.salesEndAt !== undefined
        ? dto.salesEndAt
          ? new Date(dto.salesEndAt)
          : null
        : existing.salesEndAt;
    if (nextStart && nextEnd && nextEnd <= nextStart) {
      throw new BadRequestException('salesEndAt must be after salesStartAt.');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.eventTicketTier.update({
        where: { id: tierId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description?.trim() ?? null } : {}),
          ...(dto.priceMinor !== undefined ? { priceMinor: dto.priceMinor } : {}),
          ...(dto.quantity !== undefined ? { quantity: dto.quantity } : {}),
          ...(dto.maxPerUser !== undefined ? { maxPerUser: dto.maxPerUser } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
          salesStartAt: nextStart,
          salesEndAt: nextEnd,
        },
      });

      const paidCount = await tx.eventTicketTier.count({
        where: { eventId, isActive: true, priceMinor: { gt: 0 } },
      });
      await tx.event.update({ where: { id: eventId }, data: { isPaid: paidCount > 0 } });

      return saved;
    });

    return this.mapTier(updated);
  }

  async listEventTiers(eventId: string, viewer: AuthUser | null): Promise<TicketTierView[]> {
    await this.systemConfig.assertPublicAccess('events', viewer, 'Events');

    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!event) throw new NotFoundException('Event not found.');

    const canManage = viewer ? await this.canManageEvent(event, viewer) : false;
    if (!canManage) {
      await this.assertCanViewEvent(event, viewer);
    }

    const tiers = await this.prisma.eventTicketTier.findMany({
      where: { eventId, ...(canManage ? {} : { isActive: true }) },
      orderBy: [{ sortOrder: 'asc' }, { priceMinor: 'asc' }],
    });

    return tiers.map((t) => this.mapTier(t));
  }

  // ==================== PURCHASE & RESERVATION ====================

  async purchaseTickets(
    eventId: string,
    dto: PurchaseTicketsDto,
    actor: AuthUser,
  ): Promise<PurchaseTicketsResult> {
    const quantity = dto.quantity ?? 1;
    const now = new Date();

    // Release expired unpaid reservations first to keep inventory accurate without cron
    await this.releaseExpiredReservations(eventId);

    const txResult = await this.prisma.$transaction(async (tx) => {
      // Lock order: events FIRST, then event_ticket_tiers (prevents deadlocks)
      const lockedEvents = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE
      `;
      if (lockedEvents.length === 0) throw new NotFoundException('Event not found.');

      const event = await tx.event.findUniqueOrThrow({
        where: { id: eventId },
        include: { targets: { select: { collegeId: true } } },
      });

      await this.assertCanViewEvent(event, actor);

      if (event.status !== EventStatus.PUBLISHED) {
        throw new BadRequestException('Tickets are only available for published events.');
      }
      if (event.endDatetime <= now) {
        throw new BadRequestException('This event has already ended.');
      }
      if (event.registrationDeadline && event.registrationDeadline < now) {
        throw new BadRequestException('Registration deadline has passed.');
      }

      const lockedTiers = await tx.$queryRaw<
        { id: string; "soldCount": number; quantity: number | null; "isActive": boolean }[]
      >`
        SELECT id, "soldCount", quantity, "isActive"
        FROM event_ticket_tiers
        WHERE id = ${dto.tierId}::uuid AND "eventId" = ${eventId}::uuid
        FOR UPDATE
      `;
      if (lockedTiers.length === 0) {
        throw new NotFoundException('Ticket tier not found for this event.');
      }

      const tier = await tx.eventTicketTier.findUniqueOrThrow({ where: { id: dto.tierId } });
      if (!tier.isActive) {
        throw new BadRequestException('This ticket tier is currently unavailable.');
      }
      if (tier.salesStartAt && tier.salesStartAt > now) {
        throw new BadRequestException('Ticket sales for this tier have not started yet.');
      }
      if (tier.salesEndAt && tier.salesEndAt < now) {
        throw new BadRequestException('Ticket sales for this tier have ended.');
      }

      const activeOwned = await tx.eventTicket.count({
        where: {
          tierId: tier.id,
          userId: actor.id,
          status: { in: [TicketStatus.RESERVED, TicketStatus.ISSUED, TicketStatus.CHECKED_IN] },
        },
      });
      if (activeOwned + quantity > tier.maxPerUser) {
        throw new BadRequestException(
          `Limit exceeded: maximum ${tier.maxPerUser} ticket(s) per user for this tier.`,
        );
      }

      if (tier.quantity !== null && tier.soldCount + quantity > tier.quantity) {
        throw new ConflictException(
          `Only ${Math.max(0, tier.quantity - tier.soldCount)} ticket(s) left in this tier.`,
        );
      }

      if (event.capacity !== null) {
        const activeEventTickets = await tx.eventTicket.count({
          where: {
            eventId,
            status: { in: [TicketStatus.RESERVED, TicketStatus.ISSUED, TicketStatus.CHECKED_IN] },
          },
        });
        if (activeEventTickets + quantity > event.capacity) {
          throw new ConflictException('Not enough overall event capacity remaining.');
        }
      }

      await tx.eventTicketTier.update({
        where: { id: tier.id },
        data: { soldCount: { increment: quantity } },
      });

      const totalAmountMinor = tier.priceMinor * quantity;
      const isFree = totalAmountMinor === 0;
      const reservedUntil = isFree ? null : new Date(now.getTime() + RESERVATION_TTL_MS);

      let order: PaymentOrderSummary | null = null;
      if (!isFree) {
        const provider = this.paymentsService.getActiveProvider();
        const createdOrder = await tx.paymentOrder.create({
          data: {
            userId: actor.id,
            purpose: PaymentPurpose.EVENT_TICKET,
            provider,
            providerOrderId: this.paymentsService.buildProviderOrderId(provider),
            receiptRef: this.paymentsService.buildReceiptRef('TKT'),
            amountMinor: totalAmountMinor,
            currency: tier.currency,
            status: PaymentStatus.PENDING,
            referenceType: 'Event',
            referenceId: eventId,
            expiresAt: reservedUntil,
            metadata: { tierId: tier.id, tierName: tier.name, quantity },
          },
        });
        order = this.paymentsService.mapOrderSummary(createdOrder);
      }

      let registrationId: string | null = null;
      if (isFree) {
        const reg = await tx.eventRegistration.upsert({
          where: { eventId_userId: { eventId, userId: actor.id } },
          create: { eventId, userId: actor.id, status: RegistrationStatus.REGISTERED },
          update: { status: RegistrationStatus.REGISTERED },
        });
        registrationId = reg.id;
      }

      const createdTickets: {
        id: string;
        ticketCode: string;
        qrToken: string | null;
        status: TicketStatus;
        reservedUntil: Date | null;
      }[] = [];

      for (let i = 0; i < quantity; i++) {
        const ticketId = crypto.randomUUID();
        const ticketCode = `AD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const qrSig = this.signQrPayload(ticketId, eventId, actor.id, ticketCode);
        const qrHash = this.sha256(qrSig);

        await tx.eventTicket.create({
          data: {
            id: ticketId,
            eventId,
            tierId: tier.id,
            userId: actor.id,
            registrationId,
            paymentOrderId: order?.id ?? null,
            ticketCode,
            qrSignatureHash: qrHash,
            unitPriceMinor: tier.priceMinor,
            currency: tier.currency,
            status: isFree ? TicketStatus.ISSUED : TicketStatus.RESERVED,
            reservedUntil,
            issuedAt: isFree ? now : null,
          },
        });

        createdTickets.push({
          id: ticketId,
          ticketCode,
          qrToken: isFree ? `${ticketCode}.${qrSig}` : null,
          status: isFree ? TicketStatus.ISSUED : TicketStatus.RESERVED,
          reservedUntil,
        });
      }

      return { isFree, order, tickets: createdTickets, eventTitle: event.title };
    });

    if (txResult.isFree) {
      void this.notificationsService
        .enqueueInApp({
          userId: actor.id,
          type: NotificationType.EVENT_REGISTRATION,
          title: 'Event ticket confirmed',
          body: `Your free pass for "${txResult.eventTitle}" is ready in My Tickets.`,
          data: { eventId },
        })
        .catch(() => undefined);
    }

    return {
      paymentRequired: !txResult.isFree,
      order: txResult.order,
      tickets: txResult.tickets,
      message: txResult.isFree
        ? 'Free ticket(s) issued immediately.'
        : 'Tickets reserved for 15 minutes. Complete payment to issue QR pass.',
    };
  }

  // ==================== TICKET LISTING & CANCELLATION ====================

  async listMyTickets(
    query: ListMyTicketsQueryDto,
    actor: AuthUser,
  ): Promise<{
    items: MyTicketView[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const { page, limit, status } = query;
    const where: Prisma.EventTicketWhereInput = {
      userId: actor.id,
      ...(status ? { status } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.eventTicket.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          tier: { select: { id: true, name: true } },
          event: {
            select: {
              id: true,
              title: true,
              venue: true,
              startDatetime: true,
              endDatetime: true,
              status: true,
            },
          },
        },
      }),
      this.prisma.eventTicket.count({ where }),
    ]);

    return {
      items: rows.map((t) => {
        const showQr = t.status === TicketStatus.ISSUED || t.status === TicketStatus.CHECKED_IN;
        const qrSig = showQr
          ? this.signQrPayload(t.id, t.eventId, t.userId, t.ticketCode)
          : null;
        return {
          id: t.id,
          ticketCode: t.ticketCode,
          qrToken: qrSig ? `${t.ticketCode}.${qrSig}` : null,
          status: t.status,
          unitPriceMinor: t.unitPriceMinor,
          currency: t.currency,
          reservedUntil: t.reservedUntil,
          issuedAt: t.issuedAt,
          checkedInAt: t.checkedInAt,
          tier: t.tier,
          event: t.event,
          paymentOrderId: t.paymentOrderId,
        };
      }),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listEventTickets(eventId: string, query: ListEventTicketsQueryDto, actor: AuthUser) {
    const { page, limit, search, status } = query;
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!event) throw new NotFoundException('Event not found.');
    await this.assertCanManageEvent(event, actor);

    const where: Prisma.EventTicketWhereInput = {
      eventId,
      ...(status ? { status } : {}),
      ...(search
        ? {
            OR: [
              { ticketCode: { contains: search.trim(), mode: 'insensitive' } },
              { user: { fullName: { contains: search.trim(), mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.eventTicket.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          tier: { select: { id: true, name: true } },
          user: { select: { id: true, fullName: true } },
        },
      }),
      this.prisma.eventTicket.count({ where }),
    ]);

    return {
      items: rows.map((t) => ({
        id: t.id,
        ticketCode: t.ticketCode,
        status: t.status,
        unitPriceMinor: t.unitPriceMinor,
        currency: t.currency,
        issuedAt: t.issuedAt,
        checkedInAt: t.checkedInAt,
        tier: t.tier,
        user: t.user,
        paymentOrderId: t.paymentOrderId,
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async cancelTicket(ticketId: string, actor: AuthUser) {
    const ticket = await this.prisma.eventTicket.findUnique({
      where: { id: ticketId },
      include: { event: { select: { id: true, startDatetime: true } } },
    });
    if (!ticket) throw new NotFoundException('Ticket not found.');
    if (ticket.userId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only cancel your own tickets.');
    }

    if (ticket.status === TicketStatus.CHECKED_IN) {
      throw new BadRequestException('Cannot cancel a ticket that has already been checked in.');
    }
    if (
      ticket.status === TicketStatus.CANCELLED ||
      ticket.status === TicketStatus.REFUNDED
    ) {
      throw new BadRequestException('Ticket is already cancelled or refunded.');
    }
    if (ticket.status === TicketStatus.ISSUED && ticket.unitPriceMinor > 0) {
      throw new BadRequestException(
        'Paid issued tickets require refund approval from the event organizer or Super Admin via /payments/orders/:id/refund.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.eventTicket.updateMany({
        where: { id: ticketId, status: ticket.status },
        data: { status: TicketStatus.CANCELLED, cancelledAt: new Date(), reservedUntil: null },
      });
      if (updated.count === 0) return;

      await tx.$executeRaw`
        UPDATE event_ticket_tiers
        SET "soldCount" = GREATEST("soldCount" - 1, 0)
        WHERE id = ${ticket.tierId}::uuid
      `;

      if (ticket.paymentOrderId) {
        const remainingReserved = await tx.eventTicket.count({
          where: { paymentOrderId: ticket.paymentOrderId, status: TicketStatus.RESERVED },
        });
        if (remainingReserved === 0) {
          await tx.paymentOrder.updateMany({
            where: { id: ticket.paymentOrderId, status: PaymentStatus.PENDING },
            data: { status: PaymentStatus.EXPIRED },
          });
        }
      }

      if (ticket.status === TicketStatus.ISSUED) {
        const remainingActive = await tx.eventTicket.count({
          where: {
            eventId: ticket.eventId,
            userId: ticket.userId,
            status: { in: [TicketStatus.ISSUED, TicketStatus.CHECKED_IN] },
          },
        });
        if (remainingActive === 0) {
          const cancelledReg = await tx.eventRegistration.updateMany({
            where: {
              eventId: ticket.eventId,
              userId: ticket.userId,
              status: RegistrationStatus.REGISTERED,
            },
            data: { status: RegistrationStatus.CANCELLED },
          });
          if (cancelledReg.count > 0) {
            const nextWaitlisted = await tx.eventRegistration.findFirst({
              where: { eventId: ticket.eventId, status: RegistrationStatus.WAITLISTED },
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
    });

    return { cancelled: true, ticketId };
  }

  // ==================== QR CHECK-IN ====================

  async checkInTicket(
    eventId: string,
    dto: CheckInTicketDto,
    actor: AuthUser,
    ipAddress?: string,
  ): Promise<CheckInResult> {
    if (!dto.qrToken && !dto.ticketCode) {
      throw new BadRequestException('Provide either qrToken or ticketCode to check in.');
    }

    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });
    if (!event) throw new NotFoundException('Event not found.');
    await this.assertCanManageEvent(event, actor);

    let parsedCode: string;
    let scannedSig: string | null = null;

    if (dto.qrToken) {
      const parts = dto.qrToken.trim().split('.');
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new BadRequestException('Malformed QR token format.');
      }
      parsedCode = parts[0].toUpperCase();
      scannedSig = parts[1].toLowerCase();
    } else {
      parsedCode = dto.ticketCode!.trim().toUpperCase();
    }

    const ticket = await this.prisma.eventTicket.findUnique({
      where: { ticketCode: parsedCode },
      include: {
        user: { select: { id: true, fullName: true } },
        tier: { select: { name: true } },
      },
    });

    if (!ticket || ticket.eventId !== eventId) {
      throw new NotFoundException('Ticket not found for this event.');
    }

    if (scannedSig) {
      if (!/^[0-9a-f]{32}$/.test(scannedSig)) {
        throw new ForbiddenException('Invalid or tampered QR ticket signature.');
      }
      const expectedSig = this.signQrPayload(ticket.id, ticket.eventId, ticket.userId, ticket.ticketCode);
      const scannedHash = this.sha256(scannedSig);
      const expectedHash = this.sha256(expectedSig);

      const sigValid =
        scannedSig.length === expectedSig.length &&
        crypto.timingSafeEqual(Buffer.from(scannedSig, 'hex'), Buffer.from(expectedSig, 'hex'));
      const dbValid =
        scannedHash.length === ticket.qrSignatureHash.length &&
        crypto.timingSafeEqual(
          Buffer.from(scannedHash, 'hex'),
          Buffer.from(ticket.qrSignatureHash, 'hex'),
        );
      if (!sigValid || !dbValid || scannedHash !== expectedHash) {
        throw new ForbiddenException('Invalid or tampered QR ticket signature.');
      }
    }

    if (ticket.status === TicketStatus.CHECKED_IN) {
      throw new ConflictException(
        `Ticket already checked in at ${ticket.checkedInAt?.toISOString() ?? 'unknown time'}.`,
      );
    }

    if (ticket.status !== TicketStatus.ISSUED) {
      throw new BadRequestException(
        `Cannot check in ticket with status ${ticket.status}.`,
      );
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.eventTicket.updateMany({
        where: { id: ticket.id, status: TicketStatus.ISSUED },
        data: {
          status: TicketStatus.CHECKED_IN,
          checkedInAt: now,
          checkedInById: actor.id,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('Ticket was already checked in concurrently.');
      }

      await tx.eventRegistration.upsert({
        where: { eventId_userId: { eventId, userId: ticket.userId } },
        create: { eventId, userId: ticket.userId, status: RegistrationStatus.ATTENDED },
        update: { status: RegistrationStatus.ATTENDED },
      });
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'EVENT_TICKET_CHECKED_IN',
      entityType: 'EventTicket',
      entityId: ticket.id,
      metadata: { eventId, ticketCode: ticket.ticketCode, attendeeUserId: ticket.userId },
      ipAddress,
    });

    return {
      checkedIn: true,
      ticketId: ticket.id,
      ticketCode: ticket.ticketCode,
      attendee: ticket.user,
      tierName: ticket.tier.name,
      checkedInAt: now,
    };
  }

  // ==================== EXPIRED RESERVATION CLEANUP ====================

  async releaseExpiredReservations(eventId?: string): Promise<number> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const expired = await tx.eventTicket.findMany({
        where: {
          status: TicketStatus.RESERVED,
          reservedUntil: { lt: now },
          ...(eventId ? { eventId } : {}),
        },
        select: { id: true, tierId: true, paymentOrderId: true },
      });
      if (expired.length === 0) return 0;

      const ticketIds = expired.map((t) => t.id);
      const claimed = await tx.eventTicket.updateMany({
        where: { id: { in: ticketIds }, status: TicketStatus.RESERVED },
        data: { status: TicketStatus.CANCELLED, cancelledAt: now, reservedUntil: null },
      });
      if (claimed.count === 0) return 0;

      const tierCounts = new Map<string, number>();
      const orderIds = new Set<string>();
      for (const t of expired) {
        tierCounts.set(t.tierId, (tierCounts.get(t.tierId) ?? 0) + 1);
        if (t.paymentOrderId) orderIds.add(t.paymentOrderId);
      }

      for (const [tierId, qty] of tierCounts.entries()) {
        await tx.$executeRaw`
          UPDATE event_ticket_tiers
          SET "soldCount" = GREATEST("soldCount" - ${qty}, 0)
          WHERE id = ${tierId}::uuid
        `;
      }

      if (orderIds.size > 0) {
        await tx.paymentOrder.updateMany({
          where: { id: { in: [...orderIds] }, status: PaymentStatus.PENDING },
          data: { status: PaymentStatus.EXPIRED },
        });
      }

      return claimed.count;
    });
  }

  // ==================== HELPERS ====================

  private signQrPayload(
    ticketId: string,
    eventId: string,
    userId: string,
    ticketCode: string,
  ): string {
    return crypto
      .createHmac('sha256', this.qrSecret)
      .update(`${ticketId}:${eventId}:${userId}:${ticketCode}`)
      .digest('hex')
      .slice(0, 32);
  }

  private sha256(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  private mapTier(t: {
    id: string;
    eventId: string;
    name: string;
    description: string | null;
    priceMinor: number;
    currency: string;
    quantity: number | null;
    soldCount: number;
    maxPerUser: number;
    salesStartAt: Date | null;
    salesEndAt: Date | null;
    isActive: boolean;
    sortOrder: number;
  }): TicketTierView {
    return {
      id: t.id,
      eventId: t.eventId,
      name: t.name,
      description: t.description,
      priceMinor: t.priceMinor,
      currency: t.currency,
      quantity: t.quantity,
      soldCount: t.soldCount,
      remaining: t.quantity !== null ? Math.max(0, t.quantity - t.soldCount) : null,
      maxPerUser: t.maxPerUser,
      salesStartAt: t.salesStartAt,
      salesEndAt: t.salesEndAt,
      isActive: t.isActive,
      sortOrder: t.sortOrder,
    };
  }

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }

  private async getAdminScopes(actor: AuthUser) {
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
    return { adminOrgIds, adminCollegeIds };
  }

  private async canManageEvent(
    event: {
      organizerUserId: string;
      organizationId: string | null;
      visibilityScope: VisibilityScope;
      targets: { collegeId: string }[];
    },
    actor: AuthUser,
  ): Promise<boolean> {
    if (this.isSuperAdmin(actor)) return true;
    if (event.organizerUserId === actor.id) return true;
    const { adminOrgIds, adminCollegeIds } = await this.getAdminScopes(actor);
    if (
      event.visibilityScope === VisibilityScope.ORGANIZATION &&
      event.organizationId &&
      adminOrgIds.has(event.organizationId)
    ) {
      return true;
    }
    if (
      event.visibilityScope === VisibilityScope.SELECTED_COLLEGES &&
      event.targets.some((t) => adminCollegeIds.has(t.collegeId))
    ) {
      return true;
    }
    return false;
  }

  private async assertCanManageEvent(
    event: {
      organizerUserId: string;
      organizationId: string | null;
      visibilityScope: VisibilityScope;
      targets: { collegeId: string }[];
    },
    actor: AuthUser,
  ) {
    const allowed = await this.canManageEvent(event, actor);
    if (!allowed) {
      throw new ForbiddenException('You do not have permission to manage ticketing for this event.');
    }
  }

  private async assertCanViewEvent(
    event: {
      organizerUserId: string;
      organizationId: string | null;
      visibilityScope: VisibilityScope;
      status: EventStatus;
      targets: { collegeId: string }[];
    },
    viewer: AuthUser | null,
  ) {
    if (event.status === EventStatus.DRAFT || event.status === EventStatus.CANCELLED) {
      if (viewer && (await this.canManageEvent(event, viewer))) return;
      throw new NotFoundException('Event not found.');
    }

    if (event.visibilityScope === VisibilityScope.GLOBAL) return;
    if (!viewer) {
      throw new ForbiddenException('Please log in to view tickets for this event.');
    }
    if (await this.canManageEvent(event, viewer)) return;

    const eduRows = await this.prisma.educationRecord.findMany({
      where: { userId: viewer.id, verificationStatus: VerificationStatus.APPROVED },
      select: { collegeId: true, college: { select: { organizationId: true } } },
    });

    if (event.visibilityScope === VisibilityScope.ORGANIZATION) {
      if (
        event.organizationId &&
        eduRows.some((r) => r.college.organizationId === event.organizationId)
      ) {
        return;
      }
      throw new ForbiddenException('This event is restricted to its organization.');
    }

    if (event.visibilityScope === VisibilityScope.SELECTED_COLLEGES) {
      const targetSet = new Set(event.targets.map((t) => t.collegeId));
      if (eduRows.some((r) => targetSet.has(r.collegeId))) return;
      throw new ForbiddenException('This event is restricted to selected colleges.');
    }
  }
}

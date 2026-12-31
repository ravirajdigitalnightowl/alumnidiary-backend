import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EventMode,
  EventStatus,
  Prisma,
  RegistrationStatus,
  RoleType,
  ScopeType,
  VerificationStatus,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import {
  HierarchyScopeService,
  type HierarchyViewerContext,
} from '../../common/hierarchy/hierarchy-scope.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import {
  CreateEventDto,
  ListAttendeesQueryDto,
  ListEventsQueryDto,
  ListMyRegistrationsQueryDto,
  UpdateAttendeeStatusDto,
  UpdateEventDto,
} from './dto/event.dto.js';

type ViewerEventContext = HierarchyViewerContext;

export interface EventSeatStats {
  registered: number;
  waitlisted: number;
  attended: number;
  cancelled: number;
}

const EVENT_INCLUDE = {
  organizer: {
    select: {
      id: true,
      fullName: true,
      profile: { select: { headline: true, profileImageUrl: true } },
    },
  },
  organization: {
    select: { id: true, name: true, slug: true, logoUrl: true },
  },
  targets: {
    include: {
      college: { select: { id: true, name: true, slug: true, logoUrl: true, city: true } },
    },
  },
} satisfies Prisma.EventInclude;

type EventWithRelations = Prisma.EventGetPayload<{ include: typeof EVENT_INCLUDE }>;

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  // ==================== CREATE / UPDATE / DELETE ====================

  async createEvent(dto: CreateEventDto, actor: AuthUser, ipAddress?: string) {
    let scope = dto.visibilityScope ?? VisibilityScope.SELECTED_COLLEGES;
    const status = dto.status ?? EventStatus.DRAFT;
    const ctx = await this.buildViewerContext(actor);

    const startDatetime = new Date(dto.startDatetime);
    const endDatetime = new Date(dto.endDatetime);
    const registrationDeadline = dto.registrationDeadline
      ? new Date(dto.registrationDeadline)
      : null;

    this.validateEventDates(startDatetime, endDatetime, registrationDeadline);

    let targetCollegeIds = dto.targetCollegeIds;
    if (this.systemConfig.isSingleCollegeMode() && !ctx.isSuperAdmin) {
      const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
      if (defaultCollegeId && ctx.staffCollegeIds.has(defaultCollegeId)) {
        if (scope === VisibilityScope.GLOBAL) {
          scope = VisibilityScope.SELECTED_COLLEGES;
          targetCollegeIds = [defaultCollegeId];
        } else if (
          scope === VisibilityScope.SELECTED_COLLEGES &&
          (!targetCollegeIds || targetCollegeIds.length === 0)
        ) {
          targetCollegeIds = [defaultCollegeId];
        }
      }
    }

    const { organizationId, collegeIds } = await this.validateEventTargeting(
      scope,
      dto.organizationId,
      targetCollegeIds,
      ctx,
    );

    if (
      status === EventStatus.PUBLISHED &&
      scope === VisibilityScope.SELECTED_COLLEGES
    ) {
      const canPublish = await this.hierarchyScope.canPublishEventsForColleges(
        ctx,
        collegeIds,
      );
      if (!canPublish) {
        throw new ForbiddenException(
          'Your college settings require College Admin approval to publish events. Save as DRAFT instead.',
        );
      }
    }

    const event = await this.prisma.event.create({
      data: {
        organizerUserId: actor.id,
        organizationId,
        title: dto.title.trim(),
        description: dto.description.trim(),
        eventMode: dto.eventMode ?? EventMode.OFFLINE,
        venue: dto.venue?.trim() ?? null,
        meetingUrl: dto.meetingUrl ?? null,
        bannerUrl: dto.bannerUrl ?? null,
        startDatetime,
        endDatetime,
        registrationDeadline,
        capacity: dto.capacity ?? null,
        visibilityScope: scope,
        status,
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
      include: EVENT_INCLUDE,
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'EVENT_CREATED',
      entityType: 'Event',
      entityId: event.id,
      metadata: {
        title: event.title,
        visibilityScope: scope,
        status,
        targetCollegeCount: collegeIds.length,
      },
      ipAddress,
    });

    const [hydrated] = await this.hydrateEvents([event], actor.id);
    return hydrated;
  }

  async updateEvent(eventId: string, dto: UpdateEventDto, actor: AuthUser, ipAddress?: string) {
    const existing = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!existing) {
      throw new NotFoundException('Event not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    if (!this.canManageEvent(existing, ctx)) {
      throw new ForbiddenException('You do not have permission to update this event.');
    }

    const nextStart = dto.startDatetime ? new Date(dto.startDatetime) : existing.startDatetime;
    const nextEnd = dto.endDatetime ? new Date(dto.endDatetime) : existing.endDatetime;
    const nextDeadline =
      dto.registrationDeadline !== undefined
        ? dto.registrationDeadline
          ? new Date(dto.registrationDeadline)
          : null
        : existing.registrationDeadline;

    this.validateEventDates(nextStart, nextEnd, nextDeadline);

    let nextScope = dto.visibilityScope ?? existing.visibilityScope;
    let candidateCollegeIds =
      dto.targetCollegeIds !== undefined
        ? dto.targetCollegeIds
        : existing.targets.map((t) => t.collegeId);

    if (
      this.systemConfig.isSingleCollegeMode() &&
      !ctx.isSuperAdmin &&
      nextScope === VisibilityScope.GLOBAL
    ) {
      const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
      if (defaultCollegeId && ctx.staffCollegeIds.has(defaultCollegeId)) {
        nextScope = VisibilityScope.SELECTED_COLLEGES;
        candidateCollegeIds = [defaultCollegeId];
      }
    }

    const needsTargetCheck =
      dto.visibilityScope !== undefined ||
      dto.organizationId !== undefined ||
      dto.targetCollegeIds !== undefined;

    let organizationId: string | null = existing.organizationId;
    let replaceTargets = false;
    let collegeIds: string[] = candidateCollegeIds;

    if (needsTargetCheck) {
      const candidateOrgId =
        dto.organizationId !== undefined ? dto.organizationId : (existing.organizationId ?? undefined);

      const validated = await this.validateEventTargeting(
        nextScope,
        candidateOrgId,
        candidateCollegeIds,
        ctx,
      );

      organizationId = validated.organizationId;
      collegeIds = validated.collegeIds;
      replaceTargets = dto.targetCollegeIds !== undefined || dto.visibilityScope !== undefined;
    }

    const nextStatus = dto.status ?? existing.status;
    if (
      nextStatus === EventStatus.PUBLISHED &&
      nextScope === VisibilityScope.SELECTED_COLLEGES &&
      (dto.status === EventStatus.PUBLISHED || needsTargetCheck)
    ) {
      const canPublish = await this.hierarchyScope.canPublishEventsForColleges(
        ctx,
        collegeIds,
      );
      if (!canPublish) {
        throw new ForbiddenException(
          'Your college settings require College Admin approval to publish events.',
        );
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException('Event not found.');
      }

      if (dto.capacity !== undefined && dto.capacity !== null) {
        const occupied = await tx.eventRegistration.count({
          where: {
            eventId,
            status: { in: [RegistrationStatus.REGISTERED, RegistrationStatus.ATTENDED] },
          },
        });
        if (dto.capacity < occupied) {
          throw new BadRequestException(
            `Capacity cannot be less than currently occupied seats (${occupied}).`,
          );
        }
      }

      if (replaceTargets) {
        await tx.eventTarget.deleteMany({ where: { eventId } });
        if (collegeIds.length > 0) {
          await tx.eventTarget.createMany({
            data: collegeIds.map((collegeId) => ({ eventId, collegeId })),
          });
        }
      }

      return tx.event.update({
        where: { id: eventId },
        data: {
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
          ...(dto.eventMode !== undefined ? { eventMode: dto.eventMode } : {}),
          ...(dto.venue !== undefined ? { venue: dto.venue?.trim() ?? null } : {}),
          ...(dto.meetingUrl !== undefined ? { meetingUrl: dto.meetingUrl } : {}),
          ...(dto.bannerUrl !== undefined ? { bannerUrl: dto.bannerUrl } : {}),
          ...(dto.capacity !== undefined ? { capacity: dto.capacity } : {}),
          visibilityScope: nextScope,
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          startDatetime: nextStart,
          endDatetime: nextEnd,
          registrationDeadline: nextDeadline,
          organizationId,
        },
        include: EVENT_INCLUDE,
      });
    });

    if (dto.status && dto.status !== existing.status) {
      await this.auditService.log({
        actorUserId: actor.id,
        action: `EVENT_STATUS_${dto.status}`,
        entityType: 'Event',
        entityId: eventId,
        metadata: { previousStatus: existing.status, newStatus: dto.status },
        ipAddress,
      });
    }

    const [hydrated] = await this.hydrateEvents([updated], actor.id);
    return hydrated;
  }

  async deleteEvent(eventId: string, actor: AuthUser, ipAddress?: string) {
    const existing = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!existing) {
      throw new NotFoundException('Event not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    if (!this.canManageEvent(existing, ctx)) {
      throw new ForbiddenException('You do not have permission to delete this event.');
    }

    await this.prisma.event.delete({ where: { id: eventId } });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'EVENT_DELETED',
      entityType: 'Event',
      entityId: eventId,
      metadata: { title: existing.title, organizerUserId: existing.organizerUserId },
      ipAddress,
    });

    return { deleted: true, id: eventId };
  }

  // ==================== DISCOVERY & DETAILS ====================

  async listEvents(query: ListEventsQueryDto, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('events', viewer, 'Events');

    const {
      page,
      limit,
      search,
      eventMode,
      status,
      collegeId,
      organizationId,
      upcoming,
      includeDrafts,
    } = query;
    const ctx = await this.buildViewerContext(viewer);

    const visibilityWhere = this.buildVisibilityWhere(ctx);
    const andFilters: Prisma.EventWhereInput[] = [visibilityWhere];

    // Status visibility: non-admins only see PUBLISHED / COMPLETED events
    const isAnyAdmin = ctx.isSuperAdmin || ctx.adminOrgIds.size > 0 || ctx.staffCollegeIds.size > 0;
    if (status) {
      if ((status === EventStatus.DRAFT || status === EventStatus.CANCELLED) && !isAnyAdmin) {
        return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
      }
      andFilters.push({ status });
      if ((status === EventStatus.DRAFT || status === EventStatus.CANCELLED) && !ctx.isSuperAdmin) {
        andFilters.push(this.buildManageableScopeWhere(ctx));
      }
    } else if (includeDrafts && isAnyAdmin) {
      if (!ctx.isSuperAdmin) {
        andFilters.push({
          OR: [
            { status: { in: [EventStatus.PUBLISHED, EventStatus.COMPLETED] } },
            this.buildManageableScopeWhere(ctx),
          ],
        });
      }
    } else {
      andFilters.push({ status: { in: [EventStatus.PUBLISHED, EventStatus.COMPLETED] } });
    }

    if (eventMode) {
      andFilters.push({ eventMode });
    }

    if (organizationId) {
      andFilters.push({
        OR: [
          { organizationId },
          { targets: { some: { college: { organizationId } } } },
        ],
      });
    }

    if (collegeId) {
      const college = await this.prisma.college.findUnique({
        where: { id: collegeId },
        select: { id: true, organizationId: true },
      });
      if (!college) {
        throw new NotFoundException('College not found.');
      }

      const collegeOr: Prisma.EventWhereInput[] = [
        { visibilityScope: VisibilityScope.GLOBAL },
        { targets: { some: { collegeId } } },
      ];
      if (college.organizationId) {
        collegeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: college.organizationId,
        });
      }
      andFilters.push({ OR: collegeOr });
    }

    const now = new Date();
    if (upcoming === true) {
      andFilters.push({ endDatetime: { gte: now } });
    } else if (upcoming === false) {
      andFilters.push({ endDatetime: { lt: now } });
    }

    if (search) {
      const term = search.trim();
      andFilters.push({
        OR: [
          { title: { contains: term, mode: 'insensitive' } },
          { description: { contains: term, mode: 'insensitive' } },
          { venue: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.EventWhereInput = { AND: andFilters };

    const [events, total] = await Promise.all([
      this.prisma.event.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: upcoming === false ? { startDatetime: 'desc' } : { startDatetime: 'asc' },
        include: EVENT_INCLUDE,
      }),
      this.prisma.event.count({ where }),
    ]);

    const items = await this.hydrateEvents(events, viewer?.id ?? null);
    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getEventById(eventId: string, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('events', viewer, 'Events');

    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: EVENT_INCLUDE,
    });

    if (!event) {
      throw new NotFoundException('Event not found.');
    }

    const ctx = await this.buildViewerContext(viewer);
    this.assertCanViewEvent(event, ctx);

    const [hydrated] = await this.hydrateEvents([event], viewer?.id ?? null);
    return hydrated;
  }

  async listMyRegistrations(query: ListMyRegistrationsQueryDto, actor: AuthUser) {
    const { page, limit, status } = query;
    const where: Prisma.EventRegistrationWhereInput = {
      userId: actor.id,
      ...(status ? { status } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.eventRegistration.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { event: { include: EVENT_INCLUDE } },
      }),
      this.prisma.eventRegistration.count({ where }),
    ]);

    const hydratedEvents = await this.hydrateEvents(
      rows.map((r) => r.event),
      actor.id,
    );

    return {
      items: rows.map((row, idx) => ({
        registrationId: row.id,
        registrationStatus: row.status,
        registeredAt: row.createdAt,
        event: hydratedEvents[idx],
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ==================== REGISTRATION & WAITLIST ====================

  async registerForEvent(eventId: string, actor: AuthUser) {
    const ctx = await this.buildViewerContext(actor);

    return this.prisma.$transaction(async (tx) => {
      // Lock the event row to prevent concurrent overbooking
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException('Event not found.');
      }

      const event = await tx.event.findUniqueOrThrow({
        where: { id: eventId },
        include: EVENT_INCLUDE,
      });

      this.assertCanViewEvent(event, ctx);

      if (event.status !== EventStatus.PUBLISHED) {
        throw new BadRequestException('Registration is only open for published events.');
      }

      const now = new Date();
      if (event.endDatetime <= now) {
        throw new BadRequestException('This event has already ended.');
      }
      if (event.registrationDeadline && event.registrationDeadline < now) {
        throw new BadRequestException('The registration deadline for this event has passed.');
      }

      const existing = await tx.eventRegistration.findUnique({
        where: { eventId_userId: { eventId, userId: actor.id } },
      });

      if (
        existing &&
        (existing.status === RegistrationStatus.REGISTERED ||
          existing.status === RegistrationStatus.ATTENDED)
      ) {
        throw new ConflictException('You are already registered for this event.');
      }

      if (existing && existing.status === RegistrationStatus.WAITLISTED) {
        throw new ConflictException('You are already on the waitlist for this event.');
      }

      const occupiedSeats = await tx.eventRegistration.count({
        where: {
          eventId,
          status: { in: [RegistrationStatus.REGISTERED, RegistrationStatus.ATTENDED] },
        },
      });

      const isWaitlisted = event.capacity !== null && occupiedSeats >= event.capacity;
      const targetStatus = isWaitlisted
        ? RegistrationStatus.WAITLISTED
        : RegistrationStatus.REGISTERED;

      // Reset createdAt when re-registering so cancelled users join the end of the waitlist FIFO queue
      const registration = existing
        ? await tx.eventRegistration.update({
            where: { id: existing.id },
            data: { status: targetStatus, createdAt: new Date() },
          })
        : await tx.eventRegistration.create({
            data: {
              eventId,
              userId: actor.id,
              status: targetStatus,
            },
          });

      return {
        registration,
        isWaitlisted,
        message: isWaitlisted
          ? 'Event is currently full; you have been added to the waitlist.'
          : 'Successfully registered for the event.',
      };
    });
  }

  async cancelRegistration(eventId: string, actor: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException('Event not found.');
      }

      const event = await tx.event.findUniqueOrThrow({
        where: { id: eventId },
        select: { id: true, status: true, capacity: true, endDatetime: true },
      });

      const existing = await tx.eventRegistration.findUnique({
        where: { eventId_userId: { eventId, userId: actor.id } },
      });

      if (!existing || existing.status === RegistrationStatus.CANCELLED) {
        throw new NotFoundException('No active registration found for this event.');
      }

      if (existing.status === RegistrationStatus.ATTENDED) {
        throw new BadRequestException('Cannot cancel a registration that has already been attended.');
      }

      const wasSeated = existing.status === RegistrationStatus.REGISTERED;

      const updated = await tx.eventRegistration.update({
        where: { id: existing.id },
        data: { status: RegistrationStatus.CANCELLED },
      });

      let promotedRegistrationId: string | null = null;
      if (wasSeated) {
        promotedRegistrationId = await this.promoteNextWaitlisted(tx, event);
      }

      return {
        cancelled: true,
        registration: updated,
        waitlistPromoted: Boolean(promotedRegistrationId),
      };
    });
  }

  // ==================== ATTENDEES & ANALYTICS (ADMIN / ORGANIZER) ====================

  async listAttendees(eventId: string, query: ListAttendeesQueryDto, actor: AuthUser) {
    const { page, limit, search, status } = query;
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!event) {
      throw new NotFoundException('Event not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    if (!this.canManageEvent(event, ctx)) {
      throw new ForbiddenException('You do not have permission to view attendees for this event.');
    }

    const where: Prisma.EventRegistrationWhereInput = {
      eventId,
      ...(status ? { status } : {}),
      ...(search
        ? { user: { fullName: { contains: search.trim(), mode: 'insensitive' } } }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.eventRegistration.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'asc' },
        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              mobileNumber: true,
              profile: { select: { headline: true, profileImageUrl: true } },
              privacySettings: { select: { allowCollegeDataAccess: true } },
              educationRecords: {
                where: { verificationStatus: VerificationStatus.APPROVED },
                select: { collegeId: true },
              },
            },
          },
        },
      }),
      this.prisma.eventRegistration.count({ where }),
    ]);

    const items = rows.map((row) => {
      const belongsToAdminCollege = row.user.educationRecords.some((er) =>
        ctx.staffCollegeIds.has(er.collegeId),
      );
      const canSeeContact =
        ctx.isSuperAdmin ||
        (belongsToAdminCollege && Boolean(row.user.privacySettings?.allowCollegeDataAccess));
      return {
        registrationId: row.id,
        status: row.status,
        registeredAt: row.createdAt,
        user: {
          id: row.user.id,
          fullName: row.user.fullName,
          headline: row.user.profile?.headline ?? null,
          profileImageUrl: row.user.profile?.profileImageUrl ?? null,
          ...(canSeeContact
            ? { email: row.user.email, mobileNumber: row.user.mobileNumber }
            : {}),
        },
      };
    });

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async updateAttendeeStatus(
    eventId: string,
    targetUserId: string,
    dto: UpdateAttendeeStatusDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const ctx = await this.buildViewerContext(actor);

    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException('Event not found.');
      }

      const event = await tx.event.findUniqueOrThrow({
        where: { id: eventId },
        include: { targets: { select: { collegeId: true } } },
      });

      if (!this.canManageEvent(event, ctx)) {
        throw new ForbiddenException(
          'You do not have permission to manage attendees for this event.',
        );
      }

      const existing = await tx.eventRegistration.findUnique({
        where: { eventId_userId: { eventId, userId: targetUserId } },
      });

      if (!existing) {
        throw new NotFoundException('Registration not found for this user.');
      }

      const wasSeated =
        existing.status === RegistrationStatus.REGISTERED ||
        existing.status === RegistrationStatus.ATTENDED;
      const willBeSeated =
        dto.status === RegistrationStatus.REGISTERED ||
        dto.status === RegistrationStatus.ATTENDED;

      if (!wasSeated && willBeSeated && event.capacity !== null) {
        const occupied = await tx.eventRegistration.count({
          where: {
            eventId,
            status: { in: [RegistrationStatus.REGISTERED, RegistrationStatus.ATTENDED] },
          },
        });
        if (occupied >= event.capacity) {
          throw new BadRequestException(
            'Cannot seat attendee because the event has reached its capacity.',
          );
        }
      }

      const updated = await tx.eventRegistration.update({
        where: { id: existing.id },
        data: { status: dto.status },
      });

      let promotedRegistrationId: string | null = null;
      if (
        existing.status === RegistrationStatus.REGISTERED &&
        dto.status === RegistrationStatus.CANCELLED
      ) {
        promotedRegistrationId = await this.promoteNextWaitlisted(tx, event);
      }

      return { updated, promotedRegistrationId, previousStatus: existing.status };
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `EVENT_ATTENDEE_${dto.status}`,
      entityType: 'EventRegistration',
      entityId: result.updated.id,
      metadata: {
        eventId,
        targetUserId,
        previousStatus: result.previousStatus,
        newStatus: dto.status,
      },
      ipAddress,
    });

    return {
      registration: result.updated,
      waitlistPromoted: Boolean(result.promotedRegistrationId),
    };
  }

  async getEventAnalytics(eventId: string, actor: AuthUser) {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!event) {
      throw new NotFoundException('Event not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    if (!this.canManageEvent(event, ctx)) {
      throw new ForbiddenException('You do not have permission to view analytics for this event.');
    }

    const statsMap = await this.getRegistrationStatsMap([eventId]);
    const stats = statsMap.get(eventId) ?? {
      registered: 0,
      waitlisted: 0,
      attended: 0,
      cancelled: 0,
    };

    const occupiedSeats = stats.registered + stats.attended;
    const spotsRemaining =
      event.capacity !== null ? Math.max(event.capacity - occupiedSeats, 0) : null;
    const fillRatePercent =
      event.capacity !== null && event.capacity > 0
        ? Math.min(Math.round((occupiedSeats / event.capacity) * 100), 100)
        : null;
    const attendanceRatePercent =
      occupiedSeats > 0 ? Math.round((stats.attended / occupiedSeats) * 100) : 0;

    return {
      eventId: event.id,
      title: event.title,
      status: event.status,
      capacity: event.capacity,
      occupiedSeats,
      spotsRemaining,
      fillRatePercent,
      attendanceRatePercent,
      breakdown: stats,
    };
  }

  // ==================== HELPERS ====================

  private validateEventDates(
    startDatetime: Date,
    endDatetime: Date,
    registrationDeadline: Date | null,
  ) {
    if (endDatetime <= startDatetime) {
      throw new BadRequestException('Event end datetime must be after start datetime.');
    }
    if (registrationDeadline && registrationDeadline > endDatetime) {
      throw new BadRequestException('Registration deadline cannot be after event end datetime.');
    }
  }

  private async validateEventTargeting(
    scope: VisibilityScope,
    rawOrgId: string | undefined,
    rawCollegeIds: string[] | undefined,
    ctx: ViewerEventContext,
  ): Promise<{ organizationId: string | null; collegeIds: string[] }> {
    if (scope === VisibilityScope.GLOBAL) {
      if (!ctx.isSuperAdmin) {
        throw new ForbiddenException('Only platform Super Admins can create global events.');
      }
      return { organizationId: null, collegeIds: [] };
    }

    if (scope === VisibilityScope.ORGANIZATION) {
      if (!rawOrgId) {
        throw new BadRequestException(
          'organizationId is required when visibilityScope is ORGANIZATION.',
        );
      }
      const org = await this.prisma.organization.findUnique({
        where: { id: rawOrgId },
        select: { id: true },
      });
      if (!org) {
        throw new BadRequestException('Organization not found.');
      }
      if (!ctx.isSuperAdmin && !ctx.adminOrgIds.has(rawOrgId)) {
        throw new ForbiddenException(
          'You are not authorized to create events for this organization.',
        );
      }
      return { organizationId: rawOrgId, collegeIds: [] };
    }

    if (scope === VisibilityScope.SELECTED_COLLEGES) {
      if (!rawCollegeIds || rawCollegeIds.length === 0) {
        throw new BadRequestException(
          'At least one targetCollegeId is required when visibilityScope is SELECTED_COLLEGES.',
        );
      }

      const collegeIds = [...new Set(rawCollegeIds)];
      const existing = await this.prisma.college.findMany({
        where: { id: { in: collegeIds } },
        select: { id: true },
      });
      if (existing.length !== collegeIds.length) {
        throw new BadRequestException('One or more target colleges do not exist.');
      }

      for (const collegeId of collegeIds) {
        if (!ctx.isSuperAdmin && !ctx.staffCollegeIds.has(collegeId)) {
          throw new ForbiddenException(
            `You are not authorized to publish events for college: ${collegeId}`,
          );
        }
      }

      return { organizationId: null, collegeIds };
    }

    throw new BadRequestException(
      'Events support only GLOBAL, ORGANIZATION, or SELECTED_COLLEGES visibility.',
    );
  }

  private async promoteNextWaitlisted(
    tx: Prisma.TransactionClient,
    event: { id: string; status: EventStatus; capacity: number | null; endDatetime: Date },
  ): Promise<string | null> {
    if (event.status !== EventStatus.PUBLISHED || event.endDatetime <= new Date()) {
      return null;
    }

    if (event.capacity !== null) {
      const occupied = await tx.eventRegistration.count({
        where: {
          eventId: event.id,
          status: { in: [RegistrationStatus.REGISTERED, RegistrationStatus.ATTENDED] },
        },
      });
      if (occupied >= event.capacity) {
        return null;
      }
    }

    const nextWaitlisted = await tx.eventRegistration.findFirst({
      where: { eventId: event.id, status: RegistrationStatus.WAITLISTED },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });

    if (!nextWaitlisted) return null;

    await tx.eventRegistration.update({
      where: { id: nextWaitlisted.id },
      data: { status: RegistrationStatus.REGISTERED },
    });

    return nextWaitlisted.id;
  }

  private buildVisibilityWhere(ctx: ViewerEventContext): Prisma.EventWhereInput {
    if (!ctx.userId) {
      return { visibilityScope: VisibilityScope.GLOBAL };
    }

    if (ctx.isSuperAdmin) {
      return {};
    }

    const orClauses: Prisma.EventWhereInput[] = [
      { organizerUserId: ctx.userId },
      { visibilityScope: VisibilityScope.GLOBAL },
    ];

    const orgIds = [...new Set([...ctx.adminOrgIds, ...ctx.memberOrgIds])];
    if (orgIds.length > 0) {
      orClauses.push({
        visibilityScope: VisibilityScope.ORGANIZATION,
        organizationId: { in: orgIds },
      });
    }

    const collegeIds = [...new Set([...ctx.staffCollegeIds, ...ctx.memberCollegeIds])];
    if (collegeIds.length > 0) {
      orClauses.push({
        visibilityScope: VisibilityScope.SELECTED_COLLEGES,
        targets: { some: { collegeId: { in: collegeIds } } },
      });
    }

    return { OR: orClauses };
  }

  private buildManageableScopeWhere(ctx: ViewerEventContext): Prisma.EventWhereInput {
    const orClauses: Prisma.EventWhereInput[] = [];
    if (ctx.userId) {
      orClauses.push({ organizerUserId: ctx.userId });
    }
    if (ctx.adminOrgIds.size > 0) {
      orClauses.push({ organizationId: { in: [...ctx.adminOrgIds] } });
    }
    if (ctx.staffCollegeIds.size > 0) {
      orClauses.push({ targets: { some: { collegeId: { in: [...ctx.staffCollegeIds] } } } });
    }
    return orClauses.length > 0
      ? { OR: orClauses }
      : { id: '00000000-0000-0000-0000-000000000000' };
  }

  private assertCanViewEvent(event: EventWithRelations, ctx: ViewerEventContext) {
    const isManager = this.canManageEvent(event, ctx);

    if (
      (event.status === EventStatus.DRAFT || event.status === EventStatus.CANCELLED) &&
      !isManager
    ) {
      throw new NotFoundException('Event not found.');
    }

    if (isManager || event.visibilityScope === VisibilityScope.GLOBAL) {
      return;
    }

    if (event.visibilityScope === VisibilityScope.ORGANIZATION) {
      if (event.organizationId && ctx.memberOrgIds.has(event.organizationId)) {
        return;
      }
      throw new ForbiddenException('This event is restricted to its organization.');
    }

    if (event.visibilityScope === VisibilityScope.SELECTED_COLLEGES) {
      const allowed = event.targets.some((t) => ctx.memberCollegeIds.has(t.collegeId));
      if (allowed) return;
      throw new ForbiddenException('This event is restricted to selected colleges.');
    }

    throw new ForbiddenException('You do not have access to this event.');
  }

  private canManageEvent(
    event: {
      organizerUserId: string;
      organizationId: string | null;
      visibilityScope: VisibilityScope;
      targets: { collegeId: string }[];
    },
    ctx: ViewerEventContext,
  ): boolean {
    if (ctx.isSuperAdmin) return true;
    if (ctx.userId && event.organizerUserId === ctx.userId) return true;
    if (
      event.visibilityScope === VisibilityScope.ORGANIZATION &&
      event.organizationId &&
      ctx.adminOrgIds.has(event.organizationId)
    ) {
      return true;
    }
    if (
      event.visibilityScope === VisibilityScope.SELECTED_COLLEGES &&
      event.targets.some((t) => ctx.staffCollegeIds.has(t.collegeId))
    ) {
      return true;
    }
    return false;
  }

  private async buildViewerContext(viewer: AuthUser | null): Promise<ViewerEventContext> {
    return this.hierarchyScope.buildViewerContext(viewer);
  }

  private async getRegistrationStatsMap(
    eventIds: string[],
  ): Promise<Map<string, EventSeatStats>> {
    const map = new Map<string, EventSeatStats>();
    if (eventIds.length === 0) return map;

    const grouped = await this.prisma.eventRegistration.groupBy({
      by: ['eventId', 'status'],
      where: { eventId: { in: eventIds } },
      _count: { _all: true },
    });

    for (const row of grouped) {
      const current = map.get(row.eventId) ?? {
        registered: 0,
        waitlisted: 0,
        attended: 0,
        cancelled: 0,
      };
      if (row.status === RegistrationStatus.REGISTERED) current.registered = row._count._all;
      else if (row.status === RegistrationStatus.WAITLISTED) current.waitlisted = row._count._all;
      else if (row.status === RegistrationStatus.ATTENDED) current.attended = row._count._all;
      else if (row.status === RegistrationStatus.CANCELLED) current.cancelled = row._count._all;
      map.set(row.eventId, current);
    }

    return map;
  }

  private async hydrateEvents(events: EventWithRelations[], viewerId: string | null) {
    if (events.length === 0) return [];

    const eventIds = events.map((e) => e.id);
    const [statsMap, myRegistrations] = await Promise.all([
      this.getRegistrationStatsMap(eventIds),
      viewerId
        ? this.prisma.eventRegistration.findMany({
            where: { userId: viewerId, eventId: { in: eventIds } },
            select: { id: true, eventId: true, status: true, createdAt: true },
          })
        : Promise.resolve(
            [] as { id: string; eventId: string; status: RegistrationStatus; createdAt: Date }[],
          ),
    ]);

    const myRegMap = new Map(myRegistrations.map((r) => [r.eventId, r] as const));

    return events.map((e) => {
      const stats = statsMap.get(e.id) ?? {
        registered: 0,
        waitlisted: 0,
        attended: 0,
        cancelled: 0,
      };
      const occupiedSeats = stats.registered + stats.attended;
      const myReg = myRegMap.get(e.id);

      return {
        id: e.id,
        title: e.title,
        description: e.description,
        eventMode: e.eventMode,
        venue: e.venue,
        meetingUrl: e.meetingUrl,
        bannerUrl: e.bannerUrl,
        startDatetime: e.startDatetime,
        endDatetime: e.endDatetime,
        registrationDeadline: e.registrationDeadline,
        capacity: e.capacity,
        visibilityScope: e.visibilityScope,
        status: e.status,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        organizer: {
          id: e.organizer.id,
          fullName: e.organizer.fullName,
          headline: e.organizer.profile?.headline ?? null,
          profileImageUrl: e.organizer.profile?.profileImageUrl ?? null,
        },
        organization: e.organization,
        targetColleges: e.targets.map((t) => t.college),
        counts: {
          registered: stats.registered,
          attended: stats.attended,
          waitlisted: stats.waitlisted,
          occupiedSeats,
          spotsRemaining: e.capacity !== null ? Math.max(e.capacity - occupiedSeats, 0) : null,
        },
        myRegistration: myReg
          ? { id: myReg.id, status: myReg.status, createdAt: myReg.createdAt }
          : null,
      };
    });
  }
}
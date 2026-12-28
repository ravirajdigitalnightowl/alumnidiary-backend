import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RoleType } from '../../generated/prisma/client.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { OptionalJwtAuthGuard } from '../../common/gaurds/optional-jwt-auth.guard.js';
import { TicketingService } from './ticketing.service.js';
import {
  CheckInTicketDto,
  CreateTicketTierDto,
  ListEventTicketsQueryDto,
  ListMyTicketsQueryDto,
  PurchaseTicketsDto,
  UpdateTicketTierDto,
} from './dto/ticketing.dto.js';

@ApiTags('Monetization — Event Ticketing & QR Check-in')
@Controller()
export class TicketingController {
  constructor(private readonly ticketingService: TicketingService) {}

  // ==================== TICKET TIERS ====================

  @Post('events/:eventId/ticket-tiers')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Create a free or paid ticket tier for an event' })
  createTier(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: CreateTicketTierDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.ticketingService.createTier(eventId, dto, user, req.ip);
  }

  @Patch('events/:eventId/ticket-tiers/:tierId')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Update a ticket tier' })
  updateTier(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('tierId', ParseUUIDPipe) tierId: string,
    @Body() dto: UpdateTicketTierDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.ticketingService.updateTier(eventId, tierId, dto, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('events/:eventId/ticket-tiers')
  @ApiOperation({ summary: 'List ticket tiers and remaining inventory for an event' })
  listTiers(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.ticketingService.listEventTiers(eventId, user ?? null);
  }

  // ==================== PURCHASE & QR CHECK-IN ====================

  @Post('events/:eventId/tickets/purchase')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reserve paid tickets (returns payment order) or issue free pass' })
  purchaseTickets(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: PurchaseTicketsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.ticketingService.purchaseTickets(eventId, dto, user);
  }

  @Get('events/:eventId/tickets')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'List all issued/reserved/checked-in tickets for an event' })
  listEventTickets(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: ListEventTicketsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.ticketingService.listEventTickets(eventId, query, user);
  }

  @Post('events/:eventId/tickets/check-in')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Verify signed QR token or ticket code and mark ATTENDED' })
  checkInTicket(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: CheckInTicketDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.ticketingService.checkInTicket(eventId, dto, user, req.ip);
  }

  // ==================== ATTENDEE WALLET ====================

  @Get('tickets/my')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List my event tickets with signed QR tokens' })
  listMyTickets(@Query() query: ListMyTicketsQueryDto, @CurrentUser() user: AuthUser) {
    return this.ticketingService.listMyTickets(query, user);
  }

  @Post('tickets/:ticketId/cancel')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel an unpaid reservation or free issued ticket' })
  cancelTicket(
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.ticketingService.cancelTicket(ticketId, user);
  }
}

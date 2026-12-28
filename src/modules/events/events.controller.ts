import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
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
import { EventsService } from './events.service.js';
import {
  CreateEventDto,
  ListAttendeesQueryDto,
  ListEventsQueryDto,
  ListMyRegistrationsQueryDto,
  UpdateAttendeeStatusDto,
  UpdateEventDto,
} from './dto/event.dto.js';

@ApiTags('Events & Reunions')
@Controller('events')
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Post()
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Create an event with flexible multi-college targeting' })
  createEvent(
    @Body() dto: CreateEventDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.eventsService.createEvent(dto, user, req.ip);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  @ApiOperation({ summary: 'Discover visible events with filters' })
  listEvents(
    @Query() query: ListEventsQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.eventsService.listEvents(query, user ?? null);
  }

  @Get('my/registrations')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List current user event registrations and waitlisted events' })
  listMyRegistrations(
    @Query() query: ListMyRegistrationsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.eventsService.listMyRegistrations(query, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  @ApiOperation({ summary: 'Get event details (visibility-checked)' })
  getEventById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.eventsService.getEventById(id, user ?? null);
  }

  @Put(':id')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Update event details, targeting, or status' })
  updateEvent(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.eventsService.updateEvent(id, dto, user, req.ip);
  }

  @Delete(':id')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Delete an event within admin/organizer scope' })
  deleteEvent(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.eventsService.deleteEvent(id, user, req.ip);
  }

  @Post(':id/register')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Register for an event (auto-waitlists if capacity is full)' })
  registerForEvent(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.eventsService.registerForEvent(id, user);
  }

  @Post(':id/cancel-registration')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel registration (auto-promotes next waitlisted attendee)' })
  cancelRegistration(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.eventsService.cancelRegistration(id, user);
  }

  @Get(':id/attendees')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'List privacy-filtered attendees for an event' })
  listAttendees(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListAttendeesQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.eventsService.listAttendees(id, query, user);
  }

  @Patch(':id/attendees/:userId')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Update attendee registration or mark ATTENDED check-in' })
  updateAttendeeStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) targetUserId: string,
    @Body() dto: UpdateAttendeeStatusDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.eventsService.updateAttendeeStatus(id, targetUserId, dto, user, req.ip);
  }

  @Get(':id/analytics')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Get registration and attendance analytics for an event' })
  getEventAnalytics(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.eventsService.getEventAnalytics(id, user);
  }
}

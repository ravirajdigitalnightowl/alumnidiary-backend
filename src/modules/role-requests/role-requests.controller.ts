import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RoleType } from '../../generated/prisma/client.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { RoleRequestsService } from './role-requests.service.js';
import {
  CreateRoleRequestDto,
  ListMyRoleRequestsQueryDto,
  ResubmitRoleRequestDto,
  ReviewRoleRequestDto,
  RoleRequestQueueQueryDto,
} from './dto/role-request.dto.js';

@ApiTags('Role Requests & Upward Approvals')
@ApiBearerAuth()
@Controller('role-requests')
export class RoleRequestsController {
  constructor(private readonly roleRequestsService: RoleRequestsService) {}

  @Post()
  @ApiOperation({
    summary: 'Submit an upward role request (MODERATOR, COLLEGE_ADMIN, or ORG_ADMIN)',
  })
  createRequest(
    @Body() dto: CreateRoleRequestDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.roleRequestsService.createRequest(dto, user, req.ip);
  }

  @Get('my')
  @ApiOperation({ summary: 'List role requests submitted by the current user' })
  listMyRequests(
    @Query() query: ListMyRoleRequestsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.roleRequestsService.listMyRequests(query, user);
  }

  @Get('queue')
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({
    summary: 'List role requests the current admin is authorized to approve',
  })
  listQueue(
    @Query() query: RoleRequestQueueQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.roleRequestsService.listQueue(query, user);
  }

  @Patch(':id/resubmit')
  @ApiOperation({ summary: 'Resubmit a CLARIFICATION_REQUIRED role request' })
  resubmitRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResubmitRoleRequestDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.roleRequestsService.resubmitRequest(id, dto, user);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Cancel your own PENDING or CLARIFICATION_REQUIRED request' })
  cancelRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.roleRequestsService.cancelRequest(id, user);
  }

  @Patch(':id/review')
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({
    summary: 'Approve, reject, or request clarification for an upward role request',
  })
  reviewRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewRoleRequestDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.roleRequestsService.reviewRequest(id, dto, user, req.ip);
  }
}

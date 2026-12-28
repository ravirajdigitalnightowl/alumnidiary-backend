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
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RoleType, ScopeType } from '../../generated/prisma/client.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { AdminService } from './admin.service.js';
import {
  ActOnReportDto,
  AdminAuditLogsQueryDto,
  AdminListInstitutionsQueryDto,
  AdminListReportsQueryDto,
  AdminListUsersQueryDto,
  UpdateUserStatusDto,
} from './dto/admin.dto.js';

@ApiTags('Administration & Dashboards')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  // ==================== DASHBOARDS ====================

  @Get('dashboard')
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({ summary: 'Platform-wide Super Admin dashboard metrics' })
  getSuperAdminDashboard() {
    return this.adminService.getSuperAdminDashboard();
  }

  @Get('organizations/pending')
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({ summary: 'List organizations awaiting verification' })
  listPendingOrganizations(@Query() query: AdminListInstitutionsQueryDto) {
    return this.adminService.listPendingOrganizations(query);
  }

  @Get('organizations/:id/dashboard')
  @RequireRoles([RoleType.ORG_ADMIN], { scopeType: ScopeType.ORGANIZATION, scopeParam: 'id' })
  @ApiOperation({ summary: 'Scoped dashboard metrics for an organization' })
  getOrganizationDashboard(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.getOrganizationDashboard(id);
  }

  @Get('colleges/pending')
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN])
  @ApiOperation({
    summary: 'List colleges awaiting verification (Super Admin: all, Org Admin: own org)',
  })
  listPendingColleges(
    @Query() query: AdminListInstitutionsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.adminService.listPendingColleges(query, user);
  }

  @Get('colleges/:id/dashboard')
  @RequireRoles([RoleType.COLLEGE_ADMIN, RoleType.MODERATOR], {
    scopeType: ScopeType.COLLEGE,
    scopeParam: 'id',
  })
  @ApiOperation({ summary: 'Scoped dashboard metrics for a college' })
  getCollegeDashboard(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.getCollegeDashboard(id);
  }

  // ==================== USER MANAGEMENT ====================

  @Get('users')
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({
    summary:
      'Search and filter registered users (Super Admin, or College Admin in SINGLE_COLLEGE mode)',
  })
  listUsers(
    @Query() query: AdminListUsersQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.adminService.listUsers(query, user);
  }

  @Patch('users/:id/status')
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({
    summary:
      'Activate, suspend, or soft-delete a user (Super Admin, or College Admin in SINGLE_COLLEGE mode)',
  })
  updateUserStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserStatusDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.adminService.updateUserStatus(id, dto, user, req.ip);
  }

  // ==================== MODERATION / REPORT QUEUE ====================

  @Get('reports')
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'List flagged/pending posts with report details within admin scope' })
  listReports(@Query() query: AdminListReportsQueryDto, @CurrentUser() user: AuthUser) {
    return this.adminService.listReports(query, user);
  }

  @Post('reports/:postId/action')
  @HttpCode(HttpStatus.OK)
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Approve, keep flagged, or remove a reported post' })
  actOnReport(
    @Param('postId', ParseUUIDPipe) postId: string,
    @Body() dto: ActOnReportDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.adminService.actOnReport(postId, dto, user, req.ip);
  }

  // ==================== AUDIT LOGS ====================

  @Get('audit-logs')
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({ summary: 'View platform audit logs' })
  listAuditLogs(@Query() query: AdminAuditLogsQueryDto) {
    return this.adminService.listAuditLogs(query);
  }
}

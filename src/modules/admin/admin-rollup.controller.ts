import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RoleType, ScopeType } from '../../generated/prisma/client.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { AdminRollupService } from './admin-rollup.service.js';

@ApiTags('Admin — Phase 2/3 Analytics Rollup')
@ApiBearerAuth()
@Controller('admin')
export class AdminRollupController {
  constructor(private readonly rollupService: AdminRollupService) {}

  @Get('dashboard/rollup')
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({
    summary: 'Super Admin rollup: Articles, Companies/Jobs, Monetization, and Messaging metrics',
  })
  getPlatformRollup() {
    return this.rollupService.getPlatformRollup();
  }

  @Get('organizations/:id/rollup')
  @RequireRoles([RoleType.ORG_ADMIN])
  @ApiOperation({
    summary: 'Org Admin rollup: scoped Articles, Jobs, Ticketing, Ads, and Subscription status',
  })
  getOrgRollup(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.rollupService.getOrganizationRollup(id, user);
  }

  @Get('colleges/:id/rollup')
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({
    summary: 'College Admin rollup: scoped Articles, Jobs, Ticketing, Ads, and Subscription status',
  })
  getCollegeRollup(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.rollupService.getCollegeRollup(id, user);
  }
}

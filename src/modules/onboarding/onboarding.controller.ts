import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RoleType } from '../../generated/prisma/client.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import {
  ListOnboardingSignupsQueryDto,
  OnboardingDetailsDto,
  ReviewOnboardingDto,
} from './dto/onboarding.dto.js';
import { OnboardingService } from './onboarding.service.js';

@ApiTags('Onboarding & Signup Verification')
@ApiBearerAuth()
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Get('me')
  @ApiOperation({
    summary: 'Get current user optional verification details, status, flagged fields & remarks',
  })
  getMyOnboarding(@CurrentUser() user: AuthUser) {
    return this.onboardingService.getMyOnboarding(user);
  }

  @Put('me')
  @ApiOperation({
    summary: 'Save role-specific signup verification details (works even while PENDING_VERIFICATION)',
  })
  saveMyOnboarding(
    @Body() dto: OnboardingDetailsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.onboardingService.saveMyOnboarding(dto, user, false);
  }

  @Patch('me/resubmit')
  @ApiOperation({
    summary: 'Update requested/flagged fields and resubmit for admin review',
  })
  resubmitMyOnboarding(
    @Body() dto: OnboardingDetailsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.onboardingService.saveMyOnboarding(dto, user, true);
  }

  @Get('admin/signups')
  @RequireRoles([
    RoleType.SUPER_ADMIN,
    RoleType.ORG_ADMIN,
    RoleType.COLLEGE_ADMIN,
    RoleType.MODERATOR,
  ])
  @ApiOperation({
    summary:
      'List user signups scoped to admin authority (Super Admin: all; College/Org Admin & authorized Moderator: own college Student, Alumni & Campus Staff)',
  })
  listSignups(
    @Query() query: ListOnboardingSignupsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.onboardingService.listSignups(query, user);
  }

  @Get('admin/:userId')
  @RequireRoles([
    RoleType.SUPER_ADMIN,
    RoleType.ORG_ADMIN,
    RoleType.COLLEGE_ADMIN,
    RoleType.MODERATOR,
  ])
  @ApiOperation({
    summary: 'Get complete verification review dossier for a single user within admin scope',
  })
  getAdminDossier(
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.onboardingService.getAdminDossier(userId, user);
  }

  @Patch('admin/:userId/review')
  @RequireRoles([
    RoleType.SUPER_ADMIN,
    RoleType.ORG_ADMIN,
    RoleType.COLLEGE_ADMIN,
    RoleType.MODERATOR,
  ])
  @ApiOperation({
    summary:
      'Approve, request clarification with flaggedFields + remarks, or reject a signup within admin scope',
  })
  reviewSignup(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: ReviewOnboardingDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.onboardingService.reviewSignup(userId, dto, user, req.ip);
  }
}

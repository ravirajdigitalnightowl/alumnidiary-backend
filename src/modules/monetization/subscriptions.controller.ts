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
import { RoleType, ScopeType } from '../../generated/prisma/client.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { OptionalJwtAuthGuard } from '../../common/gaurds/optional-jwt-auth.guard.js';
import { SubscriptionsService } from './subscriptions.service.js';
import {
  CancelSubscriptionDto,
  CheckoutSubscriptionDto,
  CreateSubscriptionPlanDto,
  EntitlementsQueryDto,
  ListMySubscriptionsQueryDto,
  ListPlansQueryDto,
  UpdateSubscriptionPlanDto,
} from './dto/subscription.dto.js';

@ApiTags('Monetization — Subscriptions & Plans')
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('plans')
  @ApiOperation({ summary: 'List active subscription plans (filter by audience)' })
  listPlans(@Query() query: ListPlansQueryDto, @CurrentUser() user: AuthUser | null) {
    return this.subscriptionsService.listPlans(query, user ?? null);
  }

  @Post('plans')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({ summary: 'Create a subscription plan (Super Admin only)' })
  createPlan(
    @Body() dto: CreateSubscriptionPlanDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.subscriptionsService.createPlan(dto, user, req.ip);
  }

  @Patch('plans/:id')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({ summary: 'Update a subscription plan (Super Admin only)' })
  updatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSubscriptionPlanDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.subscriptionsService.updatePlan(id, dto, user, req.ip);
  }

  @Post('checkout')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Subscribe to a plan (free activates now; paid returns order)' })
  checkout(@Body() dto: CheckoutSubscriptionDto, @CurrentUser() user: AuthUser) {
    return this.subscriptionsService.checkout(dto, user);
  }

  @Get('my')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List current user subscriptions' })
  listMy(@Query() query: ListMySubscriptionsQueryDto, @CurrentUser() user: AuthUser) {
    return this.subscriptionsService.listMySubscriptions(query, user);
  }

  @Get('entitlements')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Check merged active plan entitlements for user/org/college/company' })
  getEntitlements(@Query() query: EntitlementsQueryDto, @CurrentUser() user: AuthUser) {
    return this.subscriptionsService.getEntitlements(query, user);
  }

  @Post(':id/cancel')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel subscription immediately or at period end' })
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelSubscriptionDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.subscriptionsService.cancelSubscription(id, dto, user, req.ip);
  }
}

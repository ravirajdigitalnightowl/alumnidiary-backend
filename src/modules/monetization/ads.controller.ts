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
import { AdsService } from './ads.service.js';
import {
  AdReviewQueueQueryDto,
  CreateAdCampaignDto,
  ListMyAdsQueryDto,
  ReviewAdCampaignDto,
  ServeAdsQueryDto,
  ToggleAdStatusDto,
  UpdateAdCampaignDto,
} from './dto/ad.dto.js';

@ApiTags('Monetization — Ads & Sponsored Promotions')
@Controller('ads')
export class AdsController {
  constructor(private readonly adsService: AdsService) {}

  // ==================== STATIC ROUTES FIRST ====================

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('serve')
  @ApiOperation({ summary: 'Serve active ads by placement and viewer scope' })
  serveAds(@Query() query: ServeAdsQueryDto, @CurrentUser() user: AuthUser | null) {
    return this.adsService.serveAds(query, user ?? null);
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a draft ad campaign' })
  createCampaign(
    @Body() dto: CreateAdCampaignDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.adsService.createCampaign(dto, user, req.ip);
  }

  @Get('my')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List current advertiser campaigns' })
  listMyCampaigns(@Query() query: ListMyAdsQueryDto, @CurrentUser() user: AuthUser) {
    return this.adsService.listMyCampaigns(query, user);
  }

  @Get('review-queue')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'List paid ad campaigns awaiting moderation review' })
  listReviewQueue(@Query() query: AdReviewQueueQueryDto, @CurrentUser() user: AuthUser) {
    return this.adsService.listReviewQueue(query, user);
  }

  // ==================== PARAMETERIZED ROUTES ====================

  @Put(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a draft/rejected ad campaign' })
  updateCampaign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAdCampaignDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.adsService.updateCampaign(id, dto, user);
  }

  @Post(':id/checkout')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create payment order for campaign budget' })
  checkoutCampaign(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.adsService.checkoutCampaign(id, user);
  }

  @Patch(':id/status')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Pause or resume an approved ad campaign' })
  toggleStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ToggleAdStatusDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.adsService.toggleStatus(id, dto, user);
  }

  @Patch(':id/review')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Approve (ACTIVE) or reject a paid ad campaign' })
  reviewCampaign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewAdCampaignDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.adsService.reviewCampaign(id, dto, user, req.ip);
  }

  @Public()
  @Post(':id/click')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record ad click and return validated destination URL' })
  trackClick(@Param('id', ParseUUIDPipe) id: string) {
    return this.adsService.trackClick(id);
  }

  @Get(':id/analytics')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'View campaign impressions, clicks, CTR, and budget metrics' })
  getAnalytics(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.adsService.getCampaignAnalytics(id, user);
  }
}

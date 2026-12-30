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
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import { JobsService } from './jobs.service.js';
import {
  ApplyJobDto,
  CreateJobDto,
  JobReviewQueueQueryDto,
  ListApplicationsQueryDto,
  ListJobsQueryDto,
  ListMyPostedJobsQueryDto,
  ReviewJobDto,
  UpdateApplicationStatusDto,
  UpdateJobDto,
} from './dto/job.dto.js';

@ApiTags('Jobs & Applications')
@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  // ==================== STATIC ROUTES FIRST ====================

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a job listing (verified recruiter or scoped admin)' })
  createJob(@Body() dto: CreateJobDto, @CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.jobsService.createJob(dto, user, req.ip);
  }

  @Get('saved')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List bookmarked open jobs visible to current user' })
  listSavedJobs(@Query() query: PaginationQueryDto, @CurrentUser() user: AuthUser) {
    return this.jobsService.listSavedJobs(query, user);
  }

  @Get('my-posted')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List jobs posted by me or my company teams' })
  listMyPosted(@Query() query: ListMyPostedJobsQueryDto, @CurrentUser() user: AuthUser) {
    return this.jobsService.listMyPostedJobs(query, user);
  }

  @Get('my-applications')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List current user job applications' })
  listMyApplications(@Query() query: ListApplicationsQueryDto, @CurrentUser() user: AuthUser) {
    return this.jobsService.listMyApplications(query, user);
  }

  @Get('review-queue')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'List targeted jobs awaiting approval in admin scope' })
  listReviewQueue(@Query() query: JobReviewQueueQueryDto, @CurrentUser() user: AuthUser) {
    return this.jobsService.listReviewQueue(query, user);
  }

  @Patch('applications/:applicationId/withdraw')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Withdraw an active job application (applicant only)' })
  withdrawApplication(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.withdrawApplication(applicationId, user);
  }

  @Patch('applications/:applicationId/view')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Mark an application as VIEWED when a recruiter opens the review panel',
  })
  markApplicationViewed(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.markApplicationViewed(applicationId, user);
  }

  @Post('applications/:applicationId/start-chat')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Initiate a 1-to-1 chat with an applicant (recruiter-first; unlocks Open Chat for the candidate)',
  })
  startApplicationChat(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.startApplicationChat(applicationId, user);
  }

  @Patch('applications/:applicationId/status')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Shortlist, interview, offer, or reject an applicant' })
  updateApplicationStatus(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() dto: UpdateApplicationStatusDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.jobsService.updateApplicationStatus(applicationId, dto, user, req.ip);
  }

  @Get('applications/:applicationId/resume-url')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get signed download URL for an application resume' })
  getResumeDownloadUrl(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.getResumeDownloadUrl(applicationId, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('slug/:slug')
  @ApiOperation({ summary: 'Read a job listing by SEO slug' })
  getBySlug(@Param('slug') slug: string, @CurrentUser() user: AuthUser | null) {
    return this.jobsService.getJobBySlug(slug, user ?? null);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  @ApiOperation({ summary: 'Browse and filter open jobs visible to viewer' })
  listJobs(@Query() query: ListJobsQueryDto, @CurrentUser() user: AuthUser | null) {
    return this.jobsService.listJobs(query, user ?? null);
  }

  // ==================== PARAMETERIZED ROUTES ====================

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  @ApiOperation({ summary: 'Get job details by UUID (visibility checked)' })
  getById(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser | null) {
    return this.jobsService.getJobById(id, user ?? null);
  }

  @Put(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update job details, targeting, or status' })
  updateJob(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateJobDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.jobsService.updateJob(id, dto, user, req.ip);
  }

  @Delete(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a job listing' })
  deleteJob(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.jobsService.deleteJob(id, user, req.ip);
  }

  @Patch(':id/review')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Approve (OPEN) or reject a targeted job in admin scope' })
  reviewJob(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewJobDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.jobsService.reviewJob(id, dto, user, req.ip);
  }

  @Post(':id/save')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle bookmark/save on a job listing' })
  toggleSave(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.jobsService.toggleSave(id, user);
  }

  @Post(':id/apply')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Submit application with optional Cloudinary DOCUMENT resume' })
  applyToJob(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyJobDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.applyToJob(id, dto, user);
  }

  @Get(':id/applications')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List applicants for a job (hiring team or scoped admin)' })
  listJobApplications(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListApplicationsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.listJobApplications(id, query, user);
  }
}

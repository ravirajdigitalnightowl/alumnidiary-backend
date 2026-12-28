import {
  Body,
  Controller,
  Delete,
  Get,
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
import { ProfilesService } from './profiles.service.js';
import {
  CreateEducationDto,
  CreateExperienceDto,
  CreateJourneyEntryDto,
  CreateSkillDto,
  ListPendingEducationQueryDto,
  ReorderJourneyEntriesDto,
  UpdateEducationDto,
  UpdateExperienceDto,
  UpdateJourneyEntryDto,
  UpdatePrivacySettingsDto,
  UpdateProfileDto,
  VerifyEducationDto,
} from './dto/profile.dto.js';

@ApiTags('Profiles & My Journey')
@Controller('profiles')
export class ProfilesController {
  constructor(private readonly profilesService: ProfilesService) {}

  // ==================== ADMIN EDUCATION VERIFICATION QUEUE ====================

  @Get('education/pending')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'List education verification requests within admin scope' })
  listPendingEducation(
    @Query() query: ListPendingEducationQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.listPendingEducation(query, user);
  }

  @Patch('education/:recordId/verify')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Approve, reject, or ask clarification for an education claim' })
  verifyEducation(
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Body() dto: VerifyEducationDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.profilesService.verifyEducation(recordId, dto, user, req.ip);
  }

  // ==================== PROFILE & PRIVACY ====================

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':userId')
  @ApiOperation({ summary: 'Get privacy-filtered user profile' })
  getProfile(
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.profilesService.getProfile(userId, user ?? null);
  }

  @Put(':userId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update profile details (owner or Super Admin)' })
  updateProfile(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateProfileDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.updateProfile(userId, dto, user);
  }

  @Put(':userId/privacy')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update privacy settings (strictly owner-only)' })
  updatePrivacy(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdatePrivacySettingsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.updatePrivacySettings(userId, dto, user);
  }

  // ==================== EDUCATION ====================

  @Post(':userId/education')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add education record (creates PENDING verification request)' })
  addEducation(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: CreateEducationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.addEducation(userId, dto, user);
  }

  @Patch(':userId/education/:recordId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update an education record' })
  updateEducation(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Body() dto: UpdateEducationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.updateEducation(userId, recordId, dto, user);
  }

  @Delete(':userId/education/:recordId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete an education record' })
  deleteEducation(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.deleteEducation(userId, recordId, user);
  }

  // ==================== EXPERIENCE ====================

  @Post(':userId/experience')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add professional experience' })
  addExperience(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: CreateExperienceDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.addExperience(userId, dto, user);
  }

  @Patch(':userId/experience/:recordId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update professional experience' })
  updateExperience(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Body() dto: UpdateExperienceDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.updateExperience(userId, recordId, dto, user);
  }

  @Delete(':userId/experience/:recordId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete professional experience' })
  deleteExperience(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.deleteExperience(userId, recordId, user);
  }

  // ==================== SKILLS ====================

  @Post(':userId/skills')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add a skill to profile' })
  addSkill(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: CreateSkillDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.addSkill(userId, dto, user);
  }

  @Delete(':userId/skills/:skillId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove a skill from profile' })
  deleteSkill(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('skillId', ParseUUIDPipe) skillId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.deleteSkill(userId, skillId, user);
  }

  // ==================== MY JOURNEY TIMELINE ====================

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':userId/journey')
  @ApiOperation({ summary: 'Get privacy-filtered My Journey timeline' })
  getJourney(
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.profilesService.getJourney(userId, user ?? null);
  }

  @Post(':userId/journey')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add a My Journey timeline milestone' })
  addJourneyEntry(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: CreateJourneyEntryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.addJourneyEntry(userId, dto, user);
  }

  @Patch(':userId/journey/reorder')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reorder My Journey timeline entries' })
  reorderJourneyEntries(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: ReorderJourneyEntriesDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.reorderJourneyEntries(userId, dto, user);
  }

  @Patch(':userId/journey/:entryId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a My Journey timeline entry' })
  updateJourneyEntry(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() dto: UpdateJourneyEntryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.updateJourneyEntry(userId, entryId, dto, user);
  }

  @Delete(':userId/journey/:entryId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a My Journey timeline entry' })
  deleteJourneyEntry(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.profilesService.deleteJourneyEntry(userId, entryId, user);
  }
}

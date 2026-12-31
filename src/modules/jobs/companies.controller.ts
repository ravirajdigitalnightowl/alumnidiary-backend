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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RoleType } from '../../generated/prisma/client.js';
import { Public } from '../../common/decorators/public.decorator.js';
import {
  CurrentUser,
  type AuthUser,
} from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { OptionalJwtAuthGuard } from '../../common/gaurds/optional-jwt-auth.guard.js';
import { CompaniesService } from './companies.service.js';
import {
  AddRecruiterDto,
  CreateCompanyDto,
  ListCompaniesQueryDto,
  ListPendingCompaniesQueryDto,
  UpdateCompanyDto,
  VerifyCompanyDto,
} from './dto/company.dto.js';

@ApiTags('Companies & Recruiters')
@Controller('companies')
export class CompaniesController {
  constructor(private readonly companiesService: CompaniesService) {}

  // ==================== STATIC ROUTES FIRST ====================

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Register a company profile for recruiting' })
  createCompany(
    @Body() dto: CreateCompanyDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.companiesService.createCompany(dto, user, req.ip);
  }

  @Get('my')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List companies where current user is an active recruiter/owner',
  })
  listMyCompanies(@CurrentUser() user: AuthUser) {
    return this.companiesService.listMyCompanies(user);
  }

  @Get('pending')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({
    summary:
      'List companies awaiting verification (Super Admin, or College Admin in SINGLE_COLLEGE mode)',
  })
  listPendingCompanies(
    @Query() query: ListPendingCompaniesQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.companiesService.listPendingCompanies(query, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('slug/:slug')
  @ApiOperation({ summary: 'Get company profile by SEO slug' })
  getBySlug(
    @Param('slug') slug: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.companiesService.getCompanyBySlug(slug, user ?? null);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  @ApiOperation({ summary: 'Browse verified companies' })
  listCompanies(
    @Query() query: ListCompaniesQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.companiesService.listCompanies(query, user ?? null);
  }

  // ==================== PARAMETERIZED ROUTES ====================

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  @ApiOperation({ summary: 'Get company details by UUID' })
  getById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.companiesService.getCompanyById(id, user ?? null);
  }

  @Patch(':id')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update company profile (company owner or Super Admin)',
  })
  updateCompany(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCompanyDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.companiesService.updateCompany(id, dto, user, req.ip);
  }

  @Patch(':id/verify')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({
    summary:
      'Approve, reject, or request clarification for a company (Super Admin, or College Admin in SINGLE_COLLEGE mode)',
  })
  verifyCompany(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyCompanyDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.companiesService.verifyCompany(id, dto, user, req.ip);
  }

  @Get(':id/recruiters')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List active recruiters on a company hiring team' })
  listRecruiters(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.companiesService.listRecruiters(id, user);
  }

  @Post(':id/recruiters')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add a recruiter or hiring manager to a company' })
  addRecruiter(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddRecruiterDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.companiesService.addRecruiter(id, dto, user, req.ip);
  }

  @Delete(':id/recruiters/:userId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Remove a recruiter from a company hiring team',
  })
  removeRecruiter(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) targetUserId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.companiesService.removeRecruiter(id, targetUserId, user, req.ip);
  }
}

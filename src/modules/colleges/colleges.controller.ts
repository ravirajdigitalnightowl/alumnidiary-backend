// import {
  Body,
  Controller,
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
import { RoleType, ScopeType } from '../../generated/prisma/client.js';
import { Public } from '../../common/decorators/public.decorator.js';
import {
  CurrentUser,
  type AuthUser,
} from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { OptionalJwtAuthGuard } from '../../common/gaurds/optional-jwt-auth.guard.js';
import { CollegesService } from './colleges.service.js';
import {
  AssignCollegeAdminDto,
  CreateBatchDto,
  CreateCollegeDto,
  CreateCourseDto,
  CreateDepartmentDto,
  ListCollegesQueryDto,
  UpdateCollegeDto,
  UpdateCollegeSettingsDto,
  VerifyCollegeDto,
} from './dto/college.dto.js';

@ApiTags('Colleges')
@Controller('colleges')
export class CollegesController {
  constructor(private readonly collegesService: CollegesService) {}

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Register a standalone or organization-linked college' })
  create(
    @Body() dto: CreateCollegeDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.collegesService.create(dto, user, req.ip);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  @ApiOperation({ summary: 'Search and filter verified colleges' })
  findAll(
    @Query() query: ListCollegesQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.collegesService.findAll(query, user ?? null);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  @ApiOperation({
    summary: 'Get college profile with departments, courses, and batches',
  })
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.collegesService.findOne(id, user ?? null);
  }

  @Patch(':id')
  @ApiBearerAuth()
  @RequireRoles([RoleType.COLLEGE_ADMIN], {
    scopeType: ScopeType.COLLEGE,
    scopeParam: 'id',
  })
  @ApiOperation({
    summary: 'Update college details (Super Admin, parent Org Admin, or College Admin)',
  })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCollegeDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.collegesService.update(id, dto, user.id, req.ip);
  }

  @Patch(':id/verify')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN])
  @ApiOperation({
    summary:
      'Approve or reject a college (parent ORG_ADMIN for affiliated colleges, SUPER_ADMIN for all)',
  })
  verify(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyCollegeDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.collegesService.verify(id, dto, user, req.ip);
  }

  @Post(':id/admins')
  @ApiBearerAuth()
  @RequireRoles([RoleType.COLLEGE_ADMIN], {
    scopeType: ScopeType.COLLEGE,
    scopeParam: 'id',
  })
  @ApiOperation({
    summary:
      'Assign MODERATOR (College Admin+) or COLLEGE_ADMIN (parent Org Admin / Super Admin only)',
  })
  assignAdmin(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignCollegeAdminDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.collegesService.assignAdmin(id, dto, user, req.ip);
  }

  @Get(':id/settings')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Get per-college delegation and moderation settings' })
  getSettings(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.collegesService.getSettings(id, user);
  }

  @Patch(':id/settings')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({ summary: 'Update per-college delegation and moderation toggles' })
  updateSettings(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCollegeSettingsDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.collegesService.updateSettings(id, dto, user, req.ip);
  }

  @Post(':id/departments')
  @ApiBearerAuth()
  @RequireRoles([RoleType.COLLEGE_ADMIN], {
    scopeType: ScopeType.COLLEGE,
    scopeParam: 'id',
  })
  @ApiOperation({ summary: 'Add a department to a college' })
  createDepartment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDepartmentDto,
  ) {
    return this.collegesService.createDepartment(id, dto);
  }

  @Public()
  @Get(':id/departments')
  @ApiOperation({ summary: 'List departments of a college' })
  listDepartments(@Param('id', ParseUUIDPipe) id: string) {
    return this.collegesService.listDepartments(id);
  }

  @Post(':id/courses')
  @ApiBearerAuth()
  @RequireRoles([RoleType.COLLEGE_ADMIN], {
    scopeType: ScopeType.COLLEGE,
    scopeParam: 'id',
  })
  @ApiOperation({ summary: 'Add a course to a college' })
  createCourse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCourseDto,
  ) {
    return this.collegesService.createCourse(id, dto);
  }

  @Public()
  @Get(':id/courses')
  @ApiOperation({ summary: 'List courses of a college' })
  listCourses(@Param('id', ParseUUIDPipe) id: string) {
    return this.collegesService.listCourses(id);
  }

  @Post(':id/batches')
  @ApiBearerAuth()
  @RequireRoles([RoleType.COLLEGE_ADMIN], {
    scopeType: ScopeType.COLLEGE,
    scopeParam: 'id',
  })
  @ApiOperation({ summary: 'Create a graduation batch for a college' })
  createBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateBatchDto,
  ) {
    return this.collegesService.createBatch(id, dto);
  }

  @Public()
  @Get(':id/batches')
  @ApiOperation({ summary: 'List graduation batches of a college' })
  listBatches(@Param('id', ParseUUIDPipe) id: string) {
    return this.collegesService.listBatches(id);
  }
}

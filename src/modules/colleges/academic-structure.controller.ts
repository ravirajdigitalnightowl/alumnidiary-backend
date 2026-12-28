import {
  Body,
  Controller,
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
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { AcademicStructureService } from './academic-structure.service.js';
import {
  CreateAcademicBatchDto,
  CreateAcademicCourseDto,
  CreateAcademicDepartmentDto,
  ListAcademicStructureQueryDto,
  UpdateAcademicBatchDto,
  UpdateAcademicCourseDto,
  UpdateAcademicDepartmentDto,
} from './dto/academic-structure.dto.js';

@ApiTags('Colleges — Academic Structure')
@Controller('colleges/:collegeId/academic')
export class AcademicStructureController {
  constructor(private readonly academicService: AcademicStructureService) {}

  @Public()
  @Get()
  @ApiOperation({
    summary:
      'List departments, courses (with department links), and batches for a college',
  })
  getAcademicStructure(
    @Param('collegeId', ParseUUIDPipe) collegeId: string,
    @Query() query: ListAcademicStructureQueryDto,
  ) {
    return this.academicService.getAcademicStructure(collegeId, query);
  }

  @Post('departments')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({ summary: 'Create a department for a college' })
  createDepartment(
    @Param('collegeId', ParseUUIDPipe) collegeId: string,
    @Body() dto: CreateAcademicDepartmentDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.academicService.createDepartment(collegeId, dto, user, req.ip);
  }

  @Patch('departments/:departmentId')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({ summary: 'Edit or activate/deactivate a department' })
  updateDepartment(
    @Param('collegeId', ParseUUIDPipe) collegeId: string,
    @Param('departmentId', ParseUUIDPipe) departmentId: string,
    @Body() dto: UpdateAcademicDepartmentDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.academicService.updateDepartment(
      collegeId,
      departmentId,
      dto,
      user,
      req.ip,
    );
  }

  @Post('courses')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({ summary: 'Create a course with optional department link' })
  createCourse(
    @Param('collegeId', ParseUUIDPipe) collegeId: string,
    @Body() dto: CreateAcademicCourseDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.academicService.createCourse(collegeId, dto, user, req.ip);
  }

  @Patch('courses/:courseId')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({
    summary: 'Edit, link/unlink department, or activate/deactivate a course',
  })
  updateCourse(
    @Param('collegeId', ParseUUIDPipe) collegeId: string,
    @Param('courseId', ParseUUIDPipe) courseId: string,
    @Body() dto: UpdateAcademicCourseDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.academicService.updateCourse(
      collegeId,
      courseId,
      dto,
      user,
      req.ip,
    );
  }

  @Post('batches')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({ summary: 'Create a graduation batch for a college' })
  createBatch(
    @Param('collegeId', ParseUUIDPipe) collegeId: string,
    @Body() dto: CreateAcademicBatchDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.academicService.createBatch(collegeId, dto, user, req.ip);
  }

  @Patch('batches/:batchId')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN, RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN])
  @ApiOperation({ summary: 'Edit or activate/deactivate a batch' })
  updateBatch(
    @Param('collegeId', ParseUUIDPipe) collegeId: string,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() dto: UpdateAcademicBatchDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.academicService.updateBatch(
      collegeId,
      batchId,
      dto,
      user,
      req.ip,
    );
  }
}

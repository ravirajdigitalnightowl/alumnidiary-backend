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
import { RoleType, ScopeType } from '../../generated/prisma/client.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { OrganizationsService } from './organizations.service.js';
import {
  AssignOrgAdminDto,
  CreateOrganizationDto,
  ListOrganizationsQueryDto,
  UpdateOrganizationDto,
  VerifyOrganizationDto,
} from './dto/organization.dto.js';

@ApiTags('Organizations (University / Owner Groups)')
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Register a new university, trust, or owner group' })
  create(
    @Body() dto: CreateOrganizationDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.organizationsService.create(dto, user, req.ip);
  }

  @Public()
  @Get()
  @ApiOperation({ summary: 'List verified organizations' })
  findAll(@Query() query: ListOrganizationsQueryDto) {
    return this.organizationsService.findAll(query);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: 'Get organization details with its verified colleges' })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.organizationsService.findOne(id);
  }

  @Patch(':id')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN], { scopeType: ScopeType.ORGANIZATION, scopeParam: 'id' })
  @ApiOperation({ summary: 'Update organization details (Super Admin or scoped Org Admin)' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrganizationDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.organizationsService.update(id, dto, user.id, req.ip);
  }

  @Patch(':id/verify')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({ summary: 'Approve or reject an organization (Super Admin only)' })
  verify(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyOrganizationDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.organizationsService.verify(id, dto, user.id, req.ip);
  }

  @Post(':id/admins')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN], { scopeType: ScopeType.ORGANIZATION, scopeParam: 'id' })
  @ApiOperation({ summary: 'Assign an ORG_ADMIN to this organization' })
  assignAdmin(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignOrgAdminDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.organizationsService.assignAdmin(id, dto, user.id, req.ip);
  }
}

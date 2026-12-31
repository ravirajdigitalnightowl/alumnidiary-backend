import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RoleType, ScopeType } from '../../generated/prisma/client.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { UpdatePlatformSettingsDto } from './dto/platform-settings.dto.js';

@ApiTags('System Configuration')
@Controller('system')
export class SystemController {
  constructor(
    private readonly systemConfig: SystemConfigService,
    private readonly auditService: AuditService,
  ) {}

  @Public()
  @Get('config')
  @ApiOperation({
    summary:
      'Public bootstrap configuration (appMode, defaultCollege, publicVisibility & defaultMedia)',
  })
  getConfig() {
    return this.systemConfig.getPublicConfig();
  }

  @Get('platform-settings')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({
    summary:
      'Get Super Admin platform visibility controls and default Cloudinary media URLs',
  })
  getPlatformSettings() {
    return this.systemConfig.getPlatformSettings(true);
  }

  @Patch('platform-settings')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({
    summary:
      'Update Super Admin public visibility toggles and default Cloudinary images',
  })
  async updatePlatformSettings(
    @Body() dto: UpdatePlatformSettingsDto,
    @CurrentUser() actor: AuthUser,
    @Req() req: Request,
  ) {
    const updated = await this.systemConfig.updatePlatformSettings(dto, actor.id);

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'PLATFORM_SETTINGS_UPDATED',
      entityType: 'PlatformSetting',
      metadata: {
        updatedFields: Object.keys(dto),
      },
      ipAddress: req.ip,
    });

    return updated;
  }
}

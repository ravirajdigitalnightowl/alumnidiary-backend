import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';

@ApiTags('System Configuration')
@Controller('system')
export class SystemController {
  constructor(private readonly systemConfig: SystemConfigService) {}

  @Public()
  @Get('config')
  @ApiOperation({
    summary:
      'Public bootstrap configuration (SINGLE_COLLEGE vs MULTI_TENANT mode and default college)',
  })
  getConfig() {
    return this.systemConfig.getPublicConfig();
  }
}

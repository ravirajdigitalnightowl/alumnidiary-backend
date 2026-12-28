import { Global, Module } from '@nestjs/common';
import { SystemConfigService } from './system-config.service.js';
import { HierarchyScopeService } from './hierarchy-scope.service.js';

@Global()
@Module({
  providers: [SystemConfigService, HierarchyScopeService],
  exports: [SystemConfigService, HierarchyScopeService],
})
export class HierarchyModule {}

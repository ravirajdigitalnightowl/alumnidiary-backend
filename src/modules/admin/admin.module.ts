import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';
import { AdminRollupController } from './admin-rollup.controller.js';
import { AdminRollupService } from './admin-rollup.service.js';

@Module({
  controllers: [AdminController, AdminRollupController],
  providers: [AdminService, AdminRollupService],
  exports: [AdminService, AdminRollupService],
})
export class AdminModule {}

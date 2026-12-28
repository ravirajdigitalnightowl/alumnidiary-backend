import { Module } from '@nestjs/common';
import { RoleRequestsController } from './role-requests.controller.js';
import { RoleRequestsService } from './role-requests.service.js';

@Module({
  controllers: [RoleRequestsController],
  providers: [RoleRequestsService],
  exports: [RoleRequestsService],
})
export class RoleRequestsModule {}

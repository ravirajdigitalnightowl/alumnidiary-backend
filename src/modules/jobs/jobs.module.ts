import { Module } from '@nestjs/common';
import { UploadsModule } from '../uploads/uploads.module.js';
import { CompaniesController } from './companies.controller.js';
import { CompaniesService } from './companies.service.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';

@Module({
  imports: [UploadsModule],
  controllers: [CompaniesController, JobsController],
  providers: [CompaniesService, JobsService],
  exports: [CompaniesService, JobsService],
})
export class JobsModule {}

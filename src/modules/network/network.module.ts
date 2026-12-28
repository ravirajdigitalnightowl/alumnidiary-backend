import { Module } from '@nestjs/common';
import { NetworkController } from './network.controller.js';
import { NetworkService } from './network.service.js';
import { DirectoryController } from './directory.controller.js';
import { DirectoryService } from './directory.service.js';

@Module({
  controllers: [NetworkController, DirectoryController],
  providers: [NetworkService, DirectoryService],
  exports: [NetworkService, DirectoryService],
})
export class NetworkModule {}

import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from './common/decorators/public.decorator.js';
import { PrismaService } from './database/prisma.service.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';

@ApiTags('Health')
@Controller('health')
export class AppController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  @Public()
  @Get()
  async check() {
    await this.prisma.$queryRaw`SELECT 1`;
    const queueStatus = await this.notificationsService.getQueueHealth();

    return {
      status: 'ok',
      database: 'connected',
      queue: queueStatus,
    };
  }
}

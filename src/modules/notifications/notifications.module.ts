import { BullModule } from '@nestjs/bullmq';
import { type DynamicModule, Module } from '@nestjs/common';
import { NOTIFICATIONS_QUEUE } from './notifications.constants.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsDeliveryService } from './notifications.delivery.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NotificationsService } from './notifications.service.js';

@Module({})
export class NotificationsModule {
  static forRoot(useBullMq: boolean): DynamicModule {
    return {
      global: true,
      module: NotificationsModule,
      imports: useBullMq
        ? [
            BullModule.registerQueue({
              name: NOTIFICATIONS_QUEUE,
              defaultJobOptions: {
                attempts: 3,
                backoff: { type: 'exponential', delay: 2_000 },
                removeOnComplete: 1_000,
                removeOnFail: 5_000,
              },
            }),
          ]
        : [],
      controllers: [NotificationsController],
      providers: useBullMq
        ? [NotificationsDeliveryService, NotificationsService, NotificationsProcessor]
        : [NotificationsDeliveryService, NotificationsService],
      exports: useBullMq
        ? [NotificationsService, NotificationsDeliveryService, BullModule]
        : [NotificationsService, NotificationsDeliveryService],
    };
  }
}

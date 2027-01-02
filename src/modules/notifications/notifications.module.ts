import { BullModule } from '@nestjs/bullmq';
import { type DynamicModule, Module } from '@nestjs/common';
import { NOTIFICATIONS_QUEUE } from './notifications.constants.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsDeliveryService } from './notifications.delivery.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NotificationsService } from './notifications.service.js';
import { RealtimePushService } from './realtime-push.service.js';

@Module({})
export class NotificationsModule {
  static forRoot(useBullMq: boolean): DynamicModule {
    const baseProviders = [
      RealtimePushService,
      NotificationsDeliveryService,
      NotificationsService,
    ];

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
        ? [...baseProviders, NotificationsProcessor]
        : baseProviders,
      exports: useBullMq
        ? [
            NotificationsService,
            NotificationsDeliveryService,
            RealtimePushService,
            BullModule,
          ]
        : [
            NotificationsService,
            NotificationsDeliveryService,
            RealtimePushService,
          ],
    };
  }
}

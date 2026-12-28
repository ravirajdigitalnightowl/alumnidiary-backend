import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { TicketingController } from './ticketing.controller.js';
import { TicketingService } from './ticketing.service.js';
import { SubscriptionsController } from './subscriptions.controller.js';
import { SubscriptionsService } from './subscriptions.service.js';
import { AdsController } from './ads.controller.js';
import { AdsService } from './ads.service.js';

@Module({
  controllers: [
    PaymentsController,
    TicketingController,
    SubscriptionsController,
    AdsController,
  ],
  providers: [
    PaymentsService,
    TicketingService,
    SubscriptionsService,
    AdsService,
  ],
  exports: [
    PaymentsService,
    TicketingService,
    SubscriptionsService,
    AdsService,
  ],
})
export class MonetizationModule {}

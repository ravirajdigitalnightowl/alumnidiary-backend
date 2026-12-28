import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import {
  type CreateInAppJobData,
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
  type SendEmailJobData,
  type SendSmsJobData,
} from './notifications.constants.js';
import {
  NotificationsDeliveryService,
  PermanentNotificationError,
} from './notifications.delivery.js';

@Injectable()
@Processor(NOTIFICATIONS_QUEUE)
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(private readonly delivery: NotificationsDeliveryService) {
    super();
  }

  async process(job: Job<SendEmailJobData | SendSmsJobData | CreateInAppJobData>) {
    try {
      switch (job.name) {
        case NOTIFICATION_JOBS.SEND_EMAIL:
          return await this.delivery.deliverEmail(
            job.data as SendEmailJobData,
            String(job.id ?? ''),
          );
        case NOTIFICATION_JOBS.SEND_SMS:
          return await this.delivery.deliverSms(job.data as SendSmsJobData);
        case NOTIFICATION_JOBS.CREATE_IN_APP:
          return await this.delivery.deliverInApp(job.data as CreateInAppJobData);
        default:
          throw new UnrecoverableError(`Unknown notification job: ${job.name}`);
      }
    } catch (err) {
      if (err instanceof PermanentNotificationError) {
        throw new UnrecoverableError(err.message);
      }
      throw err;
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, err: Error) {
    this.logger.error(
      `Job ${job?.id ?? 'unknown'} (${job?.name ?? 'unknown'}) failed after ${job?.attemptsMade ?? 0} attempt(s): ${err.message}`,
    );
  }
}

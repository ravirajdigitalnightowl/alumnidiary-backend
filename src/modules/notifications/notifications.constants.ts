import type { NotificationType } from '../../generated/prisma/client.js';

export const NOTIFICATIONS_QUEUE = 'notifications';

export const NOTIFICATION_JOBS = {
  SEND_EMAIL: 'send-email',
  SEND_SMS: 'send-sms',
  CREATE_IN_APP: 'create-in-app',
} as const;

export interface SendEmailJobData {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface SendSmsJobData {
  to: string;
  message: string;
}

export interface CreateInAppJobData {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

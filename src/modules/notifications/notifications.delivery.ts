import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type {
  CreateInAppJobData,
  SendEmailJobData,
  SendSmsJobData,
} from './notifications.constants.js';
import { RealtimePushService } from './realtime-push.service.js';

export class PermanentNotificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentNotificationError';
  }
}

@Injectable()
export class NotificationsDeliveryService {
  private readonly logger = new Logger(NotificationsDeliveryService.name);
  private readonly transporter: Transporter | null;
  private readonly fromAddress: string;
  private readonly isProd: boolean;
  private readonly smsProvider: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly realtimePush: RealtimePushService,
  ) {
    this.isProd = this.configService.get<string>('NODE_ENV') === 'production';
    this.fromAddress = this.configService.get<string>(
      'SMTP_FROM',
      'AlumniDiary <no-reply@alumnidiary.com>',
    );
    this.smsProvider = this.configService.get<string>('SMS_PROVIDER', 'console');

    const smtpHost = this.configService.get<string>('SMTP_HOST');
    if (smtpHost) {
      const user = this.configService.get<string>('SMTP_USER');
      const pass = this.configService.get<string>('SMTP_PASS');
      this.transporter = createTransport({
        host: smtpHost,
        port: this.configService.get<number>('SMTP_PORT', 587),
        secure: this.configService.get<boolean>('SMTP_SECURE', false),
        ...(user && pass ? { auth: { user, pass } } : {}),
      });
    } else {
      this.transporter = null;
    }
  }

  async deliverEmail(data: SendEmailJobData, jobId?: string) {
    const { to, subject, text, html } = data;
    if (!to || !subject) {
      throw new PermanentNotificationError('Email missing required recipient or subject.');
    }

    if (!this.transporter) {
      if (this.isProd) {
        throw new PermanentNotificationError('SMTP is not configured in production.');
      }
      this.logger.log(`[DEV EMAIL] To: ${to} | Subject: ${subject}\n${text}`);
      return { delivered: true, mode: 'console' };
    }

    const info = await this.transporter.sendMail({
      from: this.fromAddress,
      to,
      subject,
      text,
      ...(html ? { html } : {}),
      ...(jobId ? { headers: { 'X-Job-Id': jobId } } : {}),
    });

    return { delivered: true, messageId: info.messageId };
  }

  async deliverSms(data: SendSmsJobData) {
    const { to, message } = data;
    if (!to || !message) {
      throw new PermanentNotificationError('SMS missing required phone number or message.');
    }

    if (this.smsProvider === 'disabled') {
      return { delivered: false, mode: 'disabled' };
    }

    if (this.isProd) {
      throw new PermanentNotificationError(
        'Production SMS provider adapter is not yet configured (configure MSG91/Twilio).',
      );
    }

    this.logger.log(`[DEV SMS] To: ${to} | Message: ${message}`);
    return { delivered: true, mode: 'console' };
  }

  async deliverInApp(data: CreateInAppJobData) {
    const { userId, type, title, body, data: payload } = data;
    const userExists = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!userExists) {
      throw new PermanentNotificationError(`Target user not found: ${userId}`);
    }

    const created = await this.prisma.notification.create({
      data: {
        userId,
        type,
        title,
        body,
        data: (payload ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      },
    });

    this.realtimePush.emitNotification(userId, created);

    return { notificationId: created.id };
  }
}

import { z } from 'zod';

const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === '' ? undefined : v))
  .optional();

const boolFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'staging', 'production']).default('development'),
    PORT: z.coerce.number().default(5000),
    DATABASE_URL: z.string().min(1),
    FRONTEND_URLS: z.string().default('http://localhost:3000'),
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_REFRESH_SECRET: z.string().min(32),
    JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
    JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),

    // Deployment hierarchy mode: 'SINGLE_COLLEGE' | 'MULTI_TENANT'
    APP_MODE: z.enum(['SINGLE_COLLEGE', 'MULTI_TENANT']).default('MULTI_TENANT'),
    DEFAULT_COLLEGE_ID: optionalString,
    DEFAULT_COLLEGE_SLUG: optionalString,

    // Queue mode: 'inline' (no Redis needed) | 'bullmq' (requires Redis)
    QUEUE_DRIVER: z.enum(['inline', 'bullmq']).default('inline'),

    // Redis (only used when QUEUE_DRIVER=bullmq)
    REDIS_HOST: z.string().default('localhost'),
    REDIS_PORT: z.coerce.number().default(6379),
    REDIS_PASSWORD: optionalString,
    REDIS_TLS: boolFromString,

    // Cloudinary (Free tier object storage)
    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,

    // Email (SMTP / Nodemailer 10)
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().default(587),
    SMTP_SECURE: boolFromString,
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    SMTP_FROM: z.string().default('AlumniDiary <no-reply@alumnidiary.com>'),

    // OTP & SMS
    OTP_HMAC_SECRET: optionalString,
    SMS_PROVIDER: z.enum(['console', 'disabled']).default('console'),

    // Monetization & Payments ('mock' for free dev/demo | 'razorpay' for production)
    PAYMENT_DRIVER: z.enum(['mock', 'razorpay']).default('mock'),
    PAYMENT_WEBHOOK_SECRET: optionalString,
    RAZORPAY_KEY_ID: optionalString,
    RAZORPAY_KEY_SECRET: optionalString,
    QR_TICKET_HMAC_SECRET: optionalString,
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (!data.OTP_HMAC_SECRET || data.OTP_HMAC_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['OTP_HMAC_SECRET'],
          message: 'OTP_HMAC_SECRET (min 32 chars) is required in production.',
        });
      }
      if (
        !data.CLOUDINARY_CLOUD_NAME ||
        !data.CLOUDINARY_API_KEY ||
        !data.CLOUDINARY_API_SECRET
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CLOUDINARY_CLOUD_NAME'],
          message: 'Cloudinary credentials are required in production.',
        });
      }
      if (!data.QR_TICKET_HMAC_SECRET || data.QR_TICKET_HMAC_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['QR_TICKET_HMAC_SECRET'],
          message: 'QR_TICKET_HMAC_SECRET (min 32 chars) is required in production.',
        });
      }
      if (data.PAYMENT_DRIVER === 'razorpay' && !data.PAYMENT_WEBHOOK_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['PAYMENT_WEBHOOK_SECRET'],
          message: 'PAYMENT_WEBHOOK_SECRET is required when PAYMENT_DRIVER=razorpay.',
        });
      }
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
    process.exit(1);
  }
  return parsed.data;
}

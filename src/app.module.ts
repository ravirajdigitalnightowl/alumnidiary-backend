import 'dotenv/config';
import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { validateEnv } from './config/env.validation.js';
import { PrismaModule } from './database/prisma.module.js';
import { AuditModule } from './common/audit/audit.module.js';
import { HierarchyModule } from './common/hierarchy/hierarchy.module.js';
import { AppController } from './app.controller.js';
import { JwtAuthGuard } from './common/gaurds/jwt-auth.guard.js';
import { ScopedRolesGuard } from './common/gaurds/scoped-roles.guard.js';
import { ApprovalGuard } from './common/gaurds/approval.guard.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { OtpModule } from './modules/otp/otp.module.js';
import { OrganizationsModule } from './modules/organizations/organizations.module.js';
import { CollegesModule } from './modules/colleges/colleges.module.js';
import { AcademicStructureModule } from './modules/colleges/academic-structure.module.js';
import { ProfilesModule } from './modules/profiles/profiles.module.js';
import { NetworkModule } from './modules/network/network.module.js';
import { FeedModule } from './modules/feed/feed.module.js';
import { EventsModule } from './modules/events/events.module.js';
import { UploadsModule } from './modules/uploads/uploads.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { ArticlesModule } from './modules/articles/articles.module.js';
import { JobsModule } from './modules/jobs/jobs.module.js';
import { MonetizationModule } from './modules/monetization/monetization.module.js';
import { MessagingModule } from './modules/messaging/messaging.module.js';
import { SystemModule } from './modules/system/system.module.js';
import { RoleRequestsModule } from './modules/role-requests/role-requests.module.js';
import { OnboardingModule } from './modules/onboarding/onboarding.module.js';

const useBullMq = process.env.QUEUE_DRIVER === 'bullmq';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    ...(useBullMq
      ? [
          BullModule.forRootAsync({
            inject: [ConfigService],
            useFactory: (config: ConfigService) => {
              const password = config.get<string>('REDIS_PASSWORD');
              const useTls = config.get<boolean>('REDIS_TLS', false);
              return {
                connection: {
                  host: config.get<string>('REDIS_HOST', 'localhost'),
                  port: config.get<number>('REDIS_PORT', 6379),
                  ...(password ? { password } : {}),
                  ...(useTls ? { tls: {} } : {}),
                  maxRetriesPerRequest: null,
                },
              };
            },
          }),
        ]
      : []),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 100,
      },
    ]),
    PrismaModule,
    AuditModule,
    HierarchyModule,
    NotificationsModule.forRoot(useBullMq),
    SystemModule,
    RoleRequestsModule,
    OnboardingModule,
    AuthModule,
    OtpModule,
    OrganizationsModule,
    CollegesModule,
    AcademicStructureModule,
    ProfilesModule,
    NetworkModule,
    FeedModule,
    EventsModule,
    UploadsModule,
    AdminModule,
    ArticlesModule,
    JobsModule,
    MonetizationModule,
    MessagingModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ScopedRolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ApprovalGuard,
    },
  ],
})
export class AppModule {}

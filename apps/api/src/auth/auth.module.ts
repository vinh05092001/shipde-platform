import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AdminOverviewService } from './admin-overview';
import { AdminOverviewController } from './admin-overview.controller';
import { AdminShopsController } from './admin-shops.controller';
import { AuthService } from './auth.service';
import { RateLimitService } from './rate-limit.service';
import { AdminAuthGuard } from './admin-auth.guard';
import { VERIFICATION_ADAPTER } from './auth.tokens';
import { PrismaModule } from '../prisma/prisma.module';
import { RedisService } from '../redis/redis.service';
import {
  createVerificationAdapter,
  DefaultVerificationAdapter,
} from './default-verification-adapter';
import { UsersModule } from '../users/users.module';
import { SessionModule } from '../session/session.module';

import { validateConfig, AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';

@Module({
  imports: [PrismaModule, UsersModule, SessionModule],
  controllers: [AuthController, AdminShopsController, AdminOverviewController],
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: (): AppConfig => validateConfig(),
    },
    RedisService,
    RateLimitService,
    AuthService,
    AdminAuthGuard,
    AdminOverviewService,
    DefaultVerificationAdapter,
    {
      // Fails API startup in production until a real email/SMS provider exists (prior P1 #19).
      provide: VERIFICATION_ADAPTER,
      useFactory: (config: AppConfig) => createVerificationAdapter(config),
      inject: [APP_CONFIG],
    },
  ],
  exports: [AuthService, RateLimitService, VERIFICATION_ADAPTER, AdminAuthGuard],
})
export class AuthModule {}

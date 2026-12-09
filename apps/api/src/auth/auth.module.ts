import { ShopEntitlementsService } from './shop-entitlements.service';
import { ShopEntitlementsController } from './shop-entitlements.controller';
import { ShopLimitsService } from './shop-limits.service';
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
import { DefaultVerificationAdapter } from './default-verification-adapter';
import { UsersModule } from '../users/users.module';
import { SessionModule } from '../session/session.module';

import { validateConfig, AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';

@Module({
  imports: [PrismaModule, UsersModule, SessionModule],
  controllers: [
    AuthController,
    AdminShopsController,
    AdminOverviewController,
    ShopEntitlementsController,
  ],
  providers: [
    ShopEntitlementsService,
    ShopLimitsService,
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
      provide: VERIFICATION_ADAPTER,
      useClass: DefaultVerificationAdapter,
    },
  ],
  exports: [AuthService, RateLimitService, VERIFICATION_ADAPTER, AdminAuthGuard],
})
export class AuthModule {}

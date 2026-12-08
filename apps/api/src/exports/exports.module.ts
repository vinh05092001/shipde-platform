import { Module } from '@nestjs/common';
import { ExportsController } from './exports.controller';
import { ExportMaintenance } from './export-maintenance';
import { ExportsService } from './exports.service';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { RbacModule } from '../rbac/rbac.module';
import { RateLimitService } from '../auth/rate-limit.service';
import { RedisService } from '../redis/redis.service';
import { APP_CONFIG } from '../config.token';
import { validateConfig, type AppConfig } from '@shipde/config';

@Module({
  imports: [PrismaModule, SessionModule, RbacModule],
  controllers: [ExportsController],
  providers: [
    ExportMaintenance,
    ExportsService,
    // Shop export quota (review P2-2); same Redis keys as every other API replica.
    { provide: APP_CONFIG, useFactory: (): AppConfig => validateConfig() },
    RedisService,
    RateLimitService,
  ],
  exports: [ExportsService],
})
export class ExportsModule {}

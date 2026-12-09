import { Module } from '@nestjs/common';
import { ExportsController } from './exports.controller';
import { ExportMaintenance } from './export-maintenance';
import { ExportsService } from './exports.service';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { RbacModule } from '../rbac/rbac.module';
import { AuthModule } from '../auth/auth.module';
import { APP_CONFIG } from '../config.token';
import { validateConfig, type AppConfig } from '@shipde/config';

@Module({
  // AuthModule exports the one RateLimitService (shop export quota, review P2-2), so every
  // limiter shares a single instance and its Redis client.
  imports: [PrismaModule, SessionModule, RbacModule, AuthModule],
  controllers: [ExportsController],
  providers: [
    ExportMaintenance,
    ExportsService,
    { provide: APP_CONFIG, useFactory: (): AppConfig => validateConfig() },
  ],
  exports: [ExportsService],
})
export class ExportsModule {}

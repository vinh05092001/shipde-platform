import { Module } from '@nestjs/common';
import { validateConfig, type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { RateContractsController } from './rate-contracts.controller';
import { RateContractsService } from './rate-contracts.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [RateContractsController],
  providers: [
    { provide: APP_CONFIG, useFactory: (): AppConfig => validateConfig() },
    PrismaService,
    StorageService,
    RateContractsService,
  ],
})
export class RateContractsModule {}

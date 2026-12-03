import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { CarrierStatementsController } from './carrier-statements.controller';
import { CarrierStatementsService } from './carrier-statements.service';
import { LateDeliveryController } from './late-delivery.controller';
import { LateDeliveryService } from './late-delivery.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierStatementsController, LateDeliveryController],
  providers: [
    PrismaService,
    StorageService,
    CarrierStatementsService,
    LateDeliveryService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class CarrierStatementsModule {}

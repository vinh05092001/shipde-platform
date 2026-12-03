import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { CarrierStatementsController } from './carrier-statements.controller';
import { CarrierStatementsService } from './carrier-statements.service';
import { StatementValidationController } from './statement-validation.controller';
import { StatementValidationService } from './statement-validation.service';
import { WeightCheckController } from './weight-check.controller';
import { WeightCheckService } from './weight-check.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierStatementsController, StatementValidationController, WeightCheckController],
  providers: [
    PrismaService,
    StorageService,
    CarrierStatementsService,
    StatementValidationService,
    WeightCheckService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class CarrierStatementsModule {}

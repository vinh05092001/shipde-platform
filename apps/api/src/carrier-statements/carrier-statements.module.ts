import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { CarrierStatementsController } from './carrier-statements.controller';
import { CarrierStatementsService } from './carrier-statements.service';
import { StatementReadsController } from './statement-reads.controller';
import { StatementReadsService } from './statement-reads.service';
import { WeightCheckController } from './weight-check.controller';
import { WeightCheckService } from './weight-check.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierStatementsController, WeightCheckController, StatementReadsController],
  providers: [
    PrismaService,
    StorageService,
    CarrierStatementsService,
    WeightCheckService,
    StatementReadsService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class CarrierStatementsModule {}

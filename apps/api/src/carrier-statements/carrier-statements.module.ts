import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { CarrierStatementsController } from './carrier-statements.controller';
import { CarrierStatementsService } from './carrier-statements.service';
import { CodCheckController } from './cod-check.controller';
import { CodCheckService } from './cod-check.service';
import { CodFindingsService } from './cod-findings.service';
import { DuplicateDeductionsService } from './duplicate-deductions.service';
import { LateDeliveryController } from './late-delivery.controller';
import { LateDeliveryService } from './late-delivery.service';
import { StatementPromotionController } from './statement-promotion.controller';
import { StatementPromotionService } from './statement-promotion.service';
import { StatementReadsController } from './statement-reads.controller';
import { StatementReadsService } from './statement-reads.service';
import { StatementValidationController } from './statement-validation.controller';
import { StatementValidationService } from './statement-validation.service';
import { StatementValidationIssuesService } from './statement-validation-issues.service';
import { WeightCheckController } from './weight-check.controller';
import { WeightCheckService } from './weight-check.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [
    CarrierStatementsController,
    CodCheckController,
    StatementValidationController,
    WeightCheckController,
    StatementReadsController,
    LateDeliveryController,
    StatementPromotionController,
  ],
  providers: [
    StorageService,
    CarrierStatementsService,
    CodCheckService,
    CodFindingsService,
    DuplicateDeductionsService,
    StatementValidationService,
    StatementValidationIssuesService,
    WeightCheckService,
    StatementReadsService,
    LateDeliveryService,
    StatementPromotionService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class CarrierStatementsModule {}

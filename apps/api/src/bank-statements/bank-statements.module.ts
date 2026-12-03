import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { BankStatementsController } from './bank-statements.controller';
import { BankStatementsService } from './bank-statements.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [BankStatementsController],
  providers: [
    StorageService,
    BankStatementsService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class BankStatementsModule {}
